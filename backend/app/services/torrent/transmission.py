"""
Transmission torrent client — wraps transmission-remote CLI.
All disk I/O via asyncio.to_thread to avoid blocking the event loop.
"""
import asyncio
import base64
import json
import os
import math
import re
import subprocess
from typing import Any, Optional
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from app.config import get_settings


def _auth() -> str:
    settings = get_settings()
    if not (settings.transmission_username and settings.transmission_password):
        return ""
    return f"{settings.transmission_username}:{settings.transmission_password}"


def _run(*args: str) -> str:
    """Run transmission-remote and return combined stdout+stderr."""
    cmd = list(args)
    env = None
    auth = _auth()
    if auth and cmd[:1] == ["transmission-remote"] and len(cmd) > 1:
        # -ne reads the login from TR_AUTH, keeping it out of the process list.
        cmd.insert(2, "-ne")
        env = {**os.environ, "TR_AUTH": auth}
    result = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
        env=env,
    )
    return result.stdout or ""


def _host() -> str:
    settings = get_settings()
    return f"{settings.transmission_host}:{settings.transmission_port}"


def _rpc_sync(method: str, arguments: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """Call Transmission RPC, negotiating its CSRF session id."""
    settings = get_settings()
    url = f"http://{settings.transmission_host}:{settings.transmission_port}/transmission/rpc"
    payload = json.dumps({"method": method, "arguments": arguments or {}}).encode("utf-8")
    session_id = ""
    for _ in range(2):
        headers = {"Content-Type": "application/json"}
        auth = _auth()
        if auth:
            headers["Authorization"] = "Basic " + base64.b64encode(auth.encode("utf-8")).decode("ascii")
        if session_id:
            headers["X-Transmission-Session-Id"] = session_id
        try:
            with urlopen(Request(url, data=payload, headers=headers), timeout=10) as response:
                body = json.loads(response.read().decode("utf-8") or "{}")
            if body.get("result") != "success":
                raise RuntimeError(f"Transmission RPC {method}: {body.get('result') or 'unknown error'}")
            return body.get("arguments") or {}
        except HTTPError as error:
            if error.code == 409:
                session_id = error.headers.get("X-Transmission-Session-Id", "")
                continue
            raise
    raise RuntimeError(f"Transmission RPC {method}: session negotiation failed")


def _parse_bytes(txt: str) -> Optional[int]:
    t = (txt or "").strip().lower().replace(",", "")
    t = t.split("(", 1)[0].strip()
    if t in {"0 b", "0 bytes"}:
        return 0
    m_b = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*b(?:ytes?)?$", t)
    if m_b:
        try:
            return int(float(m_b.group(1)))
        except Exception:
            return None
    if t.endswith("bytes"):
        try:
            return int(float(t.split()[0]))
        except Exception:
            return None
    m = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*([kmgt])i?b", t)
    if not m:
        return None
    val = float(m.group(1))
    mult = {"k": 1024, "m": 1024**2, "g": 1024**3, "t": 1024**4}.get(m.group(2), 1)
    return int(val * mult)


def _parse_rate_kib(s: str) -> Optional[float]:
    m = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*([KMGB]i?B?)\/s", s, re.I)
    if not m:
        return None
    val = float(m.group(1))
    unit = m.group(2).lower()
    if unit.startswith("b"):
        return val / 1024.0
    if unit.startswith("m"):
        return val * 1024.0
    if unit.startswith("g"):
        return val * 1024.0 * 1024.0
    return val


def _parse_duration_seconds(value: str) -> Optional[int]:
    text = (value or "").strip().lower()
    if not text:
        return None
    m = re.search(r"\((\d+)\s+seconds?\)", text)
    if m:
        return int(m.group(1))
    total = 0
    units = {
        "day": 86400,
        "days": 86400,
        "hour": 3600,
        "hours": 3600,
        "hr": 3600,
        "hrs": 3600,
        "minute": 60,
        "minutes": 60,
        "min": 60,
        "mins": 60,
        "second": 1,
        "seconds": 1,
        "sec": 1,
        "secs": 1,
    }
    for amount, unit in re.findall(r"(\d+)\s*([a-z]+)", text):
        mult = units.get(unit)
        if mult:
            total += int(amount) * mult
    return total or None


def _format_duration(seconds: int) -> str:
    seconds = max(0, int(seconds))
    days, rem = divmod(seconds, 86400)
    hours, rem = divmod(rem, 3600)
    minutes, secs = divmod(rem, 60)
    if days:
        return f"{days}d {hours}h" if hours else f"{days}d"
    if hours:
        return f"{hours}h {minutes}m" if minutes else f"{hours}h"
    if minutes:
        return f"{minutes}m {secs}s" if secs and minutes < 10 else f"{minutes}m"
    return f"{secs}s"


def _normalise_eta(raw: Optional[str], pct: Optional[float], rate_dl: Optional[float],
                   total_size: Optional[int], downloaded: Optional[int]) -> tuple[Optional[str], Optional[int], Optional[int]]:
    if pct is not None and pct >= 100.0:
        return None, None, 0
    value = str(raw or "").strip()
    eta_seconds = _parse_duration_seconds(value)
    if value.lower() in {"", "0", "0 seconds", "0 second", "done", "unknown", "n/a", "none", "not available"}:
        value = ""
        eta_seconds = None
    if eta_seconds == 0:
        value = ""
        eta_seconds = None
    remaining: Optional[int] = None
    if total_size is not None:
        if downloaded is not None:
            remaining = max(0, total_size - downloaded)
        elif pct is not None:
            remaining = max(0, int(total_size * (100.0 - pct) / 100.0))
    if eta_seconds is None and remaining and rate_dl and rate_dl > 0:
        eta_seconds = max(1, math.ceil(remaining / (rate_dl * 1024.0)))
    if eta_seconds is not None:
        return _format_duration(eta_seconds), eta_seconds, remaining
    return value or None, None, remaining


def add_magnet_sync(magnet: str, download_dir: str) -> str:
    host = _host()
    return _run("transmission-remote", host, "-a", magnet, "-w", download_dir)


def find_id_by_hash_sync(info_hash: str) -> Optional[int]:
    if not info_hash:
        return None
    host = _host()
    out = _run("transmission-remote", host, "-t", "all", "-i")
    cur_id: Optional[int] = None
    for line in out.splitlines():
        s = line.strip()
        lo = s.lower()
        if lo.startswith("id:"):
            try:
                cur_id = int(s.split(":", 1)[1].strip())
            except Exception:
                cur_id = None
        elif lo.startswith("hash:"):
            cur_hash = s.split(":", 1)[1].strip().lower()
            if cur_id is not None and cur_hash == info_hash.lower():
                return cur_id
    return None


def get_info_sync(tid: int) -> dict[str, Any]:
    host = _host()
    out = _run("transmission-remote", host, "-t", str(tid), "-i")
    pct: Optional[float] = None
    state: Optional[str] = None
    rate_dl: Optional[float] = None
    rate_ul: Optional[float] = None
    eta: Optional[str] = None
    total_size: Optional[int] = None
    downloaded: Optional[int] = None
    download_dir: Optional[str] = None
    name: Optional[str] = None
    info_hash: Optional[str] = None

    for line in out.splitlines():
        s = line.strip()
        lo = s.lower()
        if lo.startswith("name:"):
            name = s.split(":", 1)[1].strip()
        elif lo.startswith("hash:"):
            info_hash = s.split(":", 1)[1].strip().lower()
        elif lo.startswith("percent done:"):
            v = s.split(":", 1)[1].strip().replace("%", "")
            try:
                f = float(v)
                if not math.isfinite(f):
                    continue
                pct = max(0.0, min(100.0, f))
            except Exception:
                pass
        elif lo.startswith("state:"):
            state = s.split(":", 1)[1].strip().lower()
        elif lo.startswith(("rate download:", "download speed:")):
            rate_dl = _parse_rate_kib(s.split(":", 1)[1].strip())
        elif lo.startswith(("rate upload:", "upload speed:")):
            rate_ul = _parse_rate_kib(s.split(":", 1)[1].strip())
        elif lo.startswith("eta:"):
            eta = s.split(":", 1)[1].strip()
        elif lo.startswith("total size:"):
            total_size = _parse_bytes(s.split(":", 1)[1].strip())
        elif lo.startswith("downloaded:"):
            parsed = _parse_bytes(s.split(":", 1)[1].strip())
            if parsed is not None:
                downloaded = parsed
        elif lo.startswith("have:") and downloaded is None:
            downloaded = _parse_bytes(s.split(":", 1)[1].strip())
        elif lo.startswith("location:"):
            download_dir = s.split(":", 1)[1].strip()

    eta, eta_seconds, remaining = _normalise_eta(eta, pct, rate_dl, total_size, downloaded)

    return {
        "percent": pct,
        "state": state,
        "rate_download_kib": rate_dl,
        "rate_upload_kib": rate_ul,
        "eta": eta,
        "eta_seconds": eta_seconds,
        "size_bytes": total_size,
        "downloaded_bytes": downloaded,
        "remaining_bytes": remaining,
        "download_dir": download_dir,
        "name": name,
        "hash": info_hash,
    }


def list_all_info_sync() -> list[dict[str, Any]]:
    host = _host()
    out = _run("transmission-remote", host, "-t", "all", "-i")
    items: list[dict[str, Any]] = []
    cur: dict[str, Any] = {}

    def finish() -> None:
        nonlocal cur
        if cur.get("id") is not None:
            items.append(cur)
        cur = {}

    for line in out.splitlines():
        s = line.strip()
        lo = s.lower()
        if lo.startswith("id:"):
            finish()
            try:
                cur["id"] = int(s.split(":", 1)[1].strip())
            except Exception:
                cur["id"] = None
        elif lo.startswith("name:"):
            cur["name"] = s.split(":", 1)[1].strip()
        elif lo.startswith("hash:"):
            cur["hash"] = s.split(":", 1)[1].strip().lower()
        elif lo.startswith("percent done:"):
            v = s.split(":", 1)[1].strip().replace("%", "")
            try:
                f = float(v)
                if not math.isfinite(f):
                    continue
                cur["percent"] = max(0.0, min(100.0, f))
            except Exception:
                pass
        elif lo.startswith("state:"):
            cur["state"] = s.split(":", 1)[1].strip().lower()
        elif lo.startswith(("rate download:", "download speed:")):
            cur["rate_download_kib"] = _parse_rate_kib(s.split(":", 1)[1].strip())
        elif lo.startswith(("rate upload:", "upload speed:")):
            cur["rate_upload_kib"] = _parse_rate_kib(s.split(":", 1)[1].strip())
        elif lo.startswith("eta:"):
            cur["eta"] = s.split(":", 1)[1].strip()
        elif lo.startswith("total size:"):
            cur["size_bytes"] = _parse_bytes(s.split(":", 1)[1].strip())
        elif lo.startswith("downloaded:"):
            parsed = _parse_bytes(s.split(":", 1)[1].strip())
            if parsed is not None:
                cur["downloaded_bytes"] = parsed
        elif lo.startswith("have:") and cur.get("downloaded_bytes") is None:
            cur["downloaded_bytes"] = _parse_bytes(s.split(":", 1)[1].strip())
        elif lo.startswith("location:"):
            cur["download_dir"] = s.split(":", 1)[1].strip()

    finish()
    for item in items:
        eta, eta_seconds, remaining = _normalise_eta(
            item.get("eta"),
            item.get("percent"),
            item.get("rate_download_kib"),
            item.get("size_bytes"),
            item.get("downloaded_bytes"),
        )
        item["eta"] = eta
        item["eta_seconds"] = eta_seconds
        item["remaining_bytes"] = remaining
    return items


def remove_sync(tid: int, delete_data: bool = False) -> None:
    host = _host()
    flag = "--remove-and-delete" if delete_data else "--remove"
    _run("transmission-remote", host, "-t", str(tid), flag)


def stop_sync(tid: int) -> None:
    _run("transmission-remote", _host(), "-t", str(tid), "--stop")


def start_sync(tid: int) -> None:
    # Explicit PiMedia requests should not sit behind stale magnets in
    # Transmission's normal download queue.
    try:
        _rpc_sync("torrent-start-now", {"ids": [int(tid)]})
    except Exception:
        # Older/authenticated daemons may not expose RPC to the app process.
        # Normal CLI start is still better than failing an accepted request.
        _run("transmission-remote", _host(), "-t", str(tid), "--start")


def reannounce_sync(tid: int) -> None:
    _run("transmission-remote", _host(), "-t", str(tid), "--reannounce")


def configure_queue_sync(download_queue_size: int = 12, stalled_minutes: int = 2) -> None:
    _rpc_sync("session-set", {
        "download-queue-enabled": True,
        "download-queue-size": max(1, int(download_queue_size)),
        "queue-stalled-enabled": True,
        "queue-stalled-minutes": max(1, int(stalled_minutes)),
    })


def is_available_sync() -> bool:
    """Return whether the RPC daemon is ready to accept downloads."""
    try:
        _rpc_sync("session-get")
        return True
    except Exception:
        return False


def verify_sync(tid: int) -> None:
    _run("transmission-remote", _host(), "-t", str(tid), "--verify")


# ── Async wrappers ────────────────────────────────────────────────────────────

async def add_magnet(magnet: str, download_dir: str) -> str:
    return await asyncio.to_thread(add_magnet_sync, magnet, download_dir)


async def find_id_by_hash(info_hash: str) -> Optional[int]:
    return await asyncio.to_thread(find_id_by_hash_sync, info_hash)


async def get_info(tid: int) -> dict[str, Any]:
    return await asyncio.to_thread(get_info_sync, tid)


async def list_all_info() -> list[dict[str, Any]]:
    return await asyncio.to_thread(list_all_info_sync)


async def remove(tid: int, delete_data: bool = False) -> None:
    await asyncio.to_thread(remove_sync, tid, delete_data)


async def stop(tid: int) -> None:
    await asyncio.to_thread(stop_sync, tid)


async def start(tid: int) -> None:
    await asyncio.to_thread(start_sync, tid)


async def reannounce(tid: int) -> None:
    await asyncio.to_thread(reannounce_sync, tid)


async def configure_queue(download_queue_size: int = 12, stalled_minutes: int = 2) -> None:
    await asyncio.to_thread(configure_queue_sync, download_queue_size, stalled_minutes)


async def is_available() -> bool:
    return await asyncio.to_thread(is_available_sync)


async def verify(tid: int) -> None:
    await asyncio.to_thread(verify_sync, tid)
