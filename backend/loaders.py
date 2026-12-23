from __future__ import annotations

import csv
import io
import json
import logging
import mimetypes
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
from bs4 import BeautifulSoup
from pypdf import PdfReader

from .chunker import Section, build_transcript_sections, format_timestamp
from .config import get_gemini_api_key
from .rag import (
    extract_image_with_gemini,
    extract_pdf_with_gemini,
    extract_youtube_with_gemini,
)

logger = logging.getLogger("omnirag.loaders")

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


@dataclass
class LoadedContent:
    title: str
    source_type: str  # youtube, webpage, pdf, docx, pptx, spreadsheet, image, text
    origin: str
    sections: list[Section]
    full_text: str
    metadata: dict[str, Any] = field(default_factory=dict)


# ---------------- URL Classification ----------------

YOUTUBE_VIDEO_RE = re.compile(
    r"(?:youtube\.com/(?:watch\?.*?v=|embed/|shorts/|live/|v/)|youtu\.be/)([A-Za-z0-9_-]{11})"
)
YOUTUBE_PLAYLIST_RE = re.compile(r"[?&]list=([A-Za-z0-9_-]+)")


def extract_youtube_video_id(url: str) -> str | None:
    m = YOUTUBE_VIDEO_RE.search(url)
    return m.group(1) if m else None


def extract_youtube_playlist_id(url: str) -> str | None:
    parsed = urlparse(url)
    host = (parsed.netloc or "").lower()
    if "youtube.com" not in host and "youtu.be" not in host:
        return None
    qs = parse_qs(parsed.query)
    if "list" in qs and qs["list"]:
        pid = qs["list"][0]
        # Skip YouTube Mix auto-playlists starting with RD only if user pasted watch?v=..&list=RD..
        if "/playlist" in parsed.path:
            return pid
        if not pid.startswith("RD"):
            return pid
    return None


def classify_url(url: str) -> tuple[str, dict[str, str]]:
    """Return ('youtube_playlist' | 'youtube_video' | 'webpage', info)."""
    url = url.strip()
    parsed = urlparse(url)
    host = (parsed.netloc or "").lower()
    is_yt = any(d in host for d in ("youtube.com", "youtu.be", "youtube-nocookie.com"))
    if is_yt:
        vid = extract_youtube_video_id(url)
        pid = extract_youtube_playlist_id(url)
        if "/playlist" in parsed.path and pid:
            return "youtube_playlist", {"playlist_id": pid}
        if pid and not vid:
            return "youtube_playlist", {"playlist_id": pid}
        if vid and pid:
            # Explicit playlist URL attached to a video watch link
            return "youtube_playlist", {"playlist_id": pid, "video_id": vid}
        if vid:
            return "youtube_video", {"video_id": vid}
    return "webpage", {}


# ---------------- YouTube Loaders ----------------

def fetch_youtube_playlist_entries(playlist_url: str, max_videos: int = 25) -> tuple[str, list[dict[str, Any]]]:
    """Use yt-dlp flat extraction to list playlist videos quickly without downloading media."""
    import yt_dlp

    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": "in_playlist",
        "skip_download": True,
        "ignoreerrors": True,
        "playlistend": max_videos if max_videos > 0 else None,
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(playlist_url, download=False)
    if not info:
        raise ValueError("Could not read YouTube playlist metadata.")

    playlist_title = info.get("title") or "YouTube Playlist"
    raw_entries = info.get("entries") or []
    entries: list[dict[str, Any]] = []
    for e in raw_entries:
        if not e:
            continue
        vid = e.get("id") or extract_youtube_video_id(e.get("url") or "")
        if not vid or len(vid) != 11:
            continue
        title = e.get("title") or f"YouTube Video ({vid})"
        if title in ("[Private video]", "[Deleted video]"):
            continue
        entries.append(
            {
                "video_id": vid,
                "url": f"https://www.youtube.com/watch?v={vid}",
                "title": title,
                "duration": e.get("duration"),
                "channel": e.get("channel") or e.get("uploader") or "",
            }
        )
    if not entries:
        raise ValueError("No accessible videos found in this playlist.")
    return playlist_title, entries


def _fetch_youtube_metadata(video_id: str, url: str) -> dict[str, Any]:
    meta: dict[str, Any] = {
        "video_id": video_id,
        "thumbnail": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
    }
    # Try oEmbed first (very fast, reliable)
    try:
        r = httpx.get(
            "https://www.youtube.com/oembed",
            params={"url": f"https://www.youtube.com/watch?v={video_id}", "format": "json"},
            timeout=10,
            headers={"User-Agent": USER_AGENT},
        )
        if r.status_code == 200:
            data = r.json()
            meta["title"] = data.get("title") or ""
            meta["channel"] = data.get("author_name") or ""
            meta["thumbnail"] = data.get("thumbnail_url") or meta["thumbnail"]
    except Exception:
        pass

    # Enrich with yt-dlp (duration, description, upload date)
    try:
        import yt_dlp

        with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True}) as ydl:
            info = ydl.extract_info(url, download=False)
            if info:
                meta["title"] = meta.get("title") or info.get("title") or f"YouTube Video ({video_id})"
                meta["channel"] = meta.get("channel") or info.get("channel") or info.get("uploader") or ""
                if info.get("duration"):
                    meta["duration"] = int(info["duration"])
                    meta["duration_label"] = format_timestamp(info["duration"])
                if info.get("upload_date"):
                    meta["upload_date"] = info["upload_date"]
                if info.get("description"):
                    meta["description"] = info["description"][:2500]
                if info.get("thumbnail"):
                    meta["thumbnail"] = info["thumbnail"]
    except Exception as e:
        logger.debug("yt-dlp metadata fetch skipped for %s: %s", video_id, e)

    meta.setdefault("title", f"YouTube Video ({video_id})")
    return meta


def _fetch_transcript_snippets(video_id: str) -> tuple[list[dict[str, Any]], str]:
    """Fetch transcript snippets using youtube-transcript-api v1.x (with language fallback)."""
    from youtube_transcript_api import YouTubeTranscriptApi

    api = YouTubeTranscriptApi()
    preferred = ["en", "en-US", "en-GB", "en-IN", "hi", "es", "fr", "de", "pt", "ja", "ko"]

    try:
        fetched = api.fetch(video_id, languages=preferred)
        return fetched.to_raw_data(), getattr(fetched, "language_code", "en")
    except Exception:
        pass

    # Fallback: list all available transcripts and pick the first one
    t_list = api.list(video_id)
    available = list(t_list)
    if not available:
        raise ValueError("No transcripts available for this video.")
    chosen = available[0]
    fetched = chosen.fetch()
    return fetched.to_raw_data(), getattr(fetched, "language_code", "unknown")


def load_youtube_video(url: str, fallback_title: str = "") -> LoadedContent:
    vid = extract_youtube_video_id(url)
    if not vid:
        raise ValueError(f"Invalid YouTube video URL: {url}")
    clean_url = f"https://www.youtube.com/watch?v={vid}"
    meta = _fetch_youtube_metadata(vid, clean_url)
    title = meta.get("title") or fallback_title or f"YouTube Video ({vid})"
    if fallback_title and title.startswith("YouTube Video ("):
        title = fallback_title

    sections: list[Section] = []
    transcript_source = "captions"
    lang = ""
    try:
        snippets, lang = _fetch_transcript_snippets(vid)
        sections = build_transcript_sections(snippets, vid)
    except Exception as e:
        logger.info("Captions unavailable for %s (%s); trying Gemini fallback.", vid, e)
        if get_gemini_api_key():
            ai_text = extract_youtube_with_gemini(clean_url)
            if ai_text:
                transcript_source = "gemini_video"
                # Parse [MM:SS] sections if present
                sections = _parse_timestamped_text(ai_text, vid)
        else:
            raise ValueError(
                f"No captions/transcript available for this video ({e}). "
                "Add a Gemini API key in Settings to transcribe videos directly with AI."
            )

    if not sections:
        raise ValueError("Could not extract any transcript or content from this YouTube video.")

    header_lines = [f"Video Title: {title}"]
    if meta.get("channel"):
        header_lines.append(f"Channel: {meta['channel']}")
    if meta.get("duration_label"):
        header_lines.append(f"Duration: {meta['duration_label']}")
    header_lines.append(f"URL: {clean_url}")
    if meta.get("description"):
        header_lines.append(f"\nDescription:\n{meta['description']}")

    # Include metadata + description as an opening searchable section
    sections.insert(
        0,
        Section(
            text="\n".join(header_lines),
            metadata={"label": "Video Info & Description", "timestamp_url": clean_url},
        ),
    )

    full_text = "\n\n".join(
        f"[{s.metadata['timestamp_label']}] {s.text}" if s.metadata.get("timestamp_label") else s.text
        for s in sections
    )
    meta["transcript_source"] = transcript_source
    meta["language"] = lang
    return LoadedContent(
        title=title,
        source_type="youtube",
        origin=clean_url,
        sections=sections,
        full_text=full_text,
        metadata=meta,
    )


def _parse_timestamped_text(text: str, video_id: str) -> list[Section]:
    pattern = re.compile(r"\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]")
    matches = list(pattern.finditer(text))
    if not matches:
        return [Section(text=text, metadata={"label": "AI Transcript", "timestamp_url": f"https://www.youtube.com/watch?v={video_id}"})]

    sections: list[Section] = []
    for i, m in enumerate(matches):
        start_pos = m.start()
        end_pos = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        block = text[start_pos:end_pos].strip()
        if m.group(3) is not None:
            secs = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3))
        else:
            secs = int(m.group(1)) * 60 + int(m.group(2))
        sections.append(
            Section(
                text=block,
                metadata={
                    "start_time": secs,
                    "timestamp_label": format_timestamp(secs),
                    "timestamp_url": f"https://www.youtube.com/watch?v={video_id}&t={secs}s",
                    "label": format_timestamp(secs),
                },
            )
        )
    return sections


# ---------------- Web URL Loader ----------------

def _extract_html_sections(html: str, url: str) -> tuple[str, list[Section], dict[str, Any]]:
    soup = BeautifulSoup(html, "html.parser")
    title = ""
    if soup.title and soup.title.string:
        title = soup.title.string.strip()
    og_title = soup.find("meta", property="og:title")
    if og_title and og_title.get("content") and not title:
        title = og_title["content"].strip()

    meta_desc = ""
    desc_tag = soup.find("meta", attrs={"name": "description"}) or soup.find("meta", property="og:description")
    if desc_tag and desc_tag.get("content"):
        meta_desc = desc_tag["content"].strip()

    # Remove noise
    for tag in soup(["script", "style", "noscript", "svg", "iframe", "header", "footer", "nav", "aside", "form"]):
        tag.decompose()

    # Pick main article container if available
    root = soup.find("main") or soup.find("article") or soup.find(attrs={"role": "main"}) or soup.body or soup

    sections: list[Section] = []
    current_heading = title or urlparse(url).netloc
    buf: list[str] = []

    def flush() -> None:
        text = "\n".join(x for x in buf if x).strip()
        if len(text) >= 30:
            sections.append(Section(text=text, metadata={"section": current_heading, "label": current_heading}))
        buf.clear()

    for el in root.find_all(["h1", "h2", "h3", "h4", "p", "li", "pre", "blockquote", "table"]):
        # Skip nested items inside already-handled table/pre
        if el.name != "table" and el.find_parent(["table", "pre"]):
            continue
        if el.name in ("h1", "h2", "h3", "h4"):
            flush()
            h_text = el.get_text(" ", strip=True)
            if h_text:
                current_heading = h_text
                buf.append(f"## {h_text}")
        elif el.name == "table":
            rows = []
            for tr in el.find_all("tr"):
                cells = [c.get_text(" ", strip=True) for c in tr.find_all(["th", "td"])]
                if any(cells):
                    rows.append(" | ".join(cells))
            if rows:
                buf.append("\n".join(rows))
        elif el.name == "pre":
            code = el.get_text("\n").strip()
            if code:
                buf.append(f"```\n{code}\n```")
        elif el.name == "li":
            txt = el.get_text(" ", strip=True)
            if txt:
                buf.append(f"- {txt}")
        else:
            txt = el.get_text(" ", strip=True)
            if txt:
                buf.append(txt)
    flush()

    if not sections:
        plain = re.sub(r"\n{3,}", "\n\n", root.get_text("\n", strip=True))
        if plain.strip():
            sections = [Section(text=plain.strip(), metadata={"section": current_heading, "label": current_heading})]

    meta: dict[str, Any] = {"domain": urlparse(url).netloc}
    if meta_desc:
        meta["description"] = meta_desc
    return (title or url), sections, meta


def load_url(url: str) -> LoadedContent:
    url = url.strip()
    if not url.startswith(("http://", "https://")):
        url = "https://" + url

    with httpx.Client(follow_redirects=True, timeout=25, headers={"User-Agent": USER_AGENT}) as client:
        resp = client.get(url)
        resp.raise_for_status()

    content_type = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
    final_url = str(resp.url)
    path_name = Path(urlparse(final_url).path).name or "linked_file"

    # Direct PDF URL
    if content_type == "application/pdf" or final_url.lower().endswith(".pdf"):
        return load_pdf_bytes(resp.content, path_name, origin=final_url)

    # Direct Image URL
    if content_type.startswith("image/"):
        return load_image_bytes(resp.content, path_name, mime_type=content_type, origin=final_url)

    # Direct text / markdown / json / csv
    if content_type in ("text/plain", "text/markdown", "text/csv", "application/json", "application/xml", "text/xml"):
        return load_text_bytes(resp.content, path_name, origin=final_url)

    # HTML Webpage
    title, sections, meta = _extract_html_sections(resp.text, final_url)
    if not sections:
        raise ValueError("Could not extract readable text from this URL (it may require JavaScript or login).")
    full_text = "\n\n".join(s.text for s in sections)
    return LoadedContent(
        title=title,
        source_type="webpage",
        origin=final_url,
        sections=sections,
        full_text=full_text,
        metadata=meta,
    )


# ---------------- Document & File Loaders ----------------

def load_pdf_bytes(data: bytes, filename: str, origin: str = "") -> LoadedContent:
    reader = PdfReader(io.BytesIO(data))
    sections: list[Section] = []
    total_chars = 0
    for page_num, page in enumerate(reader.pages, start=1):
        try:
            txt = (page.extract_text() or "").strip()
        except Exception:
            txt = ""
        if txt:
            total_chars += len(txt)
            sections.append(Section(text=txt, metadata={"page": page_num, "label": f"Page {page_num}"}))

    ocr_used = False
    # If PDF looks scanned / image-heavy (very little text), fall back to Gemini multimodal PDF extraction
    if (total_chars < max(120, len(reader.pages) * 40)) and get_gemini_api_key() and len(data) <= 20 * 1024 * 1024:
        try:
            ai_text = extract_pdf_with_gemini(data, filename)
            if ai_text and len(ai_text) > total_chars:
                ocr_used = True
                sections = _split_by_page_markers(ai_text)
        except Exception as e:
            logger.warning("Gemini PDF OCR fallback failed for %s: %s", filename, e)

    if not sections:
        raise ValueError(
            "No extractable text found in this PDF. It may be scanned — add a Gemini API key in Settings to OCR scanned PDFs."
        )

    full_text = "\n\n".join(f"[Page {s.metadata.get('page', '?')}]\n{s.text}" for s in sections)
    return LoadedContent(
        title=filename,
        source_type="pdf",
        origin=origin or filename,
        sections=sections,
        full_text=full_text,
        metadata={"pages": len(reader.pages), "ocr_used": ocr_used},
    )


def _split_by_page_markers(text: str) -> list[Section]:
    pattern = re.compile(r"\[Page\s+(\d+)\]", re.IGNORECASE)
    matches = list(pattern.finditer(text))
    if not matches:
        return [Section(text=text, metadata={"page": 1, "label": "Page 1 (AI OCR)"})]
    sections: list[Section] = []
    for i, m in enumerate(matches):
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        body = text[start:end].strip()
        if body:
            pnum = int(m.group(1))
            sections.append(Section(text=body, metadata={"page": pnum, "label": f"Page {pnum} (AI OCR)"}))
    return sections


def load_docx_bytes(data: bytes, filename: str, origin: str = "") -> LoadedContent:
    from docx import Document

    doc = Document(io.BytesIO(data))
    sections: list[Section] = []
    current_heading = "Document"
    buf: list[str] = []

    def flush() -> None:
        text = "\n".join(buf).strip()
        if text:
            sections.append(Section(text=text, metadata={"section": current_heading, "label": current_heading}))
        buf.clear()

    # Preserve approximate reading order of paragraphs and tables
    for child in doc.element.body.iterchildren():
        tag = child.tag.split("}")[-1]
        if tag == "p":
            from docx.text.paragraph import Paragraph

            p = Paragraph(child, doc)
            txt = p.text.strip()
            if not txt:
                continue
            style_name = (p.style.name if p.style else "") or ""
            if "Heading" in style_name or style_name == "Title":
                flush()
                current_heading = txt
                buf.append(f"## {txt}")
            else:
                buf.append(txt)
        elif tag == "tbl":
            from docx.table import Table

            tbl = Table(child, doc)
            rows = []
            for row in tbl.rows:
                vals = [c.text.replace("\n", " ").strip() for c in row.cells]
                if any(vals):
                    rows.append(" | ".join(vals))
            if rows:
                buf.append("\n".join(rows))
    flush()

    if not sections:
        raise ValueError("No readable text found in this DOCX file.")
    full_text = "\n\n".join(s.text for s in sections)
    return LoadedContent(
        title=filename,
        source_type="docx",
        origin=origin or filename,
        sections=sections,
        full_text=full_text,
        metadata={"sections": len(sections)},
    )


def load_pptx_bytes(data: bytes, filename: str, origin: str = "") -> LoadedContent:
    from pptx import Presentation

    prs = Presentation(io.BytesIO(data))
    sections: list[Section] = []
    for i, slide in enumerate(prs.slides, start=1):
        parts: list[str] = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                t = shape.text_frame.text.strip()
                if t:
                    parts.append(t)
            if shape.has_table:
                for row in shape.table.rows:
                    vals = [c.text.replace("\n", " ").strip() for c in row.cells]
                    if any(vals):
                        parts.append(" | ".join(vals))
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                parts.append(f"Speaker Notes: {notes}")
        if parts:
            sections.append(Section(text="\n".join(parts), metadata={"slide": i, "label": f"Slide {i}"}))

    if not sections:
        raise ValueError("No readable text found in this PowerPoint file.")
    full_text = "\n\n".join(f"[Slide {s.metadata['slide']}]\n{s.text}" for s in sections)
    return LoadedContent(
        title=filename,
        source_type="pptx",
        origin=origin or filename,
        sections=sections,
        full_text=full_text,
        metadata={"slides": len(prs.slides)},
    )


def load_spreadsheet_bytes(data: bytes, filename: str, origin: str = "") -> LoadedContent:
    ext = Path(filename).suffix.lower()
    sections: list[Section] = []

    if ext in (".csv", ".tsv"):
        text = _decode_bytes(data)
        delimiter = "\t" if ext == ".tsv" else ","
        reader = csv.reader(io.StringIO(text), delimiter=delimiter)
        rows = [r for r in reader if any(cell.strip() for cell in r)]
        if not rows:
            raise ValueError("Spreadsheet appears to be empty.")
        header = rows[0]
        body_rows = rows[1:]
        block_size = 30
        if not body_rows:
            sections.append(Section(text=" | ".join(header), metadata={"sheet": "Sheet1", "label": "Header"}))
        for start in range(0, len(body_rows), block_size):
            batch = body_rows[start : start + block_size]
            lines = [" | ".join(header), " | ".join("---" for _ in header)]
            lines.extend(" | ".join(r) for r in batch)
            sections.append(
                Section(
                    text="\n".join(lines),
                    metadata={
                        "sheet": filename,
                        "rows": f"{start + 1}-{start + len(batch)}",
                        "label": f"Rows {start + 1}–{start + len(batch)}",
                    },
                )
            )
    else:
        from openpyxl import load_workbook

        wb = load_workbook(io.BytesIO(data), data_only=True, read_only=True)
        for name in wb.sheetnames:
            ws = wb[name]
            rows = []
            for r in ws.iter_rows(values_only=True):
                vals = ["" if v is None else str(v).strip() for v in r]
                if any(vals):
                    rows.append(vals)
            if not rows:
                continue
            header = rows[0]
            body = rows[1:]
            block_size = 25
            if not body:
                sections.append(Section(text=f"Sheet: {name}\n" + " | ".join(header), metadata={"sheet": name, "label": f"Sheet: {name}"}))
            for start in range(0, len(body), block_size):
                batch = body[start : start + block_size]
                lines = [f"Sheet: {name}", " | ".join(header), " | ".join("---" for _ in header)]
                lines.extend(" | ".join(r) for r in batch)
                sections.append(
                    Section(
                        text="\n".join(lines),
                        metadata={
                            "sheet": name,
                            "rows": f"{start + 1}-{start + len(batch)}",
                            "label": f"{name} (rows {start + 1}–{start + len(batch)})",
                        },
                    )
                )
        wb.close()

    if not sections:
        raise ValueError("No data found in spreadsheet.")
    full_text = "\n\n".join(s.text for s in sections)
    return LoadedContent(
        title=filename,
        source_type="spreadsheet",
        origin=origin or filename,
        sections=sections,
        full_text=full_text,
        metadata={"sheets_chunks": len(sections)},
    )


def load_image_bytes(
    data: bytes,
    filename: str,
    mime_type: str | None = None,
    origin: str = "",
) -> LoadedContent:
    guessed, _ = mimetypes.guess_type(filename)
    mime = mime_type or guessed or "image/png"
    if not get_gemini_api_key():
        raise ValueError(
            "An image requires a Gemini API key for OCR & visual understanding. "
            "Open Settings and add your Gemini API key, then re-upload."
        )

    width = height = None
    try:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as im:
            width, height = im.size
    except Exception:
        pass

    extracted = extract_image_with_gemini(data, mime, filename)
    if not extracted:
        raise ValueError("Gemini returned empty output for this image.")

    sections = [Section(text=extracted, metadata={"label": "Image Analysis & OCR", "mime_type": mime})]
    meta: dict[str, Any] = {"mime_type": mime}
    if width and height:
        meta["dimensions"] = f"{width}×{height}"
    return LoadedContent(
        title=filename,
        source_type="image",
        origin=origin or filename,
        sections=sections,
        full_text=extracted,
        metadata=meta,
    )


def _decode_bytes(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            return data.decode(enc)
        except Exception:
            continue
    return data.decode("utf-8", errors="replace")


def load_text_bytes(data: bytes, filename: str, origin: str = "") -> LoadedContent:
    ext = Path(filename).suffix.lower()
    raw = _decode_bytes(data)

    if ext in (".html", ".htm"):
        title, sections, meta = _extract_html_sections(raw, origin or filename)
        full_text = "\n\n".join(s.text for s in sections)
        return LoadedContent(
            title=title or filename,
            source_type="webpage",
            origin=origin or filename,
            sections=sections,
            full_text=full_text,
            metadata=meta,
        )

    if ext == ".json":
        try:
            parsed = json.loads(raw)
            raw = json.dumps(parsed, indent=2, ensure_ascii=False)
        except Exception:
            pass

    if not raw.strip():
        raise ValueError("File is empty.")

    sections = _split_markdown_headings(raw) if ext in (".md", ".markdown") else [Section(text=raw, metadata={"label": filename})]
    return LoadedContent(
        title=filename,
        source_type="text",
        origin=origin or filename,
        sections=sections,
        full_text=raw,
        metadata={"extension": ext},
    )


def _split_markdown_headings(md: str) -> list[Section]:
    lines = md.splitlines()
    sections: list[Section] = []
    heading = "Document"
    buf: list[str] = []
    for line in lines:
        if re.match(r"^#{1,3}\s+", line):
            if buf:
                body = "\n".join(buf).strip()
                if body:
                    sections.append(Section(text=body, metadata={"section": heading, "label": heading}))
                buf = []
            heading = re.sub(r"^#{1,3}\s+", "", line).strip()
            buf.append(line)
        else:
            buf.append(line)
    if buf:
        body = "\n".join(buf).strip()
        if body:
            sections.append(Section(text=body, metadata={"section": heading, "label": heading}))
    return sections or [Section(text=md, metadata={"label": "Document"})]


def load_uploaded_file(data: bytes, filename: str) -> LoadedContent:
    ext = Path(filename).suffix.lower()
    if ext == ".pdf":
        return load_pdf_bytes(data, filename)
    if ext == ".docx":
        return load_docx_bytes(data, filename)
    if ext == ".pptx":
        return load_pptx_bytes(data, filename)
    if ext in (".xlsx", ".xlsm", ".csv", ".tsv"):
        return load_spreadsheet_bytes(data, filename)
    if ext in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"):
        return load_image_bytes(data, filename)
    return load_text_bytes(data, filename)


def load_plain_text(title: str, content: str) -> LoadedContent:
    content = content.strip()
    if not content:
        raise ValueError("Text content cannot be empty.")
    clean_title = title.strip() or (content.splitlines()[0][:60] + ("…" if len(content.splitlines()[0]) > 60 else ""))
    sections = _split_markdown_headings(content) if "#" in content else [Section(text=content, metadata={"label": clean_title})]
    return LoadedContent(
        title=clean_title,
        source_type="text",
        origin="Pasted Text",
        sections=sections,
        full_text=content,
        metadata={"chars": len(content)},
    )
