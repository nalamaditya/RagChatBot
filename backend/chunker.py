from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any


@dataclass
class Section:
    """A logical piece of extracted content (e.g., PDF page, slide, timestamped transcript window, sheet)."""

    text: str
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass
class Chunk:
    index: int
    content: str
    token_estimate: int
    metadata: dict[str, Any] = field(default_factory=dict)


def estimate_tokens(text: str) -> int:
    return max(1, math.ceil(len(text) / 4))


def _split_recursive(text: str, max_chars: int, separators: list[str]) -> list[str]:
    text = text.strip()
    if not text:
        return []
    if len(text) <= max_chars:
        return [text]

    if not separators:
        return [text[i : i + max_chars] for i in range(0, len(text), max_chars)]

    sep = separators[0]
    remaining_seps = separators[1:]

    if sep == "":
        return [text[i : i + max_chars] for i in range(0, len(text), max_chars)]

    parts = text.split(sep)
    if len(parts) == 1:
        return _split_recursive(text, max_chars, remaining_seps)

    chunks: list[str] = []
    current = ""
    for part in parts:
        candidate = part if not current else current + sep + part
        if len(candidate) <= max_chars:
            current = candidate
        else:
            if current:
                chunks.append(current.strip())
            if len(part) > max_chars:
                chunks.extend(_split_recursive(part, max_chars, remaining_seps))
                current = ""
            else:
                current = part
    if current.strip():
        chunks.append(current.strip())
    return chunks


def _apply_overlap(pieces: list[str], overlap: int, max_chars: int) -> list[str]:
    if overlap <= 0 or len(pieces) <= 1:
        return pieces
    result: list[str] = [pieces[0]]
    for piece in pieces[1:]:
        prev = result[-1]
        tail = prev[-overlap:] if len(prev) > overlap else prev
        # Try to start overlap at a word/sentence boundary
        boundary = re.search(r"[\n.!? ]\s+", tail)
        if boundary and boundary.end() < len(tail) - 20:
            tail = tail[boundary.end() :]
        combined = f"{tail.strip()} {piece.strip()}".strip()
        if len(combined) <= max_chars + overlap:
            result.append(combined)
        else:
            result.append(piece.strip())
    return result


def chunk_sections(
    sections: list[Section],
    chunk_size: int = 1000,
    chunk_overlap: int = 180,
) -> list[Chunk]:
    """Chunk a list of logical Sections while preserving each section's metadata."""
    separators = ["\n\n", "\n", ". ", "? ", "! ", "; ", ", ", " ", ""]
    all_chunks: list[Chunk] = []
    idx = 0

    for sec in sections:
        cleaned = re.sub(r"[ \t]+\n", "\n", sec.text or "")
        cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
        if not cleaned:
            continue

        pieces = _split_recursive(cleaned, chunk_size, separators)
        pieces = _apply_overlap(pieces, chunk_overlap, chunk_size)

        for piece in pieces:
            piece = piece.strip()
            if not piece:
                continue
            meta = dict(sec.metadata)
            all_chunks.append(
                Chunk(
                    index=idx,
                    content=piece,
                    token_estimate=estimate_tokens(piece),
                    metadata=meta,
                )
            )
            idx += 1

    return all_chunks


def format_timestamp(seconds: float) -> str:
    total = max(0, int(seconds))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h > 0:
        return f"{h:d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def build_transcript_sections(
    snippets: list[dict[str, Any]],
    video_id: str,
    window_chars: int = 1200,
) -> list[Section]:
    """Group YouTube transcript snippets into readable, timestamped Sections."""
    sections: list[Section] = []
    buf_texts: list[str] = []
    buf_len = 0
    start_time: float | None = None
    end_time: float = 0.0

    for item in snippets:
        text = re.sub(r"\s+", " ", str(item.get("text", ""))).strip()
        if not text:
            continue
        t = float(item.get("start", 0.0))
        d = float(item.get("duration", 0.0))
        if start_time is None:
            start_time = t
        buf_texts.append(text)
        buf_len += len(text) + 1
        end_time = max(end_time, t + d)

        if buf_len >= window_chars:
            st = int(start_time)
            sections.append(
                Section(
                    text=" ".join(buf_texts),
                    metadata={
                        "start_time": st,
                        "end_time": int(end_time),
                        "timestamp_label": format_timestamp(st),
                        "timestamp_url": f"https://www.youtube.com/watch?v={video_id}&t={st}s",
                        "label": f"{format_timestamp(st)} – {format_timestamp(end_time)}",
                    },
                )
            )
            # Keep last 2 snippets for continuity across timestamp boundaries
            overlap_items = buf_texts[-2:] if len(buf_texts) > 2 else []
            buf_texts = list(overlap_items)
            buf_len = sum(len(x) + 1 for x in buf_texts)
            start_time = t if overlap_items else None

    if buf_texts:
        st = int(start_time or 0)
        sections.append(
            Section(
                text=" ".join(buf_texts),
                metadata={
                    "start_time": st,
                    "end_time": int(end_time or st),
                    "timestamp_label": format_timestamp(st),
                    "timestamp_url": f"https://www.youtube.com/watch?v={video_id}&t={st}s",
                    "label": f"{format_timestamp(st)} – {format_timestamp(end_time or st)}",
                },
            )
        )
    return sections
