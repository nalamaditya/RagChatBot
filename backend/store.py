from __future__ import annotations

import json
import re
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from typing import Any

import numpy as np

from .config import DB_PATH

_lock = threading.RLock()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db() -> None:
    with _lock:
        conn = _connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS notebooks (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sources (
                    id TEXT PRIMARY KEY,
                    notebook_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    source_type TEXT NOT NULL,
                    origin TEXT DEFAULT '',
                    group_id TEXT DEFAULT '',
                    group_title TEXT DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'processing',
                    progress_msg TEXT DEFAULT '',
                    error_msg TEXT DEFAULT '',
                    selected INTEGER NOT NULL DEFAULT 1,
                    chunk_count INTEGER NOT NULL DEFAULT 0,
                    char_count INTEGER NOT NULL DEFAULT 0,
                    has_embeddings INTEGER NOT NULL DEFAULT 0,
                    full_text TEXT DEFAULT '',
                    preview TEXT DEFAULT '',
                    file_path TEXT DEFAULT '',
                    metadata_json TEXT DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (notebook_id) REFERENCES notebooks(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS chunks (
                    id TEXT PRIMARY KEY,
                    source_id TEXT NOT NULL,
                    notebook_id TEXT NOT NULL,
                    chunk_index INTEGER NOT NULL,
                    content TEXT NOT NULL,
                    token_estimate INTEGER NOT NULL DEFAULT 0,
                    metadata_json TEXT DEFAULT '{}',
                    embedding BLOB,
                    embedding_dim INTEGER DEFAULT 0,
                    embedding_model TEXT DEFAULT '',
                    FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE CASCADE,
                    FOREIGN KEY (notebook_id) REFERENCES notebooks(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_chunks_notebook ON chunks(notebook_id);
                CREATE INDEX IF NOT EXISTS idx_chunks_source ON chunks(source_id);
                CREATE INDEX IF NOT EXISTS idx_sources_notebook ON sources(notebook_id);

                CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
                    chunk_id UNINDEXED,
                    source_id UNINDEXED,
                    notebook_id UNINDEXED,
                    title,
                    content,
                    tokenize = 'porter unicode61'
                );

                CREATE TABLE IF NOT EXISTS chats (
                    id TEXT PRIMARY KEY,
                    notebook_id TEXT NOT NULL,
                    title TEXT NOT NULL DEFAULT 'New Chat',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (notebook_id) REFERENCES notebooks(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_chats_notebook ON chats(notebook_id);

                CREATE TABLE IF NOT EXISTS messages (
                    id TEXT PRIMARY KEY,
                    notebook_id TEXT NOT NULL,
                    chat_id TEXT DEFAULT '',
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    mode TEXT DEFAULT 'grounded',
                    citations_json TEXT DEFAULT '[]',
                    attachments_json TEXT DEFAULT '[]',
                    evaluation_json TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (notebook_id) REFERENCES notebooks(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_messages_notebook ON messages(notebook_id);
                """
            )
            # Safe migration: add chat_id column to pre-existing messages table if missing
            cols = [r["name"] for r in conn.execute("PRAGMA table_info(messages)").fetchall()]
            if "chat_id" not in cols:
                conn.execute("ALTER TABLE messages ADD COLUMN chat_id TEXT DEFAULT ''")
            if "evaluation_json" not in cols:
                conn.execute("ALTER TABLE messages ADD COLUMN evaluation_json TEXT DEFAULT ''")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id)")

            # Ensure a default notebook exists
            row = conn.execute("SELECT id FROM notebooks LIMIT 1").fetchone()
            if not row:
                now = _now_iso()
                conn.execute(
                    "INSERT INTO notebooks (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (
                        "default",
                        "General Knowledge Base",
                        "Drop YouTube videos, playlists, URLs, PDFs, docs, images, or text here.",
                        now,
                        now,
                    ),
                )

            # Ensure every notebook has at least one chat, and migrate orphan messages into it
            nb_rows = conn.execute("SELECT id FROM notebooks").fetchall()
            for nbr in nb_rows:
                nid = nbr["id"]
                chat_row = conn.execute(
                    "SELECT id FROM chats WHERE notebook_id = ? ORDER BY updated_at DESC LIMIT 1",
                    (nid,),
                ).fetchone()
                if not chat_row:
                    cid = f"chat_{uuid.uuid4().hex[:10]}"
                    now = _now_iso()
                    first_user = conn.execute(
                        "SELECT content FROM messages WHERE notebook_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1",
                        (nid,),
                    ).fetchone()
                    title = "New Chat"
                    if first_user and first_user["content"]:
                        txt = first_user["content"].strip().splitlines()[0]
                        title = txt[:44] + ("…" if len(txt) > 44 else "")
                    conn.execute(
                        "INSERT INTO chats (id, notebook_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                        (cid, nid, title, now, now),
                    )
                else:
                    cid = chat_row["id"]
                conn.execute(
                    "UPDATE messages SET chat_id = ? WHERE notebook_id = ? AND (chat_id IS NULL OR chat_id = '')",
                    (cid, nid),
                )
            conn.commit()
        finally:
            conn.close()


# ---------------- Notebooks ----------------

def list_notebooks() -> list[dict[str, Any]]:
    with _lock:
        conn = _connect()
        try:
            rows = conn.execute(
                """
                SELECT n.*,
                    (SELECT COUNT(*) FROM sources s WHERE s.notebook_id = n.id) AS source_count,
                    (SELECT COUNT(*) FROM messages m WHERE m.notebook_id = n.id) AS message_count,
                    (SELECT COALESCE(SUM(chunk_count), 0) FROM sources s WHERE s.notebook_id = n.id) AS total_chunks
                FROM notebooks n
                ORDER BY n.updated_at DESC
                """
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


def create_notebook(name: str, description: str = "") -> dict[str, Any]:
    nid = uuid.uuid4().hex[:12]
    now = _now_iso()
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "INSERT INTO notebooks (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (nid, name.strip() or "Untitled Notebook", description.strip(), now, now),
            )
            conn.commit()
            return {
                "id": nid,
                "name": name.strip() or "Untitled Notebook",
                "description": description.strip(),
                "created_at": now,
                "updated_at": now,
                "source_count": 0,
                "message_count": 0,
                "total_chunks": 0,
            }
        finally:
            conn.close()


def update_notebook(notebook_id: str, name: str | None = None, description: str | None = None) -> dict[str, Any] | None:
    with _lock:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM notebooks WHERE id = ?", (notebook_id,)).fetchone()
            if not row:
                return None
            new_name = name.strip() if name is not None and name.strip() else row["name"]
            new_desc = description.strip() if description is not None else row["description"]
            now = _now_iso()
            conn.execute(
                "UPDATE notebooks SET name = ?, description = ?, updated_at = ? WHERE id = ?",
                (new_name, new_desc, now, notebook_id),
            )
            conn.commit()
            return dict(conn.execute("SELECT * FROM notebooks WHERE id = ?", (notebook_id,)).fetchone())
        finally:
            conn.close()


def delete_notebook(notebook_id: str) -> bool:
    with _lock:
        conn = _connect()
        try:
            conn.execute("DELETE FROM chunks_fts WHERE notebook_id = ?", (notebook_id,))
            cur = conn.execute("DELETE FROM notebooks WHERE id = ?", (notebook_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def get_notebook(notebook_id: str) -> dict[str, Any] | None:
    with _lock:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM notebooks WHERE id = ?", (notebook_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


def touch_notebook(notebook_id: str) -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute("UPDATE notebooks SET updated_at = ? WHERE id = ?", (_now_iso(), notebook_id))
            conn.commit()
        finally:
            conn.close()


# ---------------- Sources ----------------

def _source_row_to_dict(row: sqlite3.Row, include_full_text: bool = False) -> dict[str, Any]:
    d = dict(row)
    d["selected"] = bool(d.get("selected", 1))
    d["has_embeddings"] = bool(d.get("has_embeddings", 0))
    try:
        d["metadata"] = json.loads(d.pop("metadata_json", "{}") or "{}")
    except Exception:
        d["metadata"] = {}
    if not include_full_text:
        d.pop("full_text", None)
    return d


def create_source(
    notebook_id: str,
    title: str,
    source_type: str,
    origin: str = "",
    group_id: str = "",
    group_title: str = "",
    status: str = "processing",
    progress_msg: str = "Preparing...",
    file_path: str = "",
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    sid = uuid.uuid4().hex[:12]
    now = _now_iso()
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO sources
                (id, notebook_id, title, source_type, origin, group_id, group_title, status, progress_msg, file_path, metadata_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    sid,
                    notebook_id,
                    title,
                    source_type,
                    origin,
                    group_id,
                    group_title,
                    status,
                    progress_msg,
                    file_path,
                    json.dumps(metadata or {}),
                    now,
                ),
            )
            conn.execute("UPDATE notebooks SET updated_at = ? WHERE id = ?", (now, notebook_id))
            conn.commit()
            row = conn.execute("SELECT * FROM sources WHERE id = ?", (sid,)).fetchone()
            return _source_row_to_dict(row)
        finally:
            conn.close()


def update_source(source_id: str, **fields: Any) -> dict[str, Any] | None:
    if "metadata" in fields:
        fields["metadata_json"] = json.dumps(fields.pop("metadata") or {})
    if "selected" in fields:
        fields["selected"] = 1 if fields["selected"] else 0
    if "has_embeddings" in fields:
        fields["has_embeddings"] = 1 if fields["has_embeddings"] else 0
    if not fields:
        return get_source(source_id)
    new_title = fields.get("title")
    cols = ", ".join(f"{k} = ?" for k in fields.keys())
    vals = list(fields.values()) + [source_id]
    with _lock:
        conn = _connect()
        try:
            conn.execute(f"UPDATE sources SET {cols} WHERE id = ?", vals)
            if isinstance(new_title, str) and new_title.strip():
                conn.execute("UPDATE chunks_fts SET title = ? WHERE source_id = ?", (new_title.strip(), source_id))
            conn.commit()
            row = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()
            return _source_row_to_dict(row) if row else None
        finally:
            conn.close()


def list_sources(notebook_id: str) -> list[dict[str, Any]]:
    with _lock:
        conn = _connect()
        try:
            rows = conn.execute(
                "SELECT * FROM sources WHERE notebook_id = ? ORDER BY created_at DESC",
                (notebook_id,),
            ).fetchall()
            return [_source_row_to_dict(r) for r in rows]
        finally:
            conn.close()


def get_source(source_id: str, include_full_text: bool = False) -> dict[str, Any] | None:
    with _lock:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()
            return _source_row_to_dict(row, include_full_text=include_full_text) if row else None
        finally:
            conn.close()


def delete_source(source_id: str) -> dict[str, Any] | None:
    with _lock:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM sources WHERE id = ?", (source_id,)).fetchone()
            if not row:
                return None
            source_dict = _source_row_to_dict(row)
            conn.execute("DELETE FROM chunks_fts WHERE source_id = ?", (source_id,))
            conn.execute("DELETE FROM chunks WHERE source_id = ?", (source_id,))
            conn.execute("DELETE FROM sources WHERE id = ?", (source_id,))
            conn.commit()
            return source_dict
        finally:
            conn.close()


def toggle_all_sources(notebook_id: str, selected: bool) -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "UPDATE sources SET selected = ? WHERE notebook_id = ?",
                (1 if selected else 0, notebook_id),
            )
            conn.commit()
        finally:
            conn.close()


# ---------------- Chunks & Embeddings ----------------

def replace_source_chunks(
    source_id: str,
    notebook_id: str,
    source_title: str,
    chunks: list[dict[str, Any]],
    embedding_model: str = "",
) -> int:
    """Replace all chunks for a source (including FTS5 index)."""
    with _lock:
        conn = _connect()
        try:
            conn.execute("DELETE FROM chunks_fts WHERE source_id = ?", (source_id,))
            conn.execute("DELETE FROM chunks WHERE source_id = ?", (source_id,))
            has_any_emb = False
            for ch in chunks:
                cid = uuid.uuid4().hex[:16]
                emb = ch.get("embedding")
                emb_blob = None
                emb_dim = 0
                if emb is not None and len(emb) > 0:
                    arr = np.asarray(emb, dtype=np.float32)
                    norm = np.linalg.norm(arr)
                    if norm > 0:
                        arr = arr / norm
                    emb_blob = arr.tobytes()
                    emb_dim = int(arr.shape[0])
                    has_any_emb = True
                conn.execute(
                    """
                    INSERT INTO chunks
                    (id, source_id, notebook_id, chunk_index, content, token_estimate, metadata_json, embedding, embedding_dim, embedding_model)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        cid,
                        source_id,
                        notebook_id,
                        ch["index"],
                        ch["content"],
                        ch.get("token_estimate", 0),
                        json.dumps(ch.get("metadata") or {}),
                        emb_blob,
                        emb_dim,
                        embedding_model if emb_blob is not None else "",
                    ),
                )
                conn.execute(
                    "INSERT INTO chunks_fts (chunk_id, source_id, notebook_id, title, content) VALUES (?, ?, ?, ?, ?)",
                    (cid, source_id, notebook_id, source_title, ch["content"]),
                )
            conn.execute(
                "UPDATE sources SET chunk_count = ?, has_embeddings = ? WHERE id = ?",
                (len(chunks), 1 if has_any_emb else 0, source_id),
            )
            conn.commit()
            return len(chunks)
        finally:
            conn.close()


def get_chunks_missing_embeddings(notebook_id: str | None = None, limit: int = 500) -> list[dict[str, Any]]:
    with _lock:
        conn = _connect()
        try:
            if notebook_id:
                rows = conn.execute(
                    "SELECT id, source_id, notebook_id, content FROM chunks WHERE notebook_id = ? AND embedding IS NULL LIMIT ?",
                    (notebook_id, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT id, source_id, notebook_id, content FROM chunks WHERE embedding IS NULL LIMIT ?",
                    (limit,),
                ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


def update_chunk_embeddings(updates: list[tuple[str, list[float]]], embedding_model: str) -> None:
    if not updates:
        return
    affected_sources: set[str] = set()
    with _lock:
        conn = _connect()
        try:
            for cid, vec in updates:
                arr = np.asarray(vec, dtype=np.float32)
                norm = np.linalg.norm(arr)
                if norm > 0:
                    arr = arr / norm
                conn.execute(
                    "UPDATE chunks SET embedding = ?, embedding_dim = ?, embedding_model = ? WHERE id = ?",
                    (arr.tobytes(), int(arr.shape[0]), embedding_model, cid),
                )
                row = conn.execute("SELECT source_id FROM chunks WHERE id = ?", (cid,)).fetchone()
                if row:
                    affected_sources.add(row["source_id"])
            for sid in affected_sources:
                missing = conn.execute(
                    "SELECT COUNT(*) FROM chunks WHERE source_id = ? AND embedding IS NULL",
                    (sid,),
                ).fetchone()[0]
                if missing == 0:
                    conn.execute("UPDATE sources SET has_embeddings = 1 WHERE id = ?", (sid,))
            conn.commit()
        finally:
            conn.close()


def get_source_chunks(source_id: str, limit: int = 200) -> list[dict[str, Any]]:
    with _lock:
        conn = _connect()
        try:
            rows = conn.execute(
                """
                SELECT id, source_id, chunk_index, content, token_estimate, metadata_json, embedding_dim
                FROM chunks WHERE source_id = ? ORDER BY chunk_index ASC LIMIT ?
                """,
                (source_id, limit),
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["metadata"] = json.loads(d.pop("metadata_json", "{}") or "{}")
                d["has_embedding"] = bool(d.pop("embedding_dim", 0))
                out.append(d)
            return out
        finally:
            conn.close()


def _build_fts_query(query: str) -> str:
    tokens = re.findall(r"[A-Za-z0-9_]{2,}", query.lower())
    stop = {
        "the", "and", "for", "with", "that", "this", "from", "what", "when", "where",
        "which", "who", "whom", "how", "why", "are", "was", "were", "have", "has",
        "had", "does", "did", "can", "could", "will", "would", "should", "about",
        "into", "your", "their", "there", "here", "tell", "give", "show", "please",
        "explain", "summary", "summarize", "based", "given", "content", "document",
    }
    filtered = [t for t in tokens if t not in stop]
    use_tokens = filtered if filtered else tokens
    if not use_tokens:
        return ""
    # Deduplicate keeping order, cap at 12 terms
    seen: set[str] = set()
    terms: list[str] = []
    for t in use_tokens:
        if t not in seen:
            seen.add(t)
            terms.append(f'"{t}"*')
        if len(terms) >= 12:
            break
    return " OR ".join(terms)


def hybrid_search(
    notebook_id: str,
    query: str,
    query_embedding: list[float] | None = None,
    source_ids: list[str] | None = None,
    top_k: int = 8,
    allow_fallback: bool = True,
) -> list[dict[str, Any]]:
    """Combine dense cosine similarity and SQLite FTS5 BM25 via Reciprocal Rank Fusion."""
    with _lock:
        conn = _connect()
        try:
            # Restrict to selected ready sources unless explicit source_ids given
            if source_ids is not None:
                if not source_ids:
                    return []
                placeholders = ",".join("?" for _ in source_ids)
                valid_sources = conn.execute(
                    f"SELECT id, title, source_type, origin, group_title, file_path FROM sources WHERE notebook_id = ? AND status = 'ready' AND id IN ({placeholders})",
                    [notebook_id, *source_ids],
                ).fetchall()
            else:
                valid_sources = conn.execute(
                    "SELECT id, title, source_type, origin, group_title, file_path FROM sources WHERE notebook_id = ? AND status = 'ready' AND selected = 1",
                    (notebook_id,),
                ).fetchall()

            if not valid_sources:
                return []

            source_map = {r["id"]: dict(r) for r in valid_sources}
            allowed_ids = list(source_map.keys())
            placeholders = ",".join("?" for _ in allowed_ids)

            # 1. Dense Vector Search
            vector_ranks: dict[str, tuple[int, float]] = {}
            if query_embedding is not None and len(query_embedding) > 0:
                q_vec = np.asarray(query_embedding, dtype=np.float32)
                q_norm = np.linalg.norm(q_vec)
                if q_norm > 0:
                    q_vec = q_vec / q_norm
                    q_dim = int(q_vec.shape[0])
                    rows = conn.execute(
                        f"SELECT id, embedding FROM chunks WHERE notebook_id = ? AND source_id IN ({placeholders}) AND embedding IS NOT NULL AND embedding_dim = ?",
                        [notebook_id, *allowed_ids, q_dim],
                    ).fetchall()
                    if rows:
                        ids = [r["id"] for r in rows]
                        mat = np.vstack([np.frombuffer(r["embedding"], dtype=np.float32) for r in rows])
                        sims = mat @ q_vec
                        order = np.argsort(-sims)[: max(top_k * 4, 24)]
                        for rank, idx in enumerate(order, start=1):
                            sim_val = float(sims[int(idx)])
                            if not allow_fallback and sim_val < 0.55:
                                continue
                            vector_ranks[ids[int(idx)]] = (rank, sim_val)

            # 2. Keyword FTS5 Search (BM25)
            fts_ranks: dict[str, tuple[int, float]] = {}
            fts_query = _build_fts_query(query)
            if fts_query:
                try:
                    fts_rows = conn.execute(
                        f"""
                        SELECT chunk_id, bm25(chunks_fts) AS score
                        FROM chunks_fts
                        WHERE notebook_id = ? AND source_id IN ({placeholders}) AND chunks_fts MATCH ?
                        ORDER BY score ASC
                        LIMIT ?
                        """,
                        [notebook_id, *allowed_ids, fts_query, max(top_k * 4, 24)],
                    ).fetchall()
                    for rank, r in enumerate(fts_rows, start=1):
                        fts_ranks[r["chunk_id"]] = (rank, float(-r["score"]))
                except Exception:
                    pass

            # 3. Balanced Reciprocal Rank Fusion
            # If only a subset of sources have embeddings, don't let embedded videos drown out keyword-only videos.
            k_rrf = 60.0
            candidate_ids = set(vector_ranks.keys()) | set(fts_ranks.keys())
            scored: list[tuple[str, float, float | None, float | None]] = []

            if candidate_ids:
                embedded_count = conn.execute(
                    f"SELECT COUNT(DISTINCT source_id) FROM chunks WHERE notebook_id = ? AND source_id IN ({placeholders}) AND embedding IS NOT NULL",
                    [notebook_id, *allowed_ids],
                ).fetchone()[0]
                partial_emb = 0 < embedded_count < len(allowed_ids)
                w_vec = 1.0 if partial_emb else 1.25
                w_fts = 1.15 if partial_emb else 0.9

                for cid in candidate_ids:
                    score = 0.0
                    v_sim = None
                    f_score = None
                    if cid in vector_ranks:
                        v_rank, v_sim = vector_ranks[cid]
                        score += w_vec / (k_rrf + v_rank)
                    if cid in fts_ranks:
                        f_rank, f_score = fts_ranks[cid]
                        score += w_fts / (k_rrf + f_rank)
                    scored.append((cid, score, v_sim, f_score))
                scored.sort(key=lambda x: x[1], reverse=True)

                # Diversity cap: avoid returning 6 chunks from 1 video when many videos are selected
                if len(allowed_ids) >= 4:
                    c_ids_all = [c[0] for c in scored[: max(top_k * 6, 80)]]
                    c_ph = ",".join("?" for _ in c_ids_all)
                    src_lookup = {
                        r["id"]: r["source_id"]
                        for r in conn.execute(
                            f"SELECT id, source_id FROM chunks WHERE id IN ({c_ph})", c_ids_all
                        ).fetchall()
                    }
                    per_source_count: dict[str, int] = {}
                    picked: list[tuple[str, float, float | None, float | None]] = []
                    leftovers: list[tuple[str, float, float | None, float | None]] = []
                    max_per_src = 2 if top_k <= 16 else 1
                    for cand in scored:
                        sid = src_lookup.get(cand[0], "")
                        cnt = per_source_count.get(sid, 0)
                        if cnt < max_per_src:
                            picked.append(cand)
                            per_source_count[sid] = cnt + 1
                            if len(picked) >= top_k:
                                break
                        else:
                            leftovers.append(cand)
                    if len(picked) < top_k:
                        picked.extend(leftovers[: top_k - len(picked)])
                    top_candidates = picked
                else:
                    top_candidates = scored[:top_k]
            elif allow_fallback:
                # Fallback: broad summary query or strict mode -> evenly sample first chunks across selected sources
                sample_rows = conn.execute(
                    f"""
                    SELECT id FROM chunks
                    WHERE notebook_id = ? AND source_id IN ({placeholders})
                    ORDER BY source_id, chunk_index ASC
                    LIMIT ?
                    """,
                    [notebook_id, *allowed_ids, top_k],
                ).fetchall()
                top_candidates = [(r["id"], 0.01, None, None) for r in sample_rows]
            else:
                return []

            if not top_candidates:
                return []

            cid_list = [c[0] for c in top_candidates]
            cid_ph = ",".join("?" for _ in cid_list)
            chunk_rows = conn.execute(
                f"SELECT id, source_id, chunk_index, content, metadata_json FROM chunks WHERE id IN ({cid_ph})",
                cid_list,
            ).fetchall()
            chunk_map = {r["id"]: dict(r) for r in chunk_rows}

            results: list[dict[str, Any]] = []
            for cid, rrf_score, v_sim, f_score in top_candidates:
                ch = chunk_map.get(cid)
                if not ch:
                    continue
                src = source_map.get(ch["source_id"], {})
                meta = json.loads(ch.get("metadata_json") or "{}")
                methods = []
                if v_sim is not None:
                    methods.append("semantic")
                if f_score is not None:
                    methods.append("keyword")
                if not methods:
                    methods.append("context")
                results.append(
                    {
                        "chunk_id": cid,
                        "source_id": ch["source_id"],
                        "source_title": src.get("title", "Unknown"),
                        "source_type": src.get("source_type", "text"),
                        "origin": src.get("origin", ""),
                        "group_title": src.get("group_title", ""),
                        "file_path": src.get("file_path", ""),
                        "chunk_index": ch["chunk_index"],
                        "content": ch["content"],
                        "metadata": meta,
                        "score": round(rrf_score, 5),
                        "semantic_score": round(v_sim, 4) if v_sim is not None else None,
                        "keyword_score": round(f_score, 3) if f_score is not None else None,
                        "methods": methods,
                    }
                )
            return results
        finally:
            conn.close()


def get_playlist_overview_chunks(
    notebook_id: str,
    source_ids: list[str] | None = None,
    max_sources: int = 80,
) -> list[dict[str, Any]]:
    """Return the opening/info chunk from EVERY selected source (sorted by playlist_index) for 'all videos / all topics' queries."""
    with _lock:
        conn = _connect()
        try:
            if source_ids is not None:
                if not source_ids:
                    return []
                ph = ",".join("?" for _ in source_ids)
                sources = conn.execute(
                    f"SELECT id, title, source_type, origin, group_title, file_path, metadata_json FROM sources WHERE notebook_id = ? AND status = 'ready' AND id IN ({ph})",
                    [notebook_id, *source_ids],
                ).fetchall()
            else:
                sources = conn.execute(
                    "SELECT id, title, source_type, origin, group_title, file_path, metadata_json FROM sources WHERE notebook_id = ? AND status = 'ready' AND selected = 1",
                    (notebook_id,),
                ).fetchall()
            if not sources:
                return []

            def sort_key(r: sqlite3.Row) -> tuple[str, int, str]:
                try:
                    m = json.loads(r["metadata_json"] or "{}")
                except Exception:
                    m = {}
                pidx = m.get("playlist_index")
                return (r["group_title"] or "", int(pidx) if isinstance(pidx, int) else 999999, r["title"])

            ordered = sorted(sources, key=sort_key)[:max_sources]
            results: list[dict[str, Any]] = []
            for src in ordered:
                # Pick chunk_index 1 (first transcript window) if available, otherwise chunk_index 0
                rows = conn.execute(
                    "SELECT id, source_id, chunk_index, content, metadata_json FROM chunks WHERE source_id = ? ORDER BY chunk_index ASC LIMIT 2",
                    (src["id"],),
                ).fetchall()
                if not rows:
                    continue
                ch = rows[1] if len(rows) > 1 else rows[0]
                snippet = ch["content"]
                if len(snippet) > 420:
                    snippet = snippet[:420] + "…"
                results.append(
                    {
                        "chunk_id": ch["id"],
                        "source_id": ch["source_id"],
                        "source_title": src["title"],
                        "source_type": src["source_type"],
                        "origin": src["origin"],
                        "group_title": src["group_title"],
                        "file_path": src["file_path"],
                        "chunk_index": ch["chunk_index"],
                        "content": snippet,
                        "metadata": json.loads(ch["metadata_json"] or "{}"),
                        "score": 1.0,
                        "semantic_score": None,
                        "keyword_score": None,
                        "methods": ["catalog"],
                    }
                )
            return results
        finally:
            conn.close()


def get_overview_chunks(
    notebook_id: str,
    source_ids: list[str] | None = None,
    max_chunks: int = 18,
) -> list[dict[str, Any]]:
    """Evenly sample chunks across selected sources for Summary / Quiz / Study Notes modes."""
    with _lock:
        conn = _connect()
        try:
            if source_ids is not None:
                if not source_ids:
                    return []
                ph = ",".join("?" for _ in source_ids)
                sources = conn.execute(
                    f"SELECT id, title, source_type, origin, group_title, file_path FROM sources WHERE notebook_id = ? AND status = 'ready' AND id IN ({ph})",
                    [notebook_id, *source_ids],
                ).fetchall()
            else:
                sources = conn.execute(
                    "SELECT id, title, source_type, origin, group_title, file_path FROM sources WHERE notebook_id = ? AND status = 'ready' AND selected = 1",
                    (notebook_id,),
                ).fetchall()
            if not sources:
                return []

            per_source = max(2, max_chunks // len(sources))
            results: list[dict[str, Any]] = []
            for src in sources:
                rows = conn.execute(
                    "SELECT id, source_id, chunk_index, content, metadata_json FROM chunks WHERE source_id = ? ORDER BY chunk_index ASC",
                    (src["id"],),
                ).fetchall()
                if not rows:
                    continue
                if len(rows) <= per_source:
                    picked = rows
                else:
                    step = (len(rows) - 1) / max(1, per_source - 1)
                    picked = [rows[round(i * step)] for i in range(per_source)]
                for ch in picked:
                    results.append(
                        {
                            "chunk_id": ch["id"],
                            "source_id": ch["source_id"],
                            "source_title": src["title"],
                            "source_type": src["source_type"],
                            "origin": src["origin"],
                            "group_title": src["group_title"],
                            "file_path": src["file_path"],
                            "chunk_index": ch["chunk_index"],
                            "content": ch["content"],
                            "metadata": json.loads(ch["metadata_json"] or "{}"),
                            "score": 1.0,
                            "semantic_score": None,
                            "keyword_score": None,
                            "methods": ["overview"],
                        }
                    )
                if len(results) >= max_chunks:
                    break
            return results[:max_chunks]
        finally:
            conn.close()


# ---------------- Chats & Messages ----------------

def ensure_notebook_chat(notebook_id: str) -> dict[str, Any]:
    with _lock:
        conn = _connect()
        try:
            row = conn.execute(
                "SELECT * FROM chats WHERE notebook_id = ? ORDER BY updated_at DESC LIMIT 1",
                (notebook_id,),
            ).fetchone()
            if row:
                d = dict(row)
                d["message_count"] = conn.execute(
                    "SELECT COUNT(*) FROM messages WHERE chat_id = ?", (d["id"],)
                ).fetchone()[0]
                return d
            cid = f"chat_{uuid.uuid4().hex[:10]}"
            now = _now_iso()
            conn.execute(
                "INSERT INTO chats (id, notebook_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (cid, notebook_id, "New Chat", now, now),
            )
            conn.commit()
            return {
                "id": cid,
                "notebook_id": notebook_id,
                "title": "New Chat",
                "created_at": now,
                "updated_at": now,
                "message_count": 0,
            }
        finally:
            conn.close()


def list_chats(notebook_id: str) -> list[dict[str, Any]]:
    with _lock:
        conn = _connect()
        try:
            rows = conn.execute(
                """
                SELECT c.*,
                    (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id) AS message_count
                FROM chats c
                WHERE c.notebook_id = ?
                ORDER BY c.updated_at DESC
                """,
                (notebook_id,),
            ).fetchall()
            if not rows:
                cid = f"chat_{uuid.uuid4().hex[:10]}"
                now = _now_iso()
                conn.execute(
                    "INSERT INTO chats (id, notebook_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (cid, notebook_id, "New Chat", now, now),
                )
                conn.commit()
                return [
                    {
                        "id": cid,
                        "notebook_id": notebook_id,
                        "title": "New Chat",
                        "created_at": now,
                        "updated_at": now,
                        "message_count": 0,
                    }
                ]
            return [dict(r) for r in rows]
        finally:
            conn.close()


def create_chat(notebook_id: str, title: str = "New Chat") -> dict[str, Any]:
    cid = f"chat_{uuid.uuid4().hex[:10]}"
    now = _now_iso()
    clean_title = title.strip() or "New Chat"
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "INSERT INTO chats (id, notebook_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (cid, notebook_id, clean_title, now, now),
            )
            conn.execute("UPDATE notebooks SET updated_at = ? WHERE id = ?", (now, notebook_id))
            conn.commit()
            return {
                "id": cid,
                "notebook_id": notebook_id,
                "title": clean_title,
                "created_at": now,
                "updated_at": now,
                "message_count": 0,
            }
        finally:
            conn.close()


def get_chat(chat_id: str) -> dict[str, Any] | None:
    with _lock:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM chats WHERE id = ?", (chat_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


def rename_chat(chat_id: str, title: str) -> dict[str, Any] | None:
    clean = title.strip()
    if not clean:
        return get_chat(chat_id)
    now = _now_iso()
    with _lock:
        conn = _connect()
        try:
            conn.execute("UPDATE chats SET title = ?, updated_at = ? WHERE id = ?", (clean, now, chat_id))
            conn.commit()
            row = conn.execute("SELECT * FROM chats WHERE id = ?", (chat_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


def delete_chat(chat_id: str) -> bool:
    with _lock:
        conn = _connect()
        try:
            conn.execute("DELETE FROM messages WHERE chat_id = ?", (chat_id,))
            cur = conn.execute("DELETE FROM chats WHERE id = ?", (chat_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def _format_message_row(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["citations"] = json.loads(d.pop("citations_json", "[]") or "[]")
    d["attachments"] = json.loads(d.pop("attachments_json", "[]") or "[]")
    ev_raw = d.pop("evaluation_json", "") or ""
    d["evaluation"] = json.loads(ev_raw) if ev_raw else None
    return d


def list_messages(notebook_id: str, chat_id: str | None = None) -> list[dict[str, Any]]:
    with _lock:
        conn = _connect()
        try:
            if chat_id:
                rows = conn.execute(
                    "SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at ASC",
                    (chat_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM messages WHERE notebook_id = ? ORDER BY created_at ASC",
                    (notebook_id,),
                ).fetchall()
            return [_format_message_row(r) for r in rows]
        finally:
            conn.close()


def add_message(
    notebook_id: str,
    role: str,
    content: str,
    mode: str = "grounded",
    citations: list[dict[str, Any]] | None = None,
    attachments: list[dict[str, Any]] | None = None,
    chat_id: str | None = None,
    evaluation: dict[str, Any] | None = None,
) -> dict[str, Any]:
    mid = uuid.uuid4().hex[:12]
    now = _now_iso()
    target_chat_id = chat_id or ensure_notebook_chat(notebook_id)["id"]
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO messages (id, notebook_id, chat_id, role, content, mode, citations_json, attachments_json, evaluation_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    mid,
                    notebook_id,
                    target_chat_id,
                    role,
                    content,
                    mode,
                    json.dumps(citations or []),
                    json.dumps(attachments or []),
                    json.dumps(evaluation) if evaluation else "",
                    now,
                ),
            )
            # Auto-title chat from its first user message
            if role == "user":
                chat_row = conn.execute("SELECT title FROM chats WHERE id = ?", (target_chat_id,)).fetchone()
                if chat_row and chat_row["title"] == "New Chat":
                    first_line = content.strip().splitlines()[0] if content.strip() else "New Chat"
                    auto_title = first_line[:44] + ("…" if len(first_line) > 44 else "")
                    conn.execute(
                        "UPDATE chats SET title = ?, updated_at = ? WHERE id = ?",
                        (auto_title, now, target_chat_id),
                    )
                else:
                    conn.execute("UPDATE chats SET updated_at = ? WHERE id = ?", (now, target_chat_id))
            else:
                conn.execute("UPDATE chats SET updated_at = ? WHERE id = ?", (now, target_chat_id))
            conn.execute("UPDATE notebooks SET updated_at = ? WHERE id = ?", (now, notebook_id))
            conn.commit()
            return {
                "id": mid,
                "notebook_id": notebook_id,
                "chat_id": target_chat_id,
                "role": role,
                "content": content,
                "mode": mode,
                "citations": citations or [],
                "attachments": attachments or [],
                "evaluation": evaluation,
                "created_at": now,
            }
        finally:
            conn.close()


def clear_messages(notebook_id: str, chat_id: str | None = None) -> None:
    with _lock:
        conn = _connect()
        try:
            if chat_id:
                conn.execute("DELETE FROM messages WHERE chat_id = ?", (chat_id,))
            else:
                conn.execute("DELETE FROM messages WHERE notebook_id = ?", (notebook_id,))
            conn.commit()
        finally:
            conn.close()
