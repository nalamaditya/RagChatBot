from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
SETTINGS_FILE = DATA_DIR / "settings.json"
DB_PATH = DATA_DIR / "omnirag.db"

DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

load_dotenv(BASE_DIR / ".env")

DEFAULT_SETTINGS: dict[str, Any] = {
    "gemini_api_key": "",
    "chat_model": "gemini-3.5-flash-lite",
    "vision_model": "gemini-3.5-flash-lite",
    "embedding_model": "gemini-embedding-001",
    "chunk_size": 1000,
    "chunk_overlap": 180,
    "top_k": 8,
    "strict_grounding": False,
    "web_search": True,
    "show_evaluation": True,
    "playlist_max_videos": 25,
    "temperature": 0.2,
}


def load_settings() -> dict[str, Any]:
    settings = DEFAULT_SETTINGS.copy()
    if SETTINGS_FILE.exists():
        try:
            stored = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            if isinstance(stored, dict):
                settings.update(stored)
        except Exception:
            pass
    # Fallback to environment variable if not set in settings.json
    if not settings.get("gemini_api_key"):
        env_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or ""
        if env_key:
            settings["gemini_api_key"] = env_key
    return settings


def save_settings(updates: dict[str, Any]) -> dict[str, Any]:
    current = load_settings()
    for key, value in updates.items():
        if key not in DEFAULT_SETTINGS:
            continue
        if key == "gemini_api_key" and isinstance(value, str):
            # Ignore masked placeholder sent back by UI
            if value.startswith("••••") or value == "__UNCHANGED__":
                continue
            current[key] = value.strip()
        else:
            current[key] = value
    SETTINGS_FILE.write_text(json.dumps(current, indent=2), encoding="utf-8")
    return current


def mask_api_key(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "••••"
    return f"••••{key[-4:]}"


def get_public_settings() -> dict[str, Any]:
    s = load_settings()
    api_key = s.get("gemini_api_key", "")
    return {
        **s,
        "gemini_api_key": mask_api_key(api_key),
        "has_api_key": bool(api_key),
    }


def get_gemini_api_key() -> str:
    return (load_settings().get("gemini_api_key") or "").strip()
