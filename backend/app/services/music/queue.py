"""
File-based music request queue — inbox/status/done/failed/retry directories.
Same protocol as the old bash worker, so on-disk state is compatible.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import time
from pathlib import Path
from typing import Optional

from app.config import get_settings
from app.services.music.track_identity import clean_youtube_title


def _dirs() -> dict[str, Path]:
    s = get_settings()
    b = s.musicreq_base_dir
    return {
        "base":    b,
        "inbox":   b / "inbox",
        "done":    b / "done",
        "failed":  b / "failed",
        "retry":   b / "retry",
        "status":  b / "status",
        "staging": b / "staging",
        "uploads": b / "uploads",
    }


def ensure_dirs() -> None:
    for d in _dirs().values():
        d.mkdir(parents=True, exist_ok=True)


def _safe_filename(s: str) -> str:
    s = re.sub(r'[^\w\s-]', '', s, flags=re.UNICODE)
    return re.sub(r'\s+', '_', s.strip())[:80] or "request"


def extract_youtube_id(url: str) -> str:
    for pat in [r'[?&]v=([A-Za-z0-9_-]{6,})', r'youtu\.be/([A-Za-z0-9_-]{6,})']:
        m = re.search(pat, url or '')
        if m:
            return m.group(1)
    return ''


def safe_playlist_name(s: str) -> str:
    s = re.sub(r'[^a-zA-Z0-9 _\-]+', '', s or '')
    return re.sub(r'\s+', ' ', s).strip()[:80] or 'Uploaded CSV Playlist'


def read_status(request_id: str) -> dict:
    fp = _dirs()["status"] / f"{request_id}.json"
    if not fp.exists():
        return {}
    try:
        return json.loads(fp.read_text(encoding="utf-8"))
    except Exception:
        return {}


def write_status(request_id: str, data: dict) -> None:
    fp = _dirs()["status"] / f"{request_id}.json"
    tmp = fp.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    tmp.replace(fp)


def write_initial_status(request_id: str, url: str, title: str = '', nav_user: str = '') -> None:
    ensure_dirs()
    fp = _dirs()["status"] / f"{request_id}.json"
    yt_id = extract_youtube_id(url)
    base = {
        "request_id": request_id, "status": "QUEUED", "message": "",
        "title": title, "requested_name": title, "url": url, "youtube_id": yt_id,
        "imported_paths": [], "nav_user": nav_user, "updated_at": time.time(),
    }
    if fp.exists():
        try:
            existing = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(existing, dict):
                existing.setdefault("url", url)
                existing.setdefault("youtube_id", yt_id)
                existing.setdefault("request_id", request_id)
                existing["updated_at"] = base["updated_at"]
                if title:
                    existing.setdefault("requested_name", title)
                    existing.setdefault("title", title)
                if nav_user:
                    existing["nav_user"] = nav_user
                write_status(request_id, existing)
                return
        except Exception:
            pass
    write_status(request_id, base)


def write_request_file(url: str, filename: str = '', custom_title: str = '',
                       nav_user: str = '', user_folder: str = '') -> tuple[str, Path]:
    ensure_dirs()
    token = secrets.token_hex(6)
    yid = extract_youtube_id(url)
    rid = f"{token}_{_safe_filename(yid or url)}"
    path = _dirs()["inbox"] / f"{rid}.txt"

    lines = [url.strip()]
    if filename.strip():
        lines.append(f"FILENAME:{filename.strip()}")
    if custom_title.strip():
        lines.append(f"TITLE:{custom_title.strip()}")
    if nav_user.strip():
        lines.append(f"NAV_USER:{nav_user.strip()}")
    if user_folder.strip():
        lines.append(f"USER_FOLDER:{user_folder.strip()}")

    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    write_initial_status(rid, url, title=custom_title or filename, nav_user=nav_user)
    return rid, path


def read_current_processing() -> dict:
    fp = _dirs()["base"] / "current.json"
    if not fp.exists():
        return {}
    try:
        return json.loads(fp.read_text(encoding="utf-8"))
    except Exception:
        return {}


def read_request_url(request_id: str) -> str:
    d = _dirs()
    for folder in [d["inbox"], d["done"], d["failed"], d["retry"]]:
        fp = folder / f"{request_id}.txt"
        if fp.exists():
            try:
                return (fp.read_text(encoding="utf-8").splitlines()[:1] or [""])[0].strip()
            except Exception:
                pass
    return ''


def derive_import_path(status_json: dict) -> Optional[str]:
    paths = status_json.get("imported_paths")
    if isinstance(paths, list) and paths:
        p = paths[0]
        if isinstance(p, str) and p:
            return p
    return None


def to_item(request_id: str, status: str, mtime: Optional[float], st_json: dict) -> dict:
    import_path = derive_import_path(st_json) if st_json else None
    title = (st_json.get("title") or '').strip() if st_json else ''
    if not title and import_path:
        title = re.sub(r'^[0-9]+\s+', '', re.sub(r'\.mp3$', '', Path(import_path).name, flags=re.I)).strip()
    url = read_request_url(request_id)
    updated_at = None
    if st_json:
        try:
            updated_at = float(st_json.get("updated_at") or 0) or None
        except Exception:
            pass
    return {
        "request_id": request_id, "title": title, "url": url, "status": status,
        "updated_at": updated_at or mtime, "import_path": import_path or '',
        "message": (st_json.get("message") or '') if st_json else '',
        "nav_user": (st_json.get("nav_user") or '') if st_json else '',
        "type": "MUSIC",
    }


def is_worker_running() -> bool:
    """Check if another worker process holds the lock file."""
    import subprocess
    p = subprocess.run(
        ["/usr/bin/flock", "-n", "/tmp/music-requests-worker.lock", "true"],
        capture_output=True, check=False,
    )
    return p.returncode != 0
