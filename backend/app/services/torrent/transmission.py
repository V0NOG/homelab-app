"""
Transmission torrent client — wraps transmission-remote CLI.
All disk I/O via asyncio.to_thread to avoid blocking the event loop.
"""
import asyncio
import re
import subprocess
from typing import Any, Optional

from app.config import get_settings


def _run(*args: str) -> str:
    """Run transmission-remote and return combined stdout+stderr."""
    result = subprocess.run(
        list(args),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
    )
    return result.stdout or ""


def _host() -> str:
    settings = get_settings()
    return f"{settings.transmission_host}:{settings.transmission_port}"


def _parse_bytes(txt: str) -> Optional[int]:
    t = (txt or "").strip().lower().replace(",", "")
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
    m = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*([KMG]i?B)\/s", s, re.I)
    if not m:
        return None
    val = float(m.group(1))
    unit = m.group(2).lower()
    if unit.startswith("m"):
        return val * 1024.0
    if unit.startswith("g"):
        return val * 1024.0 * 1024.0
    return val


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
                if f <= 1.0:
                    f = f * 100.0
                pct = max(0.0, min(100.0, f))
            except Exception:
                pass
        elif lo.startswith("state:"):
            state = s.split(":", 1)[1].strip().lower()
        elif lo.startswith("rate download:"):
            rate_dl = _parse_rate_kib(s.split(":", 1)[1].strip())
        elif lo.startswith("rate upload:"):
            rate_ul = _parse_rate_kib(s.split(":", 1)[1].strip())
        elif lo.startswith("eta:"):
            eta = s.split(":", 1)[1].strip()
        elif lo.startswith("location:"):
            download_dir = s.split(":", 1)[1].strip()

    return {
        "percent": pct,
        "state": state,
        "rate_download_kib": rate_dl,
        "rate_upload_kib": rate_ul,
        "eta": eta,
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
                if f <= 1.0:
                    f = f * 100.0
                cur["percent"] = max(0.0, min(100.0, f))
            except Exception:
                pass
        elif lo.startswith("state:"):
            cur["state"] = s.split(":", 1)[1].strip().lower()
        elif lo.startswith("rate download:"):
            cur["rate_download_kib"] = _parse_rate_kib(s.split(":", 1)[1].strip())
        elif lo.startswith("rate upload:"):
            cur["rate_upload_kib"] = _parse_rate_kib(s.split(":", 1)[1].strip())
        elif lo.startswith("eta:"):
            cur["eta"] = s.split(":", 1)[1].strip()
        elif lo.startswith("location:"):
            cur["download_dir"] = s.split(":", 1)[1].strip()

    finish()
    return items


def remove_sync(tid: int, delete_data: bool = False) -> None:
    host = _host()
    flag = "--remove-and-delete" if delete_data else "--remove"
    _run("transmission-remote", host, "-t", str(tid), flag)


def stop_sync(tid: int) -> None:
    _run("transmission-remote", _host(), "-t", str(tid), "--stop")


def start_sync(tid: int) -> None:
    _run("transmission-remote", _host(), "-t", str(tid), "--start")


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
