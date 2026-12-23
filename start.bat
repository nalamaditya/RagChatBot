@echo off
title Recallio — Universal Multimodal RAG Chatbot
cd /d "%~dp0"
echo Starting Recallio server on http://localhost:8000 ...
echo Press Ctrl+C to stop.
echo.
start "" http://localhost:8000
"backend\.venv\Scripts\python.exe" -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
