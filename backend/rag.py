from __future__ import annotations

import logging
import re
import time
from typing import Any, Generator

from google import genai
from google.genai import types

from .config import get_gemini_api_key, load_settings

logger = logging.getLogger("omnirag.rag")

# In-memory health cache so we don't waste seconds re-hitting 429/503/404 models on every turn
_MODEL_COOLDOWN: dict[str, float] = {}
_LAST_WORKING_MODEL: str | None = None
_WEB_SEARCH_COOLDOWN_UNTIL: float = 0.0


def _mark_model_failed(model: str, err_text: str) -> None:
    low = err_text.lower()
    if "404" in low or "not found" in low or "deprecated" in low:
        ttl = 3600.0
    elif "429" in low or "quota" in low or "resource_exhausted" in low:
        ttl = 180.0
    else:
        ttl = 90.0
    _MODEL_COOLDOWN[model] = time.time() + ttl


def _mark_model_ok(model: str) -> None:
    global _LAST_WORKING_MODEL
    _LAST_WORKING_MODEL = model
    _MODEL_COOLDOWN.pop(model, None)


def _is_in_cooldown(model: str) -> bool:
    until = _MODEL_COOLDOWN.get(model, 0.0)
    if until and time.time() < until:
        return True
    if until:
        _MODEL_COOLDOWN.pop(model, None)
    return False


def _make_client(api_key: str) -> genai.Client:
    """Create a Gemini client pinned to v1beta so aliases, embeddings, and multimodal models all work."""
    return genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(api_version="v1beta"),
    )


def get_client(api_key: str | None = None) -> genai.Client:
    key = (api_key or get_gemini_api_key()).strip()
    if not key:
        raise ValueError("Gemini API key is not configured. Open Settings to add your API key.")
    return _make_client(key)


def _strip_model_prefix(name: str) -> str:
    return name[len("models/") :] if name.startswith("models/") else name


def _discover_models(client: genai.Client) -> tuple[list[str], list[str]]:
    """Return (chat_models, embedding_models) available to the given client key."""
    chat_models: list[str] = []
    emb_models: list[str] = []
    for m in client.models.list():
        raw_name = getattr(m, "name", "") or ""
        name = _strip_model_prefix(raw_name)
        lower = name.lower()
        actions = [str(a).lower() for a in (getattr(m, "supported_actions", None) or [])]
        if "embed" in lower or any("embedcontent" in a for a in actions):
            if "aqa" not in lower:
                emb_models.append(name)
        elif "gemini" in lower:
            # Exclude non-text/chat specialized endpoints
            skip_tokens = ("tts", "image-generation", "imagen", "veo", "audio", "robotics", "computer-use", "live")
            if not any(tok in lower for tok in skip_tokens):
                if not actions or any("generatecontent" in a for a in actions):
                    chat_models.append(name)
    return sorted(set(chat_models)), sorted(set(emb_models))


_FALLBACK_RETRY_TOKENS = (
    "404",
    "not found",
    "not supported",
    "deprecated",
    "invalid model",
    "503",
    "unavailable",
    "high demand",
    "overloaded",
    "429",
    "resource_exhausted",
    "quota",
)


def _is_retryable_model_error(err_text: str) -> bool:
    low = err_text.lower()
    return any(tok in low for tok in _FALLBACK_RETRY_TOKENS)


def _build_chat_candidates(primary: str, discovered: list[str] | None = None, limit: int = 6) -> list[str]:
    ordered_defaults = [
        "gemini-3.5-flash-lite",
        "gemini-flash-lite-latest",
        "gemini-flash-latest",
        "gemini-3.8-flash",
        "gemini-3.6-flash",
        "gemini-3.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-2.5-flash",
    ]
    raw_cands: list[str] = []
    # 1. Try the last model that actually succeeded first (huge speedup!)
    if _LAST_WORKING_MODEL and not _is_in_cooldown(_LAST_WORKING_MODEL):
        raw_cands.append(_LAST_WORKING_MODEL)
    # 2. Try user's configured primary model
    if primary and primary not in raw_cands:
        raw_cands.append(primary)
    pool = discovered or ordered_defaults
    for p in ordered_defaults:
        if p in pool and p not in raw_cands:
            raw_cands.append(p)
    for m in sorted(pool, reverse=True):
        if "flash" in m and "exp" not in m and m not in raw_cands:
            raw_cands.append(m)
    for m in pool:
        if m not in raw_cands:
            raw_cands.append(m)

    # Put non-cooldown models first; keep cooldown models as last resort
    healthy = [m for m in raw_cands if not _is_in_cooldown(m)]
    cooling = [m for m in raw_cands if _is_in_cooldown(m)]
    return (healthy + cooling)[:limit]


def _pick_best_chat_model(chat_models: list[str]) -> str | None:
    if not chat_models:
        return None
    cands = _build_chat_candidates("", chat_models, limit=1)
    return cands[0] if cands else chat_models[0]


def _pick_best_embedding_model(emb_models: list[str]) -> str | None:
    if not emb_models:
        return None
    for p in ("gemini-embedding-001", "gemini-embedding-2", "gemini-embedding-2-preview", "text-embedding-004"):
        if p in emb_models:
            return p
    return emb_models[0]


def test_gemini_connection(api_key: str | None = None, model: str | None = None) -> dict[str, Any]:
    s = load_settings()
    key = (api_key or s.get("gemini_api_key") or "").strip()
    if key.startswith("••••"):
        key = (s.get("gemini_api_key") or "").strip()
    if not key:
        return {"ok": False, "error": "No API key provided."}

    client = _make_client(key)
    requested_model = (model or s.get("chat_model") or "gemini-flash-latest").strip()
    requested_emb = (s.get("embedding_model") or "gemini-embedding-001").strip()

    # First discover live models available for this key (also validates key immediately!)
    chat_models: list[str] = []
    emb_models: list[str] = []
    try:
        chat_models, emb_models = _discover_models(client)
    except Exception as e:
        return {"ok": False, "error": str(e)}

    # Pick chat model: use requested if it works, otherwise auto-fallback to best available
    use_model = requested_model
    switched_chat = False
    reply_text = ""
    last_chat_err = ""

    candidates = _build_chat_candidates(requested_model, chat_models, limit=8)

    for cand in candidates:
        try:
            resp = client.models.generate_content(
                model=cand,
                contents="Reply with exactly: OK",
                config=types.GenerateContentConfig(max_output_tokens=16, temperature=0.0),
            )
            use_model = cand
            switched_chat = cand != requested_model
            reply_text = (resp.text or "").strip()
            last_chat_err = ""
            break
        except Exception as e:
            last_chat_err = str(e)
            logger.warning("Model test failed for %s: %s", cand, last_chat_err[:200])
            if not _is_retryable_model_error(last_chat_err):
                break

    if last_chat_err:
        return {
            "ok": False,
            "error": last_chat_err,
            "available_chat_models": chat_models,
            "available_embedding_models": emb_models,
        }

    # Test embedding model (with auto-fallback)
    emb_candidates = [requested_emb]
    best_emb = _pick_best_embedding_model(emb_models)
    if best_emb and best_emb not in emb_candidates:
        emb_candidates.append(best_emb)

    emb_ok = False
    emb_model_used = requested_emb
    switched_emb = False
    emb_dim = 0
    emb_err = ""
    for ec in emb_candidates:
        try:
            emb_resp = client.models.embed_content(model=ec, contents="hello")
            if emb_resp.embeddings and emb_resp.embeddings[0].values:
                emb_ok = True
                emb_model_used = ec
                switched_emb = ec != requested_emb
                emb_dim = len(emb_resp.embeddings[0].values)
                emb_err = ""
                break
        except Exception as e:
            emb_err = str(e)

    return {
        "ok": True,
        "chat_model": use_model,
        "switched_chat_model": switched_chat,
        "reply": reply_text,
        "embedding_ok": emb_ok,
        "embedding_model": emb_model_used,
        "switched_embedding_model": switched_emb,
        "embedding_dim": emb_dim,
        "embedding_error": emb_err,
        "available_chat_models": chat_models,
        "available_embedding_models": emb_models,
    }


def list_available_models(api_key: str | None = None) -> list[str]:
    try:
        client = get_client(api_key)
        chat_models, _ = _discover_models(client)
        return chat_models
    except Exception:
        return []


def embed_texts(
    texts: list[str],
    model: str | None = None,
    task_type: str = "RETRIEVAL_DOCUMENT",
    batch_size: int = 32,
) -> list[list[float]] | None:
    """Embed a list of strings using Gemini embeddings. Returns None if no API key."""
    key = get_gemini_api_key()
    if not key or not texts:
        return None
    s = load_settings()
    emb_model = model or s.get("embedding_model") or "gemini-embedding-001"
    client = get_client(key)
    all_vectors: list[list[float]] = []

    for i in range(0, len(texts), batch_size):
        batch = [t[:8000] if t else " " for t in texts[i : i + batch_size]]
        last_err: Exception | None = None
        for attempt in range(3):
            try:
                resp = client.models.embed_content(
                    model=emb_model,
                    contents=batch,
                    config=types.EmbedContentConfig(task_type=task_type),
                )
                if not resp.embeddings or len(resp.embeddings) != len(batch):
                    raise RuntimeError("Unexpected embedding response length.")
                all_vectors.extend([list(e.values) for e in resp.embeddings])
                last_err = None
                break
            except Exception as e:
                last_err = e
                # Retry without task_type in case model rejects it
                if attempt == 0:
                    try:
                        resp = client.models.embed_content(model=emb_model, contents=batch)
                        if resp.embeddings and len(resp.embeddings) == len(batch):
                            all_vectors.extend([list(e.values) for e in resp.embeddings])
                            last_err = None
                            break
                    except Exception as e2:
                        last_err = e2
                time.sleep(1.2 * (attempt + 1))
        if last_err is not None:
            logger.warning("Embedding batch failed (%s): %s", emb_model, last_err)
            return None
    return all_vectors


def embed_query(query: str, model: str | None = None) -> list[float] | None:
    vecs = embed_texts([query], model=model, task_type="RETRIEVAL_QUERY", batch_size=1)
    if vecs and vecs[0]:
        return vecs[0]
    return None


def _generate_with_fallback(
    client: genai.Client,
    primary_model: str,
    contents: Any,
    config: types.GenerateContentConfig,
) -> str:
    last_err: Exception | None = None
    for cand in _build_chat_candidates(primary_model, limit=5):
        try:
            resp = client.models.generate_content(model=cand, contents=contents, config=config)
            _mark_model_ok(cand)
            return (resp.text or "").strip()
        except Exception as e:
            last_err = e
            err_str = str(e)
            _mark_model_failed(cand, err_str)
            logger.warning("generate_content failed on %s (%s); trying fallback…", cand, err_str[:160])
            if not _is_retryable_model_error(err_str):
                raise
    if last_err:
        raise last_err
    return ""


def extract_image_with_gemini(image_bytes: bytes, mime_type: str, filename: str = "image") -> str:
    """Use Gemini Vision to extract all text (OCR) and detailed semantic description of an image."""
    s = load_settings()
    model = s.get("vision_model") or s.get("chat_model") or "gemini-flash-latest"
    client = get_client()
    prompt = (
        "You are indexing this image for a RAG (Retrieval-Augmented Generation) knowledge base. "
        "Extract EVERYTHING useful accurately and thoroughly:\n"
        "1. **Summary**: What this image shows in 1-3 sentences.\n"
        "2. **Extracted Text (OCR)**: Transcribe ALL visible text verbatim, preserving structure, headings, labels, code, formulas, numbers, and tables (use Markdown tables if tabular).\n"
        "3. **Visual Details / Diagrams / Charts**: Describe key visual elements, relationships, chart axes/values/trends, UI components, or annotations accurately.\n"
        "Do NOT invent details that are not visible."
    )
    return _generate_with_fallback(
        client,
        model,
        [types.Part.from_bytes(data=image_bytes, mime_type=mime_type), prompt],
        types.GenerateContentConfig(temperature=0.1),
    )


def extract_pdf_with_gemini(pdf_bytes: bytes, filename: str = "document.pdf") -> str:
    """Fallback for scanned/image-heavy PDFs: use Gemini multimodal PDF understanding."""
    s = load_settings()
    model = s.get("vision_model") or s.get("chat_model") or "gemini-flash-latest"
    client = get_client()
    prompt = (
        "Extract all text, tables, headings, formulas, and meaningful descriptions of charts/diagrams "
        "from this PDF document faithfully page by page. Prefix each page clearly with '[Page N]'. "
        "Transcribe visible text accurately and preserve structure using Markdown. Do not invent facts."
    )
    return _generate_with_fallback(
        client,
        model,
        [types.Part.from_bytes(data=pdf_bytes, mime_type="application/pdf"), prompt],
        types.GenerateContentConfig(temperature=0.1),
    )


def extract_youtube_with_gemini(url: str) -> str:
    """Fallback when a YouTube video has no captions/transcript available."""
    s = load_settings()
    model = s.get("chat_model") or "gemini-flash-latest"
    client = get_client()
    prompt = (
        "Watch and thoroughly transcribe/document this YouTube video for a RAG knowledge base. "
        "Include approximate timestamps like [MM:SS] for each section or topic change. "
        "Capture all spoken explanations, key facts, code/commands/formulas shown on screen, lists, "
        "and main takeaways accurately without fabricating anything."
    )
    return _generate_with_fallback(
        client,
        model,
        [types.Part.from_uri(file_uri=url, mime_type="video/*"), prompt],
        types.GenerateContentConfig(temperature=0.1),
    )


def rewrite_search_query(question: str, history: list[dict[str, Any]]) -> str:
    """Fast query rewriting only for short ambiguous follow-ups, using a healthy flash-lite model."""
    if not history:
        return question
    key = get_gemini_api_key()
    if not key:
        return question
    # Only spend an extra LLM call when the question actually has an ambiguous pronoun
    words = set(question.lower().split())
    pronouns = {"it", "its", "this", "that", "they", "them", "their", "these", "those", "he", "she", "more"}
    if len(question.split()) >= 7 or not (words & pronouns):
        return question
    fast_model = _LAST_WORKING_MODEL or "gemini-3.5-flash-lite"
    if _is_in_cooldown(fast_model):
        return question
    try:
        recent = history[-2:]
        hist_text = "\n".join(f"{m['role'].upper()}: {m['content'][:250]}" for m in recent)
        client = get_client(key)
        resp = client.models.generate_content(
            model=fast_model,
            contents=(
                "Rewrite the latest question as a concise standalone search query. "
                "Return ONLY the query.\n\n"
                f"Conversation:\n{hist_text}\n\nLatest question: {question}"
            ),
            config=types.GenerateContentConfig(max_output_tokens=48, temperature=0.0),
        )
        _mark_model_ok(fast_model)
        rewritten = (resp.text or "").strip().strip('"')
        return rewritten if rewritten else question
    except Exception as e:
        _mark_model_failed(fast_model, str(e))
        return question


def _format_source_label(chunk: dict[str, Any]) -> str:
    meta = chunk.get("metadata") or {}
    parts = [chunk.get("source_title", "Source")]
    if chunk.get("group_title"):
        parts.append(f"Playlist: {chunk['group_title']}")
    if meta.get("timestamp_label"):
        parts.append(f"@{meta['timestamp_label']}")
    elif meta.get("page"):
        parts.append(f"Page {meta['page']}")
    elif meta.get("slide"):
        parts.append(f"Slide {meta['slide']}")
    elif meta.get("sheet"):
        parts.append(f"Sheet: {meta['sheet']}")
    elif meta.get("section"):
        parts.append(str(meta["section"]))
    return " | ".join(parts)


MODE_INSTRUCTIONS = {
    "grounded": (
        "Answer the user's question clearly, thoroughly, and accurately using Markdown formatting "
        "(headings, bullets, tables, or code blocks where helpful)."
    ),
    "summary": (
        "Produce a well-structured, comprehensive summary of the provided sources: "
        "include an Executive Overview, Key Points grouped by theme/source, Important Facts/Numbers, and Conclusions."
    ),
    "takeaways": (
        "Extract crisp, actionable key takeaways, insights, definitions, and notable quotes/facts from the provided sources."
    ),
    "quiz": (
        "Create a helpful study guide & practice quiz based strictly on the provided sources: "
        "5–8 key concepts, 5 multiple-choice or short-answer questions, and a collapsible/separate Answer Key with citations."
    ),
    "compare": (
        "Compare and contrast what the different sources say about the topic, highlighting agreements, "
        "differences, complementary details, and a clean Markdown comparison table when helpful."
    ),
}


def build_rag_prompt(
    question: str,
    chunks: list[dict[str, Any]],
    mode: str = "grounded",
    strict_grounding: bool = False,
    web_search: bool = True,
    source_catalog: list[dict[str, Any]] | None = None,
) -> tuple[str, str, list[dict[str, Any]]]:
    """Return (system_instruction, user_prompt, citations_list)."""
    citations: list[dict[str, Any]] = []
    context_blocks: list[str] = []

    for i, ch in enumerate(chunks, start=1):
        meta = ch.get("metadata") or {}
        label = _format_source_label(ch)
        url = meta.get("timestamp_url") or ch.get("origin") or ""
        citations.append(
            {
                "number": i,
                "chunk_id": ch["chunk_id"],
                "source_id": ch["source_id"],
                "source_title": ch["source_title"],
                "source_type": ch["source_type"],
                "group_title": ch.get("group_title", ""),
                "origin": ch.get("origin", ""),
                "url": url,
                "label": label,
                "excerpt": ch["content"][:420] + ("…" if len(ch["content"]) > 420 else ""),
                "full_content": ch["content"],
                "chunk_index": ch.get("chunk_index", 0),
                "metadata": meta,
                "score": ch.get("score"),
                "semantic_score": ch.get("semantic_score"),
                "keyword_score": ch.get("keyword_score"),
                "methods": ch.get("methods", []),
            }
        )
        context_blocks.append(f"[{i}] {label}\n{ch['content']}")

    context_text = "\n\n---\n\n".join(context_blocks) if context_blocks else "(No relevant source excerpts found.)"
    mode_instruction = MODE_INSTRUCTIONS.get(mode, MODE_INSTRUCTIONS["grounded"])

    if strict_grounding:
        grounding_rule = (
            "CRITICAL GROUNDING RULES:\n"
            "- Rely STRICTLY on the numbered source excerpts provided below (and any image attached to this message).\n"
            "- Do NOT use outside knowledge to fill gaps or invent facts, numbers, URLs, or quotes.\n"
            "- If the provided sources do not contain enough information to answer part or all of the question, "
            "explicitly say: \"Based on the provided sources, I couldn't find enough information about …\" and mention what IS present if relevant.\n"
            "- Cite sources inline right after each claim using bracketed numbers like [1] or [1][3]. "
            "Every citation number MUST match one of the provided excerpt numbers."
        )
    elif web_search:
        grounding_rule = (
            "HYBRID GROUNDING + LIVE WEB RULES:\n"
            "- First prioritize the numbered source excerpts provided below and cite them inline as [1], [2], etc.\n"
            "- Do NOT refuse to answer if the uploaded sources are missing details or empty. "
            "Freely use **Google Search** (live internet) and your general knowledge to fill gaps, explain concepts, "
            "verify facts, or answer questions that aren't fully covered in the sources.\n"
            "- Clearly distinguish what came from the user's sources (cite `[1]`, `[2]`) versus live web/general info "
            "(briefly note *(from web)* or *(general context)* when switching away from the user's resources)."
        )
    else:
        grounding_rule = (
            "HYBRID GROUNDING RULES:\n"
            "- Prioritize the numbered source excerpts provided below and cite them inline as [1], [2], etc.\n"
            "- When the sources don't cover part of the question, smoothly answer using your general knowledge "
            "and briefly note *(general context)* for points not found in the sources."
        )

    system_instruction = (
        "You are Recallio, an expert multimodal research assistant that answers questions accurately "
        "from YouTube videos, playlists, web links, PDFs, documents, spreadsheets, slides, images, and text.\n\n"
        f"{grounding_rule}\n\n"
        f"TASK MODE: {mode_instruction}\n\n"
        "FORMATTING: Use clean Markdown with proper LaTeX math for all equations, calculus, linear algebra, physics, and formulas:\n"
        "- For any standalone equation, integral, limit, summation, matrix (`\\begin{pmatrix}...\\end{pmatrix}`), piecewise function (`\\begin{cases}...\\end{cases}`), or multi-line derivation (`\\begin{aligned}...\\end{aligned}`), ALWAYS use a centered display block with `$$` on its own lines:\n"
        "  $$\n  I = \\int_0^{\\pi/2} \\frac{\\sin^{3/2} x}{\\sin^{3/2} x + \\cos^{3/2} x}\\,dx \\quad \\text{--- (1)}\n  $$\n"
        "- Put each step's equation in its own `$$` block (never cram multiple equations onto one line), and highlight final math answers with `\\boxed{...}` when appropriate.\n"
        "- Use single `$...$` only for short inline expressions (e.g., `$\\sin(\\pi/2 - x) = \\cos x$`).\n"
        "- For plain currency amounts, write `$100` (avoid two unescaped `$` in one paragraph)."
    )

    catalog_block = ""
    if source_catalog:
        lines = []
        for idx, s in enumerate(source_catalog[:250], start=1):
            extra = []
            if s.get("source_type"):
                extra.append(s["source_type"])
            if s.get("group_title"):
                extra.append(f"playlist: {s['group_title']}")
            meta_str = f" ({', '.join(extra)})" if extra else ""
            lines.append(f"- {idx}. {s.get('title', 'Untitled')}{meta_str}")
        more = f"\n- ... and {len(source_catalog) - 250} more sources" if len(source_catalog) > 250 else ""
        catalog_block = (
            f"COMPLETE LIST OF ACTIVE SOURCES ({len(source_catalog)} total — use this when asked to list all topics, videos, files, or overview):\n"
            + "\n".join(lines)
            + more
            + "\n\n---\n"
        )

    if context_blocks:
        user_prompt = (
            f"{catalog_block}"
            f"RETRIEVED EXCERPTS:\n\n{context_text}\n\n"
            f"---\nUSER QUESTION: {question}\n\n"
            "Provide a clear, complete, well-structured answer. Use the COMPLETE LIST OF ACTIVE SOURCES for questions about all topics/videos/files, "
            "and cite retrieved excerpts inline as [1], [2], etc."
        )
    elif strict_grounding:
        user_prompt = (
            f"{catalog_block}"
            f"RETRIEVED EXCERPTS:\n\n(No matching excerpts found in your selected sources.)\n\n"
            f"---\nUSER QUESTION: {question}\n\n"
            "Follow the strict grounding rules (you may use the source list above if the user is asking what sources/topics exist)."
        )
    else:
        user_prompt = (
            f"{catalog_block}"
            f"USER QUESTION: {question}\n\n"
            "(No matching excerpts were found in the user's selected files for this question. "
            "If the user is asking to list their sources/topics, use the list above. "
            "Otherwise, answer directly using live Google Search or general knowledge, and briefly note *(from web)* or *(general context)*.)"
        )
    return system_instruction, user_prompt, citations


def _extract_web_sources(chunk: Any, seen_urls: set[str]) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    candidates = getattr(chunk, "candidates", None) or []
    for cand in candidates:
        gm = getattr(cand, "grounding_metadata", None)
        if not gm:
            continue
        g_chunks = getattr(gm, "grounding_chunks", None) or []
        for gc in g_chunks:
            web = getattr(gc, "web", None)
            if not web:
                continue
            url = (getattr(web, "uri", None) or "").strip()
            title = (getattr(web, "title", None) or url).strip()
            if url and url not in seen_urls:
                seen_urls.add(url)
                found.append({"title": title, "url": url})
    return found


def stream_rag_answer(
    question: str,
    chunks: list[dict[str, Any]],
    history: list[dict[str, Any]],
    mode: str = "grounded",
    strict_grounding: bool = False,
    web_search: bool = True,
    attached_images: list[tuple[bytes, str]] | None = None,
    web_sources_out: list[dict[str, Any]] | None = None,
    source_catalog: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], Generator[str, None, None]]:
    """Build grounded/hybrid prompt and return (citations, token_generator)."""
    s = load_settings()
    model = s.get("chat_model") or "gemini-3.5-flash-lite"
    temperature = float(s.get("temperature", 0.2))
    use_web = bool(web_search and not strict_grounding)
    system_instruction, user_prompt, citations = build_rag_prompt(
        question=question,
        chunks=chunks,
        mode=mode,
        strict_grounding=strict_grounding,
        web_search=use_web,
        source_catalog=source_catalog,
    )

    client = get_client()

    # Build multi-turn contents (recent 6 messages for continuity)
    contents: list[types.Content] = []
    for m in history[-6:]:
        role = "user" if m["role"] == "user" else "model"
        text = m["content"][:2500]
        if text:
            contents.append(types.Content(role=role, parts=[types.Part.from_text(text=text)]))

    current_parts: list[types.Part] = []
    if attached_images:
        for img_bytes, mime_type in attached_images:
            current_parts.append(types.Part.from_bytes(data=img_bytes, mime_type=mime_type))
    current_parts.append(types.Part.from_text(text=user_prompt))
    contents.append(types.Content(role="user", parts=current_parts))

    global _WEB_SEARCH_COOLDOWN_UNTIL
    web_tool_allowed = use_web and (time.time() >= _WEB_SEARCH_COOLDOWN_UNTIL)
    tools = [types.Tool(google_search=types.GoogleSearch())] if web_tool_allowed else None

    def _gen() -> Generator[str, None, None]:
        global _WEB_SEARCH_COOLDOWN_UNTIL
        # Build candidate list with a quick same-model retry for transient 503 spikes
        base_cands = _build_chat_candidates(model, limit=6)
        candidates: list[str] = []
        if base_cands:
            candidates.append(base_cands[0])
            candidates.append(base_cands[0])
            candidates.extend(base_cands[1:])

        seen_urls: set[str] = set()
        last_err: Exception | None = None
        for idx, cand in enumerate(candidates):
            emitted_any = False
            attempt_tools = tools if (time.time() >= _WEB_SEARCH_COOLDOWN_UNTIL) else None
            is_retry_same = idx > 0 and cand == candidates[idx - 1]
            if is_retry_same:
                time.sleep(0.5)
            for _tool_try in range(2 if attempt_tools else 1):
                try:
                    cfg_kwargs: dict[str, Any] = {
                        "system_instruction": system_instruction,
                        "temperature": temperature,
                    }
                    if attempt_tools:
                        cfg_kwargs["tools"] = attempt_tools
                    stream = client.models.generate_content_stream(
                        model=cand,
                        contents=contents,
                        config=types.GenerateContentConfig(**cfg_kwargs),
                    )
                    for chunk in stream:
                        if web_sources_out is not None and attempt_tools:
                            new_ws = _extract_web_sources(chunk, seen_urls)
                            if new_ws:
                                web_sources_out.extend(new_ws)
                        txt = getattr(chunk, "text", None)
                        if txt:
                            if txt.strip():
                                if not emitted_any:
                                    _mark_model_ok(cand)
                                emitted_any = True
                            yield txt
                    _mark_model_ok(cand)
                    return
                except Exception as e:
                    last_err = e
                    err_str = str(e)
                    low = err_str.lower()
                    # If model/tier rejects or rate-limits the Google Search tool, cool it down and retry without tools
                    if not emitted_any and attempt_tools and (
                        "tool" in low or "search" in low or "not supported" in low or "400" in low
                        or "429" in low or "quota" in low or "resource_exhausted" in low
                    ):
                        logger.warning("Web search tool unavailable on %s (%s); falling back to hybrid answer…", cand, err_str[:120])
                        if "429" in low or "quota" in low or "resource_exhausted" in low:
                            _WEB_SEARCH_COOLDOWN_UNTIL = time.time() + 1800.0
                        attempt_tools = None
                        continue
                    # For transient 503 mid-stream retry, don't immediately abort before trying fallbacks
                    if is_retry_same or "503" not in low:
                        _mark_model_failed(cand, err_str)
                    if not _is_retryable_model_error(err_str):
                        raise
                    if emitted_any and "503" not in low:
                        raise
                    logger.warning("Stream failed on %s (%s); falling back…", cand, err_str[:160])
                    if emitted_any:
                        yield "\n\n*(Connection spiked momentarily — retrying seamlessly…)*\n\n"
                    break
        if last_err:
            raise last_err

    return citations, _gen()


_EVAL_STOPWORDS = {
    "the", "and", "for", "with", "that", "this", "from", "what", "when", "where",
    "which", "who", "whom", "how", "why", "are", "was", "were", "have", "has",
    "had", "does", "did", "can", "could", "will", "would", "should", "about",
    "into", "your", "their", "there", "here", "tell", "give", "show", "please",
    "explain", "based", "given", "content", "you", "not", "but", "all", "also",
    "more", "some", "such", "than", "then", "them", "they", "been", "being",
    "only", "very", "just", "like", "make", "used", "using", "each", "both",
    "our", "out", "its", "one", "two", "may", "might", "must", "shall",
}


def _content_tokens(text: str) -> set[str]:
    words = re.findall(r"[a-zA-Z0-9_]{3,}", (text or "").lower())
    return {w for w in words if w not in _EVAL_STOPWORDS}


def evaluate_rag_response(
    question: str,
    answer: str,
    citations: list[dict[str, Any]],
    source_catalog: list[dict[str, Any]] | None = None,
    strict_grounding: bool = False,
) -> dict[str, Any]:
    """Compute fast, zero-latency RAG evaluation metrics (0-100) for every answer."""
    q_tokens = _content_tokens(question)
    a_tokens = _content_tokens(answer)
    ans_clean = (answer or "").strip()
    is_refusal = "couldn't find enough information" in ans_clean.lower() or "could not find" in ans_clean.lower()
    has_web_cits = any((c.get("metadata") or {}).get("is_web") for c in citations)
    is_web_general = (
        "(general context)" in ans_clean.lower()
        or "(from web)" in ans_clean.lower()
        or has_web_cits
    )

    local_cits = [c for c in citations if not (c.get("metadata") or {}).get("is_web")]
    ctx_text = " ".join((c.get("full_content") or c.get("excerpt") or "") for c in local_cits)
    if source_catalog:
        ctx_text += " " + " ".join(s.get("title", "") for s in source_catalog)
    ctx_tokens = _content_tokens(ctx_text)

    # 1. Retrieval Quality (0-100)
    if local_cits:
        sem_scores = [c["semantic_score"] for c in local_cits if isinstance(c.get("semantic_score"), (int, float))]
        kw_hits = sum(1 for c in local_cits if c.get("keyword_score") is not None)
        cat_hits = sum(1 for c in local_cits if "catalog" in (c.get("methods") or []) or "overview" in (c.get("methods") or []))
        distinct_srcs = len({c.get("source_id") for c in local_cits if c.get("source_id")})
        overlap_q_ctx = len(q_tokens & ctx_tokens) / max(1, len(q_tokens)) if q_tokens else 0.75

        if sem_scores:
            avg_sem = sum(sem_scores[:5]) / min(5, len(sem_scores))
            sem_part = max(0.0, min(1.0, (avg_sem - 0.35) / 0.5)) * 100.0
        else:
            sem_part = 68.0 if (kw_hits > 0 or cat_hits > 0) else 50.0

        div_bonus = min(15.0, distinct_srcs * 3.0)
        rq = round(min(99, max(20, 0.55 * sem_part + 0.35 * (overlap_q_ctx * 100.0) + div_bonus)))
    elif has_web_cits and not strict_grounding:
        rq = 80
    elif is_web_general and not strict_grounding:
        rq = 0
    else:
        rq = 35 if strict_grounding else 0

    # 2. Context Coverage (0-100)
    if local_cits:
        q_cov = len(q_tokens & ctx_tokens) / max(1, len(q_tokens)) if q_tokens else 0.8
        chunk_factor = min(1.0, len(local_cits) / 4.0)
        context_score = round(min(99, max(25, (0.65 * q_cov + 0.35 * chunk_factor) * 100.0)))
    elif has_web_cits and not strict_grounding:
        context_score = 72
    elif is_web_general and not strict_grounding:
        context_score = 0
    else:
        context_score = 25 if is_refusal else 15

    # 3. Answer Accuracy (0-100)
    if not ans_clean or ans_clean.startswith("❌"):
        accuracy = 0
    elif is_refusal and strict_grounding and not local_cits:
        accuracy = 88  # Correct refusal in strict mode!
    else:
        q_in_a = len(q_tokens & a_tokens) / max(1, len(q_tokens)) if q_tokens else 0.8
        len_factor = min(1.0, len(ans_clean) / 140.0)
        cite_factor = 1.0 if (re.search(r"\[\d+\]", ans_clean) or is_web_general) else 0.65
        accuracy = round(min(98, max(35, (0.5 * q_in_a + 0.25 * len_factor + 0.25 * cite_factor) * 100.0)))

    # 4. Faithfulness / Groundedness (0-100)
    if not ans_clean or ans_clean.startswith("❌"):
        faithfulness = 0
    elif is_refusal and strict_grounding:
        faithfulness = 96
    elif local_cits and a_tokens:
        grounded_ratio = len(a_tokens & ctx_tokens) / max(1, len(a_tokens))
        cite_marks = len(re.findall(r"\[\d+\]", ans_clean))
        cite_bonus = min(18.0, cite_marks * 4.5)
        raw_f = (grounded_ratio * 100.0) * 0.95 + cite_bonus
        if is_web_general and not strict_grounding:
            raw_f = max(raw_f, 70.0)
        faithfulness = round(min(99, max(35, raw_f)))
    elif is_web_general and not strict_grounding:
        faithfulness = 76
    else:
        faithfulness = 50

    source_mode = "web_hybrid" if (is_web_general and local_cits) else (
        "web" if is_web_general else ("sources" if local_cits else "none")
    )
    overall = round((rq + context_score + accuracy + faithfulness) / 4)
    return {
        "retrieval_quality": rq,
        "context": context_score,
        "answer_accuracy": accuracy,
        "faithfulness": faithfulness,
        "overall": overall,
        "source_mode": source_mode,
        "excerpts_used": len(local_cits),
    }
