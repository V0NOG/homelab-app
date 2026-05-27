"""slskd client and normalization helpers for the Soulseek provider."""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import re
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

import httpx

from app.config import Settings, get_settings

logger = logging.getLogger("music.slskd")

PROVIDER_ID = "soulseek_slskd"
_AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".aiff"}
_PROTECTED_MUSIC_DIRS = (
    "/mnt/media/Music",
    "/mnt/media/Music/Library",
    "/mnt/media/Music/Users",
    "/mnt/media/Music/Liked Songs",
    "/mnt/media/Music/JimD",
)
_COMPLETE_STATES = {
    "completed", "complete", "succeeded", "success", "finished", "done",
    "completed_succeeded",
}
_FAILED_STATES = {
    "failed", "errored", "error", "cancelled", "canceled", "rejected",
    "timedout", "timed_out", "aborted", "denied", "completed_errored",
}


@dataclass
class SlskdConfigStatus:
    configured: bool
    safe: bool
    missing: list[str]
    reason: str = ""

    @property
    def enabled(self) -> bool:
        return self.configured and self.safe


def _is_under(path: Path, root: Path) -> bool:
    try:
        p = path.resolve()
        r = root.resolve()
        return p == r or str(p).startswith(str(r) + os.sep)
    except Exception:
        return False


def _download_dir(settings: Optional[Settings] = None) -> Path:
    settings = settings or get_settings()
    return Path(str(settings.slskd_download_dir or "")).expanduser()


def config_status(settings: Optional[Settings] = None) -> SlskdConfigStatus:
    settings = settings or get_settings()
    missing = []
    if not (settings.slskd_url or "").strip():
        missing.append("SLSKD_URL")
    if not (settings.slskd_api_key or "").strip():
        missing.append("SLSKD_API_KEY")
    if not str(settings.slskd_download_dir or "").strip():
        missing.append("SLSKD_DOWNLOAD_DIR")
    if missing:
        return SlskdConfigStatus(False, False, missing, "Missing " + ", ".join(missing))

    download_dir = _download_dir(settings)
    if not download_dir.is_absolute():
        return SlskdConfigStatus(True, False, [], "SLSKD_DOWNLOAD_DIR must be absolute")

    protected_roots = [Path(p) for p in _PROTECTED_MUSIC_DIRS]
    protected_roots.append(settings.final_music_dir)
    for protected in protected_roots:
        if _is_under(download_dir, protected):
            return SlskdConfigStatus(True, False, [], "SLSKD_DOWNLOAD_DIR must not be inside the music library")

    return SlskdConfigStatus(True, True, [])


def is_enabled(settings: Optional[Settings] = None) -> bool:
    return config_status(settings).enabled


def is_audio_filename(filename: str) -> bool:
    return Path(filename or "").suffix.lower() in _AUDIO_EXTS


def basename_from_remote_path(filename: str) -> str:
    return Path(str(filename or "").replace("\\", "/")).name


def transfer_filename(transfer: dict[str, Any]) -> str:
    return _transfer_filename(transfer)


def is_complete_state(state: str) -> bool:
    return _normalize_state(state) in _COMPLETE_STATES


def is_failed_state(state: str) -> bool:
    return _normalize_state(state) in _FAILED_STATES


def _safe_filename(s: str) -> str:
    s = re.sub(r'[^\w\s-]', '', s, flags=re.UNICODE)
    return re.sub(r'\s+', '_', s.strip())[:80] or "request"


def _loose_name(s: str) -> str:
    stem = Path(basename_from_remote_path(s)).stem.lower()
    return re.sub(r"[^a-z0-9]+", "", stem)


def _size_matches(actual: int, expected: Optional[int]) -> bool:
    if not expected:
        return False
    try:
        expected_i = int(expected)
        return abs(int(actual) - expected_i) <= max(4096, int(expected_i * 0.02))
    except Exception:
        return False


def source_ref_from_result(username: str, file: dict[str, Any]) -> str:
    payload = {
        "provider": PROVIDER_ID,
        "username": username,
        "file": _safe_file_payload(file),
    }
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii")


def parse_source_ref(source_ref: str) -> dict[str, Any]:
    try:
        raw = base64.urlsafe_b64decode((source_ref or "").encode("ascii"))
        payload = json.loads(raw.decode("utf-8"))
    except Exception as e:
        raise ValueError("Invalid Soulseek source reference") from e

    if payload.get("provider") != PROVIDER_ID:
        raise ValueError("Invalid Soulseek provider reference")
    username = (payload.get("username") or "").strip()
    file = payload.get("file") if isinstance(payload.get("file"), dict) else {}
    filename = (file.get("filename") or "").strip()
    if not username or not filename:
        raise ValueError("Soulseek source reference is missing file metadata")
    if not is_audio_filename(filename):
        raise ValueError("Soulseek source reference is not an audio file")
    return {"username": username, "file": _safe_file_payload(file)}


def _safe_file_payload(file: dict[str, Any]) -> dict[str, Any]:
    keys = (
        "filename", "size", "code", "isLocked", "extension", "bitRate",
        "bitDepth", "length", "sampleRate",
    )
    out = {k: file.get(k) for k in keys if k in file}
    if "filename" in out:
        out["filename"] = str(out["filename"])[:1000]
    for k in ("size", "code", "bitRate", "bitDepth", "length", "sampleRate"):
        if k in out and out[k] not in (None, ""):
            try:
                out[k] = int(out[k])
            except Exception:
                out.pop(k, None)
    if "isLocked" in out:
        out["isLocked"] = bool(out["isLocked"])
    return out


def _title_from_filename(filename: str) -> str:
    stem = Path(filename.replace("\\", "/")).stem
    return stem.strip() or filename


def _normalize_state(value: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(value or "").strip().lower()).strip("_")


def _extract_response_username(response: dict[str, Any]) -> str:
    for key in ("username", "user", "remoteUsername"):
        value = (response.get(key) or "").strip()
        if value:
            return value
    return ""


def _score_result(item: dict[str, Any]) -> tuple[int, int, int]:
    free = 1 if item.get("freeSlot") else 0
    bitrate = int(item.get("bitrate") or 0)
    size = int(item.get("size") or 0)
    return (free, bitrate, size)


def _response_list(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, list):
        return [x for x in payload if isinstance(x, dict)]
    if not isinstance(payload, dict):
        return []
    for key in ("responses", "items", "results"):
        value = payload.get(key)
        if isinstance(value, list):
            return [x for x in value if isinstance(x, dict)]
    if isinstance(payload.get("files"), list):
        return [payload]
    return []


class SlskdClient:
    def __init__(self, settings: Optional[Settings] = None):
        self.settings = settings or get_settings()
        self.base_url = (self.settings.slskd_url or "").rstrip("/")
        self.api_key = self.settings.slskd_api_key or ""
        self.download_dir = _download_dir(self.settings)
        self.headers = {"X-API-Key": self.api_key}

    def _check_enabled(self) -> None:
        status = config_status(self.settings)
        if not status.enabled:
            raise RuntimeError(status.reason or "slskd is not configured")

    async def _request(self, method: str, path: str, **kwargs) -> Any:
        self._check_enabled()
        url = f"{self.base_url}/api/v0{path}"
        timeout = kwargs.pop("timeout", 30.0)
        async with httpx.AsyncClient(timeout=timeout) as client:
            res = await client.request(method, url, headers=self.headers, **kwargs)
        res.raise_for_status()
        if res.content:
            return res.json()
        return None

    async def server_state(self) -> dict[str, Any]:
        data = await self._request("GET", "/server")
        return data if isinstance(data, dict) else {}

    async def search(self, query: str, limit: int = 10) -> list[dict[str, Any]]:
        search_id = str(uuid.uuid4())
        body = {
            "id": search_id,
            "searchText": query,
            "fileLimit": max(50, min(500, limit * 25)),
            "filterResponses": True,
            "maximumPeerQueueLength": 1000000,
            "minimumPeerUploadSpeed": 0,
            "minimumResponseFileCount": 1,
            "responseLimit": max(25, min(100, limit * 5)),
            "searchTimeout": 8000,
        }
        # Do not immediately delete the search after fetching responses. slskd
        # can still be finalizing/updating search rows, and an immediate DELETE
        # has caused DbUpdateConcurrencyException in runtime logs. Keep
        # cleanup_search available for future maintenance cleanup.
        try:
            await self._request("POST", "/searches", json=body, timeout=12.0)
            await asyncio.sleep(1.2)
            responses = await self._request("GET", f"/searches/{search_id}/responses", timeout=12.0)
            return self._normalize_search_results(_response_list(responses), limit)
        except httpx.HTTPError as e:
            logger.warning("slskd search request failed: %s", str(e)[:160])
            return []
        except Exception as e:
            logger.warning("slskd search normalization failed: %s", str(e)[:160])
            return []

    async def cleanup_search(self, search_id: str) -> None:
        if search_id:
            await self._request("DELETE", f"/searches/{search_id}", timeout=8.0)

    async def enqueue_download(self, username: str, file: dict[str, Any]) -> None:
        username = username.strip()
        if not username:
            raise RuntimeError("Soulseek username is missing")
        payload = [_safe_file_payload(file)]
        try:
            await self._request("POST", f"/transfers/downloads/{username}", json=payload, timeout=20.0)
        except httpx.HTTPStatusError as first_error:
            if first_error.response.status_code not in (400, 415, 422):
                raise
            await self._request("POST", f"/transfers/downloads/{username}", json={"files": payload}, timeout=20.0)

    async def get_downloads(self, username: str = "") -> list[dict[str, Any]]:
        if username:
            data = await self._request("GET", f"/transfers/downloads/{username}", timeout=12.0)
        else:
            data = await self._request("GET", "/transfers/downloads", timeout=12.0)
        return [x for x in _flatten_transfers(data) if isinstance(x, dict)]

    async def find_download(self, username: str, filename: str) -> dict[str, Any]:
        basename = Path(filename.replace("\\", "/")).name
        for transfer in await self.get_downloads(username):
            t_user = str(transfer.get("username") or transfer.get("user") or username)
            if username and t_user and t_user != username:
                continue
            t_name = _transfer_filename(transfer)
            if t_name == filename or Path(t_name.replace("\\", "/")).name == basename:
                return transfer
        return {}

    async def wait_for_download(self, username: str, filename: str, timeout_s: int = 1800) -> dict[str, Any]:
        start = time.time()
        last_status = ""
        while time.time() - start < timeout_s:
            transfer = await self.find_download(username, filename)
            if transfer:
                state = _transfer_state(transfer)
                last_status = state or last_status
                if is_complete_state(state):
                    return transfer
                if is_failed_state(state):
                    raise RuntimeError(f"Soulseek transfer failed: {state}")
            await asyncio.sleep(5)
        raise TimeoutError(f"Soulseek transfer timed out: {last_status or 'unknown'}")

    def locate_completed_file(self, filename: str, expected_size: Optional[int] = None,
                              alternate_filenames: Optional[list[str]] = None) -> Optional[Path]:
        if not self.download_dir.exists():
            return None
        names = [filename] + list(alternate_filenames or [])
        basenames = {basename_from_remote_path(n) for n in names if n}
        basenames = {n for n in basenames if n}
        basenames_lower = {n.lower() for n in basenames}
        loose_names = {_loose_name(n) for n in basenames}
        loose_names = {n for n in loose_names if n}
        exact_matches: list[Path] = []
        loose_matches: list[Path] = []
        size_matches: list[Path] = []
        cutoff = time.time() - 6 * 3600
        try:
            for p in self.download_dir.rglob("*"):
                if not p.is_file() or not is_audio_filename(p.name):
                    continue
                if not _is_under(p, self.download_dir):
                    continue
                try:
                    stat = p.stat()
                except Exception:
                    continue
                size_ok = _size_matches(stat.st_size, expected_size)
                if p.name.lower() in basenames_lower and (not expected_size or size_ok):
                    exact_matches.append(p)
                    continue
                if _loose_name(p.name) in loose_names and (not expected_size or size_ok):
                    loose_matches.append(p)
                    continue
                if expected_size and size_ok and stat.st_mtime >= cutoff:
                    size_matches.append(p)
        except Exception:
            return None
        for matches in (exact_matches, loose_matches):
            matches.sort(key=lambda p: p.stat().st_mtime, reverse=True)
            if matches:
                return matches[0]
        if len(size_matches) == 1:
            return size_matches[0]
        return None

    def _normalize_search_results(self, responses: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        for response in responses:
            username = _extract_response_username(response)
            if not username:
                continue
            queue_length = response.get("queueLength") or response.get("uploadQueueLength")
            free_slot = response.get("hasFreeUploadSlot")
            for file in response.get("files") or []:
                if not isinstance(file, dict):
                    continue
                filename = str(file.get("filename") or "").strip()
                if not filename or not is_audio_filename(filename):
                    continue
                safe_file = _safe_file_payload(file)
                source_ref = source_ref_from_result(username, safe_file)
                item = {
                    "id": source_ref,
                    "provider": PROVIDER_ID,
                    "sourceRef": source_ref,
                    "title": _title_from_filename(filename),
                    "filename": filename,
                    "username": username,
                    "size": int(safe_file.get("size") or 0),
                    "bitrate": safe_file.get("bitRate"),
                    "duration": safe_file.get("length"),
                    "queueLength": queue_length,
                    "freeSlot": bool(free_slot),
                    "uploader": username,
                    "url": f"slskd://{username}/{_safe_filename(Path(filename).name)}",
                }
                items.append(item)
        items.sort(key=_score_result, reverse=True)
        return items[:limit]


def _merge_parent(child: dict[str, Any], parent: dict[str, Any]) -> dict[str, Any]:
    merged = dict(child)
    for key in ("username", "user", "remoteUsername"):
        if key not in merged and parent.get(key):
            merged[key] = parent[key]
    for key in ("directory", "folder", "path"):
        if key not in merged and parent.get(key):
            merged[key] = parent[key]
    return merged


def _flatten_transfers(data: Any, parent: Optional[dict[str, Any]] = None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if isinstance(data, list):
        for item in data:
            out.extend(_flatten_transfers(item, parent))
    elif isinstance(data, dict):
        parent = _merge_parent(data, parent or {})
        if any(k in data for k in ("filename", "fileName", "file", "id", "state", "status", "transferState")):
            out.append(parent)
        for key in ("directories", "files", "transfers", "downloads", "items"):
            value = data.get(key)
            if isinstance(value, (list, dict)):
                out.extend(_flatten_transfers(value, parent))
    return out


def _transfer_filename(transfer: dict[str, Any]) -> str:
    for key in ("filename", "fileName", "file", "id", "name", "fullName", "path", "localPath", "remotePath"):
        value = transfer.get(key)
        if isinstance(value, str) and value:
            return value
        if isinstance(value, dict):
            nested = _transfer_filename(value)
            if nested:
                return nested
    directory = str(transfer.get("directory") or transfer.get("folder") or "").strip()
    name = str(transfer.get("name") or "").strip()
    if directory and name:
        directory = directory.rstrip("/\\")
        return f"{directory}\\{name}"
    return ""


def _transfer_state(transfer: dict[str, Any]) -> str:
    for key in ("state", "status", "phase", "transferState", "stateDescription"):
        value = transfer.get(key)
        if value:
            return _normalize_state(value)
    file = transfer.get("file")
    if isinstance(file, dict):
        return _transfer_state(file)
    return ""


def transfer_progress(transfer: dict[str, Any]) -> dict[str, Any]:
    state = _transfer_state(transfer)
    percent = (
        transfer.get("percentComplete")
        or transfer.get("percentage")
        or transfer.get("percent")
        or transfer.get("progress")
        or transfer.get("progressPercent")
    )
    bytes_done = (
        transfer.get("bytesTransferred")
        or transfer.get("bytesDownloaded")
        or transfer.get("bytesComplete")
        or transfer.get("bytes")
        or transfer.get("startOffset")
    )
    size = transfer.get("size") or transfer.get("bytesTotal") or transfer.get("length")
    if percent in (None, "") and bytes_done not in (None, "") and size:
        try:
            percent = round((int(bytes_done) / int(size)) * 100, 1)
        except Exception:
            pass
    return {
        "downloadStatus": state,
        "downloadPercent": percent,
        "downloadBytes": bytes_done,
        "downloadSize": size,
        "bytesRemaining": (
            transfer.get("bytesRemaining")
            or transfer.get("remainingBytes")
            or transfer.get("bytesLeft")
            or transfer.get("remaining")
        ),
    }
