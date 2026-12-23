# Recallio — Universal Multimodal RAG Chatbot

A full-stack RAG chatbot built with **FastAPI**, **SQLite FTS5 + NumPy hybrid vector search**, **React + Vite + Tailwind CSS**, and the **Google Gemini API** (`google-genai`).

## Supported Sources
- **YouTube Videos** — timestamped transcript extraction via `youtube-transcript-api` + `yt-dlp` metadata, with automatic **Gemini Video fallback** if captions are disabled. Citations link straight to the exact timestamp!
- **YouTube Playlists** — batch extracts all accessible videos via `yt-dlp` and indexes them in parallel, grouped cleanly in the sidebar.
- **Any Web Link / URL** — extracts clean articles/tables/code from HTML pages, or auto-detects direct PDF, image, Markdown, JSON, and CSV links.
- **PDFs** — page-by-page extraction via `pypdf`, with automatic **Gemini multimodal OCR fallback** for scanned/image-heavy PDFs.
- **Documents & Data** — `.docx` (Word), `.pptx` (PowerPoint + speaker notes), `.xlsx`/`.csv`/`.tsv` (Excel & spreadsheets), `.txt`, `.md`, `.json`, `.html`, and source code files.
- **Images** — `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp` indexed via **Gemini Vision** (verbatim OCR + diagram/chart/table description), plus direct image attachment in chat.
- **Plain Text** — paste notes, meeting transcripts, articles, or code directly.

## Quick Start (Windows)
1. Double-click **`start.bat`** (or run from PowerShell):
   ```powershell
   .\backend\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
   ```
2. Open **http://localhost:8000** in your browser.
3. Click **Add Gemini Key** (top right), paste your free API key from [Google AI Studio](https://aistudio.google.com/apikey), click **Test**, and click **Save Settings**.
4. Click **Add Source** to drop any link, playlist, PDF, document, image, or text — then chat with grounded inline citations!

## Development Mode (Frontend Hot Reload)
In two terminals:
```powershell
# Terminal 1 — Backend
.\backend\.venv\Scripts\python.exe -m uvicorn backend.main:app --reload --port 8000

# Terminal 2 — Frontend
cd frontend
npm.cmd run dev
```

## Architecture
- `backend/main.py` — FastAPI REST + SSE streaming endpoints + static SPA serving
- `backend/loaders.py` — Universal ingestion pipeline (YouTube, playlists, URLs, PDF, DOCX, PPTX, XLSX, CSV, images, text)
- `backend/chunker.py` — Structure-aware chunking preserving page numbers, slide numbers, sheet rows, and YouTube timestamps
- `backend/store.py` — SQLite + NumPy hybrid store combining dense cosine similarity with FTS5 BM25 via Reciprocal Rank Fusion (RRF)
- `backend/rag.py` — Gemini SDK integration (chat streaming, embeddings, vision OCR, PDF/video fallback, query rewriting, strict grounding)
- `frontend/` — React 19 + TypeScript + Vite + Tailwind CSS v4
