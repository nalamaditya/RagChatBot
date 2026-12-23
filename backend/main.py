from __future__ import annotations

import json
import logging
import mimetypes
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import loaders, rag, store
from .chunker import chunk_sections
from .config import BASE_DIR, UPLOADS_DIR, get_gemini_api_key, get_public_settings, load_settings, save_settings

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("omnirag.api")

app = FastAPI(title="Recallio API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

executor = ThreadPoolExecutor(max_workers=4)


@app.on_event("startup")
def on_startup() -> None:
    store.init_db()
    logger.info("Recallio backend initialized.")


# ---------------- Request Models ----------------

class SettingsUpdate(BaseModel):
    gemini_api_key: str | None = None
    chat_model: str | None = None
    vision_model: str | None = None
    embedding_model: str | None = None
    chunk_size: int | None = None
    chunk_overlap: int | None = None
    top_k: int | None = None
    strict_grounding: bool | None = None
    web_search: bool | None = None
    show_evaluation: bool | None = None
    playlist_max_videos: int | None = None
    temperature: float | None = None


class TestKeyRequest(BaseModel):
    api_key: str | None = None
    model: str | None = None


class NotebookCreate(BaseModel):
    name: str
    description: str = ""


class NotebookUpdate(BaseModel):
    name: str | None = None
    description: str | None = None


class UrlIngestRequest(BaseModel):
    notebook_id: str
    url: str
    max_videos: int | None = None


class TextIngestRequest(BaseModel):
    notebook_id: str
    title: str = ""
    content: str


class SourceToggleRequest(BaseModel):
    selected: bool | None = None
    title: str | None = None


class ToggleAllRequest(BaseModel):
    selected: bool


class ChatRequest(BaseModel):
    notebook_id: str
    question: str
    mode: str = "grounded"
    source_ids: list[str] | None = None
    strict_grounding: bool | None = None


# ---------------- Ingestion Workers ----------------

def _finalize_and_index(source_id: str, notebook_id: str, loaded: loaders.LoadedContent, file_path: str = "") -> None:
    s = load_settings()
    chunk_size = int(s.get("chunk_size", 1000))
    chunk_overlap = int(s.get("chunk_overlap", 180))
    emb_model = s.get("embedding_model") or "gemini-embedding-001"

    store.update_source(
        source_id,
        title=loaded.title,
        source_type=loaded.source_type,
        origin=loaded.origin,
        progress_msg="Chunking content…",
        file_path=file_path or "",
        metadata=loaded.metadata,
        full_text=loaded.full_text,
        preview=loaded.full_text[:450],
        char_count=len(loaded.full_text),
    )

    chunks = chunk_sections(loaded.sections, chunk_size=chunk_size, chunk_overlap=chunk_overlap)
    chunk_dicts = [
        {
            "index": c.index,
            "content": c.content,
            "token_estimate": c.token_estimate,
            "metadata": c.metadata,
            "embedding": None,
        }
        for c in chunks
    ]

    embedded_ok = False
    if chunk_dicts and get_gemini_api_key():
        store.update_source(source_id, progress_msg=f"Generating embeddings ({len(chunk_dicts)} chunks)…")
        vecs = rag.embed_texts([c["content"] for c in chunk_dicts], model=emb_model)
        if vecs and len(vecs) == len(chunk_dicts):
            for cd, v in zip(chunk_dicts, vecs):
                cd["embedding"] = v
            embedded_ok = True

    count = store.replace_source_chunks(
        source_id=source_id,
        notebook_id=notebook_id,
        source_title=loaded.title,
        chunks=chunk_dicts,
        embedding_model=emb_model if embedded_ok else "",
    )
    store.update_source(
        source_id,
        status="ready",
        progress_msg="" if embedded_ok else "Indexed (keyword search; add API key for vector embeddings)",
        error_msg="",
        chunk_count=count,
        has_embeddings=embedded_ok,
    )
    store.touch_notebook(notebook_id)


def _ingest_url_worker(source_id: str, notebook_id: str, url: str) -> None:
    try:
        kind, _ = loaders.classify_url(url)
        if kind == "youtube_video":
            store.update_source(source_id, progress_msg="Fetching YouTube metadata & transcript…")
            loaded = loaders.load_youtube_video(url)
        else:
            store.update_source(source_id, progress_msg="Fetching & parsing webpage…")
            loaded = loaders.load_url(url)
        _finalize_and_index(source_id, notebook_id, loaded)
    except Exception as e:
        logger.exception("URL ingest failed for %s", url)
        store.update_source(source_id, status="error", progress_msg="", error_msg=str(e))


def _ingest_playlist_video_worker(
    source_id: str,
    notebook_id: str,
    video_url: str,
    video_title: str,
    index_label: str,
) -> None:
    try:
        store.update_source(source_id, progress_msg=f"Fetching transcript ({index_label})…")
        loaded = loaders.load_youtube_video(video_url, fallback_title=video_title)
        _finalize_and_index(source_id, notebook_id, loaded)
    except Exception as e:
        logger.warning("Playlist video failed (%s): %s", video_url, e)
        store.update_source(source_id, status="error", progress_msg="", error_msg=str(e))


def _ingest_file_worker(source_id: str, notebook_id: str, file_path: Path, filename: str) -> None:
    try:
        store.update_source(source_id, progress_msg="Extracting content…")
        data = file_path.read_bytes()
        loaded = loaders.load_uploaded_file(data, filename)
        saved_rel = file_path.name if loaded.source_type == "image" else ""
        # Remove non-image raw uploads? Keep them so user can download/inspect PDFs!
        _finalize_and_index(source_id, notebook_id, loaded, file_path=file_path.name if file_path.exists() else saved_rel)
    except Exception as e:
        logger.exception("File ingest failed for %s", filename)
        store.update_source(source_id, status="error", progress_msg="", error_msg=str(e))


def _ingest_text_worker(source_id: str, notebook_id: str, title: str, content: str) -> None:
    try:
        loaded = loaders.load_plain_text(title, content)
        _finalize_and_index(source_id, notebook_id, loaded)
    except Exception as e:
        logger.exception("Text ingest failed")
        store.update_source(source_id, status="error", progress_msg="", error_msg=str(e))


# ---------------- Health & Settings ----------------

@app.get("/api/health")
def health() -> dict[str, Any]:
    s = load_settings()
    return {
        "status": "ok",
        "has_api_key": bool(s.get("gemini_api_key")),
        "chat_model": s.get("chat_model"),
        "embedding_model": s.get("embedding_model"),
    }


@app.get("/api/settings")
def get_settings() -> dict[str, Any]:
    return get_public_settings()


@app.put("/api/settings")
def update_settings(payload: SettingsUpdate) -> dict[str, Any]:
    save_settings(payload.model_dump(exclude_none=True))
    return get_public_settings()


@app.post("/api/settings/test")
def test_settings(payload: TestKeyRequest) -> dict[str, Any]:
    return rag.test_gemini_connection(api_key=payload.api_key, model=payload.model)


@app.get("/api/models")
def get_models() -> dict[str, Any]:
    models = rag.list_available_models()
    defaults = [
        "gemini-flash-latest",
        "gemini-3.8-flash",
        "gemini-3.5-flash-lite",
        "gemini-2.5-flash",
        "gemini-2.5-pro",
    ]
    return {"models": models if models else defaults, "live": bool(models)}


# ---------------- Notebooks ----------------

@app.get("/api/notebooks")
def list_notebooks() -> dict[str, Any]:
    return {"notebooks": store.list_notebooks()}


@app.post("/api/notebooks")
def create_notebook(payload: NotebookCreate) -> dict[str, Any]:
    return {"notebook": store.create_notebook(payload.name, payload.description)}


@app.patch("/api/notebooks/{notebook_id}")
def update_notebook(notebook_id: str, payload: NotebookUpdate) -> dict[str, Any]:
    nb = store.update_notebook(notebook_id, name=payload.name, description=payload.description)
    if not nb:
        raise HTTPException(404, "Notebook not found")
    return {"notebook": nb}


@app.delete("/api/notebooks/{notebook_id}")
def delete_notebook(notebook_id: str) -> dict[str, Any]:
    ok = store.delete_notebook(notebook_id)
    if not ok:
        raise HTTPException(404, "Notebook not found")
    return {"deleted": True}


# ---------------- Sources ----------------

@app.get("/api/notebooks/{notebook_id}/sources")
def list_sources(notebook_id: str) -> dict[str, Any]:
    return {"sources": store.list_sources(notebook_id)}


@app.get("/api/sources/{source_id}")
def get_source(source_id: str, include_chunks: bool = True) -> dict[str, Any]:
    src = store.get_source(source_id, include_full_text=True)
    if not src:
        raise HTTPException(404, "Source not found")
    result: dict[str, Any] = {"source": src}
    if include_chunks:
        result["chunks"] = store.get_source_chunks(source_id)
    return result


@app.patch("/api/sources/{source_id}")
def toggle_source(source_id: str, payload: SourceToggleRequest) -> dict[str, Any]:
    updates: dict[str, Any] = {}
    if payload.selected is not None:
        updates["selected"] = payload.selected
    if payload.title is not None and payload.title.strip():
        updates["title"] = payload.title.strip()
    if not updates:
        raise HTTPException(400, "No fields to update")
    src = store.update_source(source_id, **updates)
    if not src:
        raise HTTPException(404, "Source not found")
    return {"source": src}


@app.post("/api/notebooks/{notebook_id}/sources/toggle-all")
def toggle_all_sources(notebook_id: str, payload: ToggleAllRequest) -> dict[str, Any]:
    store.toggle_all_sources(notebook_id, payload.selected)
    return {"sources": store.list_sources(notebook_id)}


@app.delete("/api/sources/{source_id}")
def delete_source(source_id: str) -> dict[str, Any]:
    removed = store.delete_source(source_id)
    if not removed:
        raise HTTPException(404, "Source not found")
    fp = removed.get("file_path")
    if fp:
        full_p = UPLOADS_DIR / fp
        if full_p.exists() and full_p.parent == UPLOADS_DIR:
            try:
                full_p.unlink()
            except Exception:
                pass
    return {"deleted": True}


@app.get("/api/files/{filename}")
def serve_uploaded_file(filename: str) -> FileResponse:
    safe_name = Path(filename).name
    target = UPLOADS_DIR / safe_name
    if not target.exists():
        raise HTTPException(404, "File not found")
    mime, _ = mimetypes.guess_type(str(target))
    return FileResponse(str(target), media_type=mime or "application/octet-stream")


@app.post("/api/sources/url")
def ingest_url(payload: UrlIngestRequest) -> dict[str, Any]:
    if not store.get_notebook(payload.notebook_id):
        raise HTTPException(404, "Notebook not found")
    url = payload.url.strip()
    if not url:
        raise HTTPException(400, "URL is required")
    if not url.startswith(("http://", "https://")):
        url = "https://" + url

    kind, info = loaders.classify_url(url)

    # Playlist: expand synchronously (fast flat-playlist) then ingest each video in parallel
    if kind == "youtube_playlist":
        s = load_settings()
        max_v = payload.max_videos if payload.max_videos is not None else int(s.get("playlist_max_videos", 25))
        playlist_id = info["playlist_id"]
        pl_url = f"https://www.youtube.com/playlist?list={playlist_id}"
        try:
            pl_title, entries = loaders.fetch_youtube_playlist_entries(pl_url, max_videos=max_v)
        except Exception as e:
            raise HTTPException(400, f"Could not load YouTube playlist: {e}")

        group_id = f"pl_{uuid.uuid4().hex[:8]}"
        created: list[dict[str, Any]] = []
        total = len(entries)
        for i, entry in enumerate(entries, start=1):
            src = store.create_source(
                notebook_id=payload.notebook_id,
                title=entry["title"],
                source_type="youtube",
                origin=entry["url"],
                group_id=group_id,
                group_title=pl_title,
                status="processing",
                progress_msg=f"Queued ({i}/{total})…",
                metadata={"video_id": entry["video_id"], "playlist_id": playlist_id, "playlist_index": i},
            )
            created.append(src)
            executor.submit(
                _ingest_playlist_video_worker,
                src["id"],
                payload.notebook_id,
                entry["url"],
                entry["title"],
                f"{i}/{total}",
            )
        return {
            "kind": "youtube_playlist",
            "playlist_title": pl_title,
            "count": len(created),
            "sources": created,
        }

    # Single YouTube video or generic webpage/file URL
    src_type = "youtube" if kind == "youtube_video" else "webpage"
    src = store.create_source(
        notebook_id=payload.notebook_id,
        title=url,
        source_type=src_type,
        origin=url,
        status="processing",
        progress_msg="Queued…",
    )
    executor.submit(_ingest_url_worker, src["id"], payload.notebook_id, url)
    return {"kind": kind, "sources": [src]}


@app.post("/api/sources/upload")
async def ingest_files(
    notebook_id: str = Form(...),
    files: list[UploadFile] = File(...),
) -> dict[str, Any]:
    if not store.get_notebook(notebook_id):
        raise HTTPException(404, "Notebook not found")
    created: list[dict[str, Any]] = []
    for f in files:
        filename = Path(f.filename or "upload.bin").name
        ext = Path(filename).suffix.lower()
        data = await f.read()
        if not data:
            continue
        stored_name = f"{uuid.uuid4().hex[:10]}_{re_safe(filename)}"
        dest = UPLOADS_DIR / stored_name
        dest.write_bytes(data)

        guess_type = _guess_source_type(ext)
        src = store.create_source(
            notebook_id=notebook_id,
            title=filename,
            source_type=guess_type,
            origin=filename,
            status="processing",
            progress_msg="Queued…",
            file_path=stored_name,
            metadata={"size_bytes": len(data)},
        )
        created.append(src)
        executor.submit(_ingest_file_worker, src["id"], notebook_id, dest, filename)
    return {"sources": created}


def re_safe(name: str) -> str:
    return "".join(c if c.isalnum() or c in "._-" else "_" for c in name)[-120:]


def _guess_source_type(ext: str) -> str:
    if ext == ".pdf":
        return "pdf"
    if ext == ".docx":
        return "docx"
    if ext == ".pptx":
        return "pptx"
    if ext in (".xlsx", ".xlsm", ".csv", ".tsv"):
        return "spreadsheet"
    if ext in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"):
        return "image"
    return "text"


@app.post("/api/sources/text")
def ingest_text(payload: TextIngestRequest) -> dict[str, Any]:
    if not store.get_notebook(payload.notebook_id):
        raise HTTPException(404, "Notebook not found")
    if not payload.content.strip():
        raise HTTPException(400, "Text content cannot be empty")
    title = payload.title.strip() or payload.content.strip().splitlines()[0][:60]
    src = store.create_source(
        notebook_id=payload.notebook_id,
        title=title,
        source_type="text",
        origin="Pasted Text",
        status="processing",
        progress_msg="Indexing text…",
    )
    executor.submit(_ingest_text_worker, src["id"], payload.notebook_id, title, payload.content)
    return {"sources": [src]}


@app.post("/api/notebooks/{notebook_id}/reindex")
def reindex_embeddings(notebook_id: str) -> dict[str, Any]:
    if not get_gemini_api_key():
        raise HTTPException(400, "Gemini API key is required to generate embeddings.")
    missing = store.get_chunks_missing_embeddings(notebook_id=notebook_id, limit=1000)
    if not missing:
        return {"updated": 0, "message": "All chunks already have embeddings!"}
    s = load_settings()
    emb_model = s.get("embedding_model") or "gemini-embedding-001"
    texts = [m["content"] for m in missing]
    vecs = rag.embed_texts(texts, model=emb_model)
    if not vecs:
        raise HTTPException(502, "Failed to generate embeddings from Gemini API. Check your API key and quota.")
    store.update_chunk_embeddings([(m["id"], v) for m, v in zip(missing, vecs)], emb_model)
    return {"updated": len(vecs), "message": f"Generated embeddings for {len(vecs)} chunks."}


class ChatCreate(BaseModel):
    title: str = "New Chat"


class ChatRename(BaseModel):
    title: str


# ---------------- Chats & Messages ----------------

@app.get("/api/notebooks/{notebook_id}/chats")
def list_chats(notebook_id: str) -> dict[str, Any]:
    if not store.get_notebook(notebook_id):
        raise HTTPException(404, "Notebook not found")
    return {"chats": store.list_chats(notebook_id)}


@app.post("/api/notebooks/{notebook_id}/chats")
def create_chat(notebook_id: str, payload: ChatCreate) -> dict[str, Any]:
    if not store.get_notebook(notebook_id):
        raise HTTPException(404, "Notebook not found")
    return {"chat": store.create_chat(notebook_id, payload.title)}


@app.patch("/api/chats/{chat_id}")
def rename_chat(chat_id: str, payload: ChatRename) -> dict[str, Any]:
    chat = store.rename_chat(chat_id, payload.title)
    if not chat:
        raise HTTPException(404, "Chat not found")
    return {"chat": chat}


@app.delete("/api/chats/{chat_id}")
def delete_chat(chat_id: str) -> dict[str, Any]:
    ok = store.delete_chat(chat_id)
    if not ok:
        raise HTTPException(404, "Chat not found")
    return {"deleted": True}


@app.get("/api/chats/{chat_id}/messages")
def list_chat_messages(chat_id: str) -> dict[str, Any]:
    chat = store.get_chat(chat_id)
    if not chat:
        raise HTTPException(404, "Chat not found")
    return {"messages": store.list_messages(chat["notebook_id"], chat_id=chat_id)}


@app.delete("/api/chats/{chat_id}/messages")
def clear_chat_messages(chat_id: str) -> dict[str, Any]:
    chat = store.get_chat(chat_id)
    if not chat:
        raise HTTPException(404, "Chat not found")
    store.clear_messages(chat["notebook_id"], chat_id=chat_id)
    return {"cleared": True}


@app.get("/api/notebooks/{notebook_id}/messages")
def list_messages(notebook_id: str) -> dict[str, Any]:
    return {"messages": store.list_messages(notebook_id)}


@app.delete("/api/notebooks/{notebook_id}/messages")
def clear_messages(notebook_id: str) -> dict[str, Any]:
    store.clear_messages(notebook_id)
    return {"cleared": True}


@app.post("/api/chat/stream")
async def chat_stream(
    notebook_id: str = Form(...),
    question: str = Form(...),
    mode: str = Form("grounded"),
    chat_id: str = Form(""),
    source_ids_json: str = Form(""),
    strict_grounding: str = Form(""),
    web_search: str = Form(""),
    images: list[UploadFile] = File(default=[]),
) -> StreamingResponse:
    if not store.get_notebook(notebook_id):
        raise HTTPException(404, "Notebook not found")
    q = question.strip()
    if not q:
        raise HTTPException(400, "Question cannot be empty")

    source_ids: list[str] | None = None
    if source_ids_json.strip():
        try:
            parsed = json.loads(source_ids_json)
            if isinstance(parsed, list):
                source_ids = [str(x) for x in parsed]
        except Exception:
            source_ids = None

    s = load_settings()
    strict = s.get("strict_grounding", False) if strict_grounding == "" else strict_grounding.lower() in ("true", "1", "yes")
    use_web_search = s.get("web_search", True) if web_search == "" else web_search.lower() in ("true", "1", "yes")
    top_k = int(s.get("top_k", 8))

    # Read optional direct image attachments for this turn
    attached_images: list[tuple[bytes, str]] = []
    attachment_meta: list[dict[str, Any]] = []
    for img in images or []:
        data = await img.read()
        if not data:
            continue
        mime = img.content_type or mimetypes.guess_type(img.filename or "")[0] or "image/png"
        if mime.startswith("image/"):
            attached_images.append((data, mime))
            saved_name = f"chat_{uuid.uuid4().hex[:8]}_{re_safe(img.filename or 'image.png')}"
            (UPLOADS_DIR / saved_name).write_bytes(data)
            attachment_meta.append({"name": img.filename or "image.png", "url": f"/api/files/{saved_name}", "mime": mime})

    active_chat_id = chat_id.strip() or store.ensure_notebook_chat(notebook_id)["id"]
    history = store.list_messages(notebook_id, chat_id=active_chat_id)
    user_msg = store.add_message(
        notebook_id=notebook_id,
        chat_id=active_chat_id,
        role="user",
        content=q,
        mode=mode,
        attachments=attachment_meta,
    )

    def event_stream() -> Any:
        def sse(event: str, data: Any) -> str:
            return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"

        yield sse("user_message", user_msg)

        if not get_gemini_api_key():
            # Still perform hybrid/FTS retrieval so user sees matching chunks even without key!
            chunks = store.hybrid_search(notebook_id=notebook_id, query=q, source_ids=source_ids, top_k=top_k)
            _, _, citations = rag.build_rag_prompt(q, chunks, mode=mode, strict_grounding=strict)
            yield sse("citations", {"citations": citations})
            fallback_msg = (
                "⚠️ **Gemini API key is not configured yet.** Open **Settings** (top-right) and paste your free Gemini API key to generate full AI answers.\n\n"
                f"In the meantime, keyword search found **{len(citations)} matching excerpt(s)** from your sources — click any source pill below to inspect them."
            )
            yield sse("token", {"text": fallback_msg})
            saved = store.add_message(
                notebook_id=notebook_id, chat_id=active_chat_id, role="assistant", content=fallback_msg, mode=mode, citations=citations
            )
            yield sse("done", {"message": saved})
            return

        try:
            # Always gather active selected sources catalog sorted in true playlist order (1, 2, 3...)
            raw_selected = [
                x for x in store.list_sources(notebook_id)
                if x["status"] == "ready" and (x["id"] in source_ids if source_ids is not None else x["selected"])
            ]
            selected_sources = sorted(
                raw_selected,
                key=lambda x: (
                    x.get("group_title") or "",
                    int(x.get("metadata", {}).get("playlist_index"))
                    if isinstance(x.get("metadata", {}).get("playlist_index"), int)
                    else 999999,
                    x["title"],
                ),
            )
            source_catalog = [
                {
                    "title": x["title"],
                    "source_type": x["source_type"],
                    "group_title": x.get("group_title", ""),
                }
                for x in selected_sources
            ]

            # Detect broad "all videos / all topics / every source / entire playlist" questions
            ql = q.lower()
            is_broad_all_query = len(selected_sources) >= 3 and any(
                phrase in ql
                for phrase in (
                    "all videos", "all video", "all topics", "all topic", "all lectures",
                    "every video", "every topic", "entire playlist", "whole playlist",
                    "full playlist", "list all", "all sources", "all files", "video 1",
                )
            )

            # Retrieve context
            if is_broad_all_query:
                chunks = store.get_playlist_overview_chunks(
                    notebook_id=notebook_id,
                    source_ids=source_ids,
                    max_sources=min(len(selected_sources), 100),
                )
            elif mode in ("summary", "takeaways", "quiz", "compare") and len(q.split()) < 10:
                chunks = store.get_overview_chunks(
                    notebook_id=notebook_id,
                    source_ids=source_ids,
                    max_chunks=max(top_k * 2, min(len(selected_sources), 30)),
                )
            else:
                search_q = rag.rewrite_search_query(q, history)
                # Only call Gemini embeddings API if at least one selected source has vector embeddings
                has_any_emb = any(x["has_embeddings"] for x in selected_sources)
                q_emb = rag.embed_query(search_q) if has_any_emb else None
                effective_top_k = max(top_k, 14) if len(selected_sources) >= 10 else top_k
                chunks = store.hybrid_search(
                    notebook_id=notebook_id,
                    query=search_q,
                    query_embedding=q_emb,
                    source_ids=source_ids,
                    top_k=effective_top_k,
                    allow_fallback=strict,
                )

            web_sources_collected: list[dict[str, Any]] = []
            citations, token_gen = rag.stream_rag_answer(
                question=q,
                chunks=chunks,
                history=history,
                mode=mode,
                strict_grounding=strict,
                web_search=use_web_search,
                attached_images=attached_images,
                web_sources_out=web_sources_collected,
                source_catalog=source_catalog,
            )
            yield sse("citations", {"citations": citations})

            full_answer_parts: list[str] = []
            for tok in token_gen:
                full_answer_parts.append(tok)
                yield sse("token", {"text": tok})

            # Append live web grounding links as clickable citations so they persist across reloads
            all_citations = list(citations)
            next_num = len(all_citations) + 1
            for ws in web_sources_collected:
                all_citations.append(
                    {
                        "number": next_num,
                        "chunk_id": f"web_{next_num}",
                        "source_id": "",
                        "source_title": ws["title"],
                        "source_type": "webpage",
                        "group_title": "",
                        "origin": ws["url"],
                        "url": ws["url"],
                        "label": f"Web: {ws['title']}",
                        "excerpt": ws["url"],
                        "full_content": "",
                        "chunk_index": 0,
                        "metadata": {"is_web": True},
                        "methods": ["web"],
                    }
                )
                next_num += 1

            final_text = "".join(full_answer_parts).strip() or "(Empty response from model.)"
            evaluation = rag.evaluate_rag_response(
                question=q,
                answer=final_text,
                citations=all_citations,
                source_catalog=source_catalog,
                strict_grounding=strict,
            )
            saved = store.add_message(
                notebook_id=notebook_id,
                chat_id=active_chat_id,
                role="assistant",
                content=final_text,
                mode=mode,
                citations=all_citations,
                evaluation=evaluation,
            )
            yield sse("done", {"message": saved})
        except Exception as e:
            logger.exception("Chat streaming error")
            err_msg = f"❌ Error generating answer: {e}"
            saved = store.add_message(
                notebook_id=notebook_id, chat_id=active_chat_id, role="assistant", content=err_msg, mode=mode, citations=[]
            )
            yield sse("error", {"error": str(e), "message": saved})

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


# ---------------- Static Frontend (if built) ----------------

FRONTEND_DIST = BASE_DIR / "frontend" / "dist"
if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str) -> FileResponse:
        if full_path.startswith("api/"):
            raise HTTPException(404, "API route not found")
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.exists() and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(FRONTEND_DIST / "index.html"))
