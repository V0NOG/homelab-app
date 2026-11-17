"""Look up lyrics for a specific recording and normalize LRC timestamps."""

import asyncio
import re
import unicodedata
from urllib.parse import quote

import httpx

from app.services import net_safety
from app.services.music.track_identity import strip_matching_artist_prefix

SEARCH_URL = "https://lrclib.net/api/search"
_STAMP = re.compile(r"\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]")
_TIMED_LINE = re.compile(r"^(?:" + _STAMP.pattern + r")+")


def _name(value: str) -> str:
    text = unicodedata.normalize("NFKC", str(value or "")).casefold()
    return " ".join(re.findall(r"[^\W_]+", text))


def parse_lrc(value: str) -> list[dict]:
    lines: dict[float, list[str]] = {}
    for row in value[:32000].splitlines():
        row = row.strip()
        prefix = _TIMED_LINE.match(row)
        if not prefix:
            continue
        lyric = row[prefix.end():].strip()
        for minute, second, fraction in _STAMP.findall(prefix.group()):
            start = int(minute) * 60 + int(second) + int(fraction.ljust(3, "0")) / 1000
            texts = lines.setdefault(start, [])
            if lyric and lyric not in texts:
                texts.append(lyric)
    return [{"time": time, "text": "\n".join(lines[time])} for time in sorted(lines)[:600]]


def select_lyrics(rows: list, artist: str, title: str, album: str, duration: float) -> dict:
    matches = []
    for row in rows[:100]:
        if not isinstance(row, dict) or (_name(row.get("artistName")), _name(row.get("trackName"))) != (_name(artist), _name(title)):
            continue
        length = row.get("duration")
        distance = abs(length - duration) if duration and isinstance(length, (int, float)) else float("inf")
        if duration and distance > min(10, max(4, duration * 0.04)):
            continue
        plain = str(row.get("plainLyrics") or "")[:32000].strip()
        synced = parse_lrc(str(row.get("syncedLyrics") or "")) if duration and not row.get("instrumental") else []
        if not any(line["text"] for line in synced):
            synced = []
        if not row.get("instrumental") and not plain and not synced:
            continue
        same_album = bool(album and _name(row.get("albumName")) == _name(album))
        matches.append(((not same_album, distance, not bool(synced)), plain, synced, row.get("instrumental")))
    if not matches:
        return {"status": "missing"}
    _, plain, synced, instrumental = min(matches, key=lambda match: match[0])
    if instrumental:
        return {"status": "instrumental"}
    return {"status": "synced", "lines": synced} if synced else {"status": "plain", "text": plain}


def library_lyrics(response: dict) -> dict:
    candidates = []
    for entry in (response.get("lyricsList") or {}).get("structuredLyrics") or []:
        if not isinstance(entry, dict) or entry.get("kind", "main") != "main":
            continue
        lines = [row for row in (entry.get("line") or [])[:600] if isinstance(row, dict)]
        if entry.get("synced"):
            timed = sorted(
                ({"time": row["start"] / 1000, "text": str(row.get("value") or "")[:2000]}
                 for row in lines if isinstance(row.get("start"), (int, float)) and 0 <= row["start"] <= 86400000),
                key=lambda row: row["time"],
            )
            if any(row["text"].strip() for row in timed):
                return {"status": "synced", "lines": timed}
        text = "\n".join(str(row.get("value") or "")[:2000] for row in lines)[:32000].strip()
        if text:
            candidates.append(text)
    return {"status": "plain", "text": candidates[0]} if candidates else {"status": "missing"}


async def _fetch(client, url: str, *, params=None):
    async with asyncio.timeout(3):
        if not await net_safety.url_is_public_async(url):
            raise httpx.ConnectError("Lyrics service is unavailable")
        response = await client.get(url, params=params)
        if response.status_code == 404:
            return None
        response.raise_for_status()
        return response.json()


async def lookup(artist: str, title: str, album: str, duration: float) -> dict:
    title = strip_matching_artist_prefix(title, artist)
    lead = re.split(r"\s*;\s*|\s+feat\.?\s+", artist, maxsplit=1, flags=re.I)[0].strip() or artist
    failures = []
    async with httpx.AsyncClient(timeout=3, trust_env=False, follow_redirects=False, headers={
        "User-Agent": "Atrium Lyrics (https://github.com/V0NOG/homelab-app)",
    }) as client:
        try:
            rows = await _fetch(client, SEARCH_URL, params={"track_name": title, "artist_name": lead})
            if rows is not None and not isinstance(rows, list):
                raise ValueError("Invalid lyric search response")
            rows = rows or []
            result = select_lyrics(rows, artist, title, album, duration)
            if result["status"] == "missing" and lead != artist:
                result = select_lyrics(rows, lead, title, album, duration)
            if result["status"] != "missing":
                return result
        except (httpx.HTTPError, TimeoutError, ValueError) as error:
            failures.append(error)
        try:
            data = await _fetch(client, f"https://api.lyrics.ovh/v1/{quote(lead, safe='')}/{quote(title, safe='')}")
            if data is not None and not isinstance(data, dict):
                raise ValueError("Invalid lyric search response")
            text = str((data or {}).get("lyrics") or "")[:32000].strip()
            if text:
                return {"status": "plain", "text": text}
        except (httpx.HTTPError, TimeoutError, ValueError) as error:
            failures.append(error)
    if failures:
        raise failures[-1]
    return {"status": "missing"}
