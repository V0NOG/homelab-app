"""
File-based music request queue — inbox/status/done/failed/retry directories.
Same protocol as the old bash worker, so on-disk state is compatible.
"""
from __future__ import annotations

import json
import logging
import os
import re
import secrets
import hashlib
import time
from pathlib import Path
from typing import Optional

from app.config import get_settings
from app.services.music.providers import get_provider_display_name
from app.services.music.track_identity import clean_youtube_title

logger = logging.getLogger("music.queue")
_AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".aiff"}


def _dirs() -> dict[str, Path]:
    s = get_settings()
    b = s.musicreq_base_dir
    return {
        "base":    b,
        "inbox":   b / "inbox",
        "done":    b / "done",
        "failed":  b / "failed",
        "retry":   b / "retry",
        "archive": b / "archive",
        # Requests the user paused from Downloads. The worker only reads
        # inbox/, so anything here waits until it is resumed.
        "paused":  b / "paused",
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


def _request_id_for_source(source: str, token: str) -> str:
    """Build an API-safe request id: ASCII-only and <=64 chars."""
    safe = re.sub(r'[^A-Za-z0-9_-]+', '_', source or "")
    safe = re.sub(r'_+', '_', safe).strip("_-") or "request"
    digest = hashlib.blake2s((source or "").encode("utf-8"), digest_size=6).hexdigest()
    return f"{token}_{safe[:34]}_{digest}"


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


def _metadata_defaults(url: str = '', provider: str = "youtube") -> dict:
    provider = (provider or "youtube").strip() or "youtube"
    source_type = "csv" if (url or "").startswith("CSV:") else ("url" if url else "")
    return {
        "provider": provider,
        "providerDisplayName": get_provider_display_name(provider),
        "sourceType": source_type,
        "sourceUrl": url or "",
        "previewAvailable": False,
        "coverArtAvailable": False,
        "coverArtUrl": "",
        "beetsStatus": "",
    }


def write_initial_status(request_id: str, url: str, title: str = '', nav_user: str = '',
                         provider: str = "youtube", extra: Optional[dict] = None) -> None:
    ensure_dirs()
    fp = _dirs()["status"] / f"{request_id}.json"
    yt_id = extract_youtube_id(url)
    base = {
        "request_id": request_id, "status": "QUEUED", "message": "",
        "title": title, "requested_name": title, "url": url, "youtube_id": yt_id,
        "imported_paths": [], "nav_user": nav_user, "updated_at": time.time(),
        **_metadata_defaults(url, provider),
    }
    if extra:
        base.update(extra)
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
                for k, v in _metadata_defaults(url, provider).items():
                    existing.setdefault(k, v)
                if extra:
                    existing.update(extra)
                logger.info("music status metadata ensured for %s provider=%s", request_id, existing.get("provider") or provider)
                write_status(request_id, existing)
                return
        except Exception:
            pass
    write_status(request_id, base)
    logger.info("music status initialized for %s provider=%s", request_id, base["provider"])


def write_request_file(url: str, filename: str = '', custom_title: str = '',
                       nav_user: str = '', user_folder: str = '',
                       provider: str = "youtube",
                       provider_fields: Optional[dict[str, str]] = None,
                       status_extra: Optional[dict] = None) -> tuple[str, Path]:
    ensure_dirs()
    token = secrets.token_hex(6)
    yid = extract_youtube_id(url)
    rid = _request_id_for_source(yid or url, token)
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
    if provider.strip():
        lines.append(f"PROVIDER:{provider.strip()}")
    for key, value in (provider_fields or {}).items():
        k = re.sub(r"[^A-Z0-9_]", "", str(key).upper())
        v = str(value or "").replace("\n", " ").strip()
        if k and v:
            lines.append(f"{k}:{v}")

    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    write_initial_status(rid, url, title=custom_title or filename, nav_user=nav_user, provider=provider, extra=status_extra)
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
    for folder in [d["inbox"], d["paused"], d["done"], d["failed"], d["retry"], d["archive"]]:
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


def preview_audio_path(request_id: str, status_json: dict) -> Optional[Path]:
    """Return an existing local audio file associated with a request, if any."""
    import_path = derive_import_path(status_json or {})
    candidates: list[Path] = []
    if import_path:
        candidates.append(Path(import_path))

    staging_dir = _dirs()["staging"] / request_id
    if staging_dir.exists():
        try:
            candidates.extend(
                sorted(
                    (p for p in staging_dir.rglob("*") if p.is_file() and p.suffix.lower() in _AUDIO_EXTS),
                    key=lambda p: p.stat().st_mtime,
                    reverse=True,
                )
            )
        except Exception:
            pass

    for p in candidates:
        try:
            if p.exists() and p.is_file() and p.suffix.lower() in _AUDIO_EXTS:
                return p
        except Exception:
            continue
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
    provider = (st_json.get("provider") or "youtube").strip() if st_json else "youtube"
    preview_available = bool(preview_audio_path(request_id, st_json or {}))
    cover_art_available = bool((st_json.get("coverArtAvailable") if st_json else False) or (st_json.get("coverArtUrl") if st_json else ""))
    if not cover_art_available and import_path:
        try:
            from app.services.music.tagger import has_cover_art
            cover_art_available = has_cover_art(Path(import_path))
        except Exception:
            pass
    st = st_json or {}
    csv = st.get("sourceType") == "csv" or url.startswith("CSV:")
    playlist = st.get("csvPlaylist") or {}
    review = st.get("csvReview")
    csv_fields = {}
    if csv:
        title = title or (url.split(":", 2)[2] if url.count(":") >= 2 else "Imported playlist")
        review_count = len(set(review) - set(st.get("csvReviewResolved") or {})) if isinstance(review, dict) else max(
            len(playlist.get("missing") or []), int(st.get("csvFailed") or 0),
            int(st.get("playlistTrackCount") or 0) - int(playlist.get("trackCount") or 0) if playlist.get("error") else 0,
        )
        csv_fields = {key: st.get(key) for key in (
            "csvTrackIndex", "csvTrackTotal", "csvTrack", "csvTrackArtwork", "playlistTrackCount", "csvSucceeded", "csvFailed",
        )}
        csv_fields.update(csvReviewCount=review_count, csvPlaylistId=playlist.get("playlistId"))
    return {
        "request_id": request_id, "title": title, "url": url, "status": status,
        "updated_at": updated_at or mtime, "import_path": '',
        "archived": bool((st_json or {}).get("archived_at")),
        "archived_at": (st_json or {}).get("archived_at"),
        "message": (st_json.get("message") or '') if st_json else '',
        "nav_user": (st_json.get("nav_user") or '') if st_json else '',
        "provider": provider,
        "providerDisplayName": (st_json.get("providerDisplayName") or get_provider_display_name(provider)) if st_json else get_provider_display_name(provider),
        "sourceType": (st_json.get("sourceType") or ("url" if url else "")) if st_json else ("url" if url else ""),
        "sourceUrl": (st_json.get("sourceUrl") or url) if st_json else url,
        "previewAvailable": preview_available,
        "coverArtAvailable": cover_art_available,
        "coverArtUrl": (st_json.get("coverArtUrl") or "") if st_json else "",
        "beetsStatus": (st_json.get("beetsStatus") or "") if st_json else "",
        "downloadStatus": (st_json.get("downloadStatus") or "") if st_json else "",
        "downloadPercent": st_json.get("downloadPercent") if st_json else None,
        "downloadBytes": st_json.get("downloadBytes") if st_json else None,
        "downloadSize": st_json.get("downloadSize") if st_json else None,
        **csv_fields,
        "sourceFilename": (st_json.get("sourceFilename") or "") if st_json else "",
        "sourceUsername": (st_json.get("sourceUsername") or "") if st_json else "",
        "artist": display_artist(st_json or {}),
        "track": display_track(st_json or {}, title),
        "youtube_id": (st_json.get("youtube_id") or youtube_id_from_url(url)) if st_json else youtube_id_from_url(url),
        "type": "MUSIC",
    }


_YT_ID_RE = re.compile(r"(?:v=|youtu\.be/|/shorts/)([A-Za-z0-9_-]{11})")


def youtube_id_from_url(url: str) -> str:
    m = _YT_ID_RE.search(url or "")
    return m.group(1) if m else ""


def display_artist(st_json: dict) -> str:
    """Best artist name we know for a request (for Downloads rows and art)."""
    rec = st_json.get("recommendation") if isinstance(st_json.get("recommendation"), dict) else {}
    ident = st_json.get("requestIdentity") if isinstance(st_json.get("requestIdentity"), dict) else {}
    return str(rec.get("artist") or ident.get("clean_artist") or st_json.get("artist") or "").strip()


def display_track(st_json: dict, title: str = "") -> str:
    rec = st_json.get("recommendation") if isinstance(st_json.get("recommendation"), dict) else {}
    ident = st_json.get("requestIdentity") if isinstance(st_json.get("requestIdentity"), dict) else {}
    return str(rec.get("track") or ident.get("clean_title") or title or "").strip()


def is_worker_running() -> bool:
    """Check if another worker process holds the lock file."""
    import subprocess
    p = subprocess.run(
        ["/usr/bin/flock", "-n", "/tmp/music-requests-worker.lock", "true"],
        capture_output=True, check=False,
    )
    return p.returncode != 0
