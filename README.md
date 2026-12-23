# Recallio — Universal Multimodal RAG Chatbot

A full-stack universal multimodal RAG chatbot powered by **FastAPI**, **React 19 + TypeScript + Vite + Tailwind CSS v4**, **SQLite FTS5 + NumPy hybrid vector search**, **KaTeX math rendering**, and the **Google Gemini API** (`google-genai`).

**Live Demo:** https://recallio-ounm.onrender.com/  
**Repository:** https://github.com/nalamaditya/RagChatBot

---

## Features

### Universal Source Ingestion
- **YouTube Videos** — Timestamped transcript extraction via `youtube-transcript-api` + `yt-dlp` metadata, with automatic **Gemini Video fallback** if captions are disabled. Citations link straight to the exact timestamp.
- **YouTube Playlists** — Batch extracts accessible videos via `yt-dlp` and indexes them in parallel, grouped cleanly in the sidebar.
- **Web Links / URLs** — Extracts clean articles, tables, and code from HTML pages, or auto-detects direct PDF, image, Markdown, JSON, and CSV links.
- **PDFs** — Page-by-page extraction via `pypdf`, with automatic **Gemini multimodal OCR fallback** for scanned/image-heavy PDFs.
- **Documents & Data** — `.docx` (Word), `.pptx` (PowerPoint + speaker notes), `.xlsx`/`.csv`/`.tsv` (Excel & spreadsheets), `.txt`, `.md`, `.json`, `.html`, and source code files.
- **Images (Vision)** — `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp` indexed via **Gemini Vision** (OCR + diagram/chart/table description), plus direct image attachment in chat.
- **Plain Text** — Paste notes, meeting transcripts, articles, or code directly.

### Retrieval, Grounding & Task Modes
- **Hybrid Vector + Keyword Search** — Combines Gemini embeddings (`gemini-embedding-001`) and SQLite FTS5 BM25 via balanced **Reciprocal Rank Fusion (RRF)**, with per-source diversity caps and full playlist overview routing.
- **Answer Source Modes**:
  - **Hybrid + Web** — Prioritizes your sources first, then live Google Search / web fallback.
  - **Hybrid** — Prioritizes your sources first, then AI general knowledge.
  - **Sources only** — Strictly locked to selected sources; refuses when a topic isn't present.
- **Task Modes** — `Ask`, `Summary`, `Takeaways`, `Quiz`, and `Compare`.
- **RAG Evaluation Metrics** — Optional compact box under each assistant answer showing `Retrieval`, `Context`, `Accuracy`, `Faithfulness`, and `Avg` scores (toggleable in Settings). General-knowledge fallbacks accurately report `0%` retrieval/context when no sources are retrieved.

### Math, Voice & Responsive UI
- **Full STEM & KaTeX Math Rendering** — Powered by `remark-math` + `rehype-katex`. Automatically normalizes `$$...$$`, `\[...\]`, `\(...\)`, `\begin{aligned|cases|pmatrix|bmatrix|matrix|vmatrix}...\end{aligned|...}`, and standalone equations into crisp centered display blocks (no overlapping fractions).
- **Mic Voice-to-Text Input** — Built-in microphone button in the chat composer using the browser's Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) with live interim transcription.
- **Mobile & Multi-Device Friendly** — Uses dynamic viewport height (`100dvh`), `viewport-fit=cover`, adaptive header sizing, and a slide-over sidebar drawer with backdrop on mobile (`< 768px`) alongside the floating glass panel layout on desktop.
- **Matched Light & Dark Themes** — Smooth **0.65s circular View Transitions ripple** expanding from the Moon/Sun toggle button.
- **Multiple Chats, Rename & Delete Confirmation** — Persistent notebooks and chats with auto-titling, rename modals (with FTS5 sync), and confirmation dialogs before destructive actions.
- **Resilient Gemini Client** — Pinned to `v1beta` with automatic model fallback on `404`/`429`/`503` and cooldown caching (default `gemini-3.5-flash-lite`).

---

## Quick Start (Local)

```powershell
# 1. Clone the repository
git clone https://github.com/nalamaditya/RagChatBot.git
cd RagChatBot

# 2. Backend setup
python -m venv backend/.venv
.\backend\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt

# 3. Frontend build
cd frontend
npm.cmd install
npm.cmd run build
cd ..

# 4. Run (or double-click start.bat on Windows)
.\backend\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

1. Open **http://localhost:8000** in your browser.
2. Click **Add Gemini Key** (or open **Settings**), paste your API key from [Google AI Studio](https://aistudio.google.com/apikey), click **Test**, and click **Save Settings**.
3. Click **Add Source** to ingest links, playlists, PDFs, documents, spreadsheets, images, or text.

---

## Development Mode (Hot Reload)

Run in two terminals:

```powershell
# Terminal 1 — Backend
.\backend\.venv\Scripts\python.exe -m uvicorn backend.main:app --reload --port 8000

# Terminal 2 — Frontend
cd frontend
npm.cmd run dev
```

---

## Deployment

### Single-Service Docker (Render / Railway / Hugging Face Spaces)
The repository includes a multi-stage [Dockerfile](Dockerfile) that builds the React/Vite frontend (`frontend/dist`) and serves both the UI and FastAPI backend from a single port (`PORT`, default `8000`):

- **Live Render Service**: https://recallio-ounm.onrender.com/
- Set `GEMINI_API_KEY` in your host's **Environment Variables** so your key persists across restarts/redeploys.
- Note: On **Render Free Tier**, instances spin down after ~15 minutes of inactivity and use an ephemeral filesystem (so SQLite data persists while the server is running, but resets on spin-down or redeploy).

### GitLab CI/CD
Includes [.gitlab-ci.yml](.gitlab-ci.yml) with frontend build verification, backend import check, Docker image build/push, and optional `DEPLOY_HOOK_URL` trigger.

---

## Architecture

- `backend/main.py` — FastAPI REST + SSE streaming endpoints, background ingestion workers, and static SPA serving
- `backend/loaders.py` — Universal ingestion pipeline (YouTube, playlists, URLs, PDF, DOCX, PPTX, XLSX, CSV, images, text)
- `backend/chunker.py` — Structure-aware chunking preserving page numbers, slide numbers, sheet rows, and YouTube timestamps
- `backend/store.py` — SQLite + NumPy hybrid store combining dense cosine similarity with FTS5 BM25 via Reciprocal Rank Fusion (RRF)
- `backend/rag.py` — Gemini SDK integration (chat streaming, embeddings, vision OCR, PDF/video fallback, query rewriting, LaTeX formatting prompt, strict grounding, local RAG evaluation)
- `backend/config.py` — Persistent local settings (`data/settings.json`) and environment variable support (`GEMINI_API_KEY`)
- `frontend/src/App.tsx` — Responsive React UI, slide-over mobile drawer, theme ripple transition, notebook/chat switcher, Mic voice input, and RAG evaluation card
- `frontend/src/components/MarkdownMessage.tsx` — GFM Markdown, copyable code blocks, interactive citation pills, and KaTeX math rendering with delimiter normalization
- `frontend/src/components/` — `AddSourceModal`, `SourceInspector`, `SettingsModal`, `RenameModal`, `ConfirmModal`, `SourceIcon`
