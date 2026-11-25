"""Verify a remote episode subtitle against the local edition before saving."""

from bisect import bisect_left
import re
from urllib.parse import quote

import httpx

from app.services.media import jellyfin


_TIMESTAMP = r"(\d{1,3}):([0-5]\d):([0-5]\d[,.]\d{3})"
_TIMING_LINE = re.compile(rf"^[ \t]*{_TIMESTAMP}[ \t]+-->[ \t]+{_TIMESTAMP}", re.M)
_MAX_BYTES = 1024 * 1024


def _seconds(values) -> float:
    hours, minutes, fraction = values
    return int(hours) * 3600 + int(minutes) * 60 + float(fraction.replace(",", "."))


def _cues(text: str) -> list[tuple[float, float]]:
    cues = [(_seconds(m.groups()[:3]), _seconds(m.groups()[3:])) for m in _TIMING_LINE.finditer(text)]
    return [(start, end) for start, end in cues if end > start]


def matching_offset(candidate: str, reference: str, runtime: float) -> float | None:
    """Require shared cue times or one clearly supported offset across the episode."""
    cues = _cues(candidate)
    starts = sorted({start for start, _ in cues})
    anchors = sorted({start for start, _ in _cues(reference)})
    if runtime <= 0 or not 60 <= len(starts) <= 5000 or not 60 <= len(anchors) <= 5000:
        return None
    end = max(end for _, end in cues)
    sections = [[t for t in starts if runtime * i / 3 <= t < runtime * (i + 1) / 3] for i in range(3)]
    if min(map(len, sections)) < 15:
        return None

    def score(offset: float, window: float) -> float:
        shares = []
        for section in sections:
            hits = 0
            for t in section:
                index = bisect_left(anchors, t + offset - window)
                hits += index < len(anchors) and anchors[index] <= t + offset + window
            shares.append(hits / len(section))
        return min(shares)

    if end <= runtime + 2 and score(0, .4) >= .55:
        return 0
    grid = (step / 10 for step in range(-50, 51) if step)
    results = [(score(offset, .33), offset) for offset in grid
               if starts[0] + offset >= 0 and end + offset <= runtime + 2]
    if not results:
        return None
    best = max(hits for hits, _ in results)
    offset = max((offset for hits, offset in results if hits == best), key=lambda value: score(value, .05))
    other = max((hits for hits, trial in results if abs(trial - offset) > .6), default=0)
    return offset if best >= .72 and best - other >= .12 else None


def shift_srt(text: str, delay: float) -> str:
    if not delay:
        return text

    def stamp(seconds: float) -> str:
        minutes, millis = divmod(round((seconds + delay) * 1000), 60_000)
        hours, minutes = divmod(minutes, 60)
        return f"{hours:02}:{minutes:02}:{millis // 1000:02},{millis % 1000:03}"

    return _TIMING_LINE.sub(lambda m: f"{stamp(_seconds(m.groups()[:3]))} --> {stamp(_seconds(m.groups()[3:]))}", text)


def episode_candidate(item: dict, option: dict, language: str) -> bool:
    name = str(option.get("Name") or "")
    number = re.fullmatch(r"(.+?)[ ._-]+s(\d{1,3})e(\d{1,4})(?:\.(?:en|eng))?(?:\.srt)?", name, re.I)
    if not number or item.get("Type") != "Episode" or not item.get("SeriesName"):
        return False
    title = " ".join(re.findall(r"[^\W_]+", number[1].casefold()))
    series = " ".join(re.findall(r"[^\W_]+", item["SeriesName"].casefold()))
    return (
        title == series
        and int(number[2]) == item.get("ParentIndexNumber")
        and int(number[3]) == item.get("IndexNumber")
        and option.get("ThreeLetterISOLanguageName") == language
        and str(option.get("Format") or "").lower() == "srt"
        and not option.get("IsForced")
        and bool(option.get("Id"))
    )


async def _read(client: httpx.AsyncClient, path: str) -> str:
    async with client.stream("GET", path) as response:
        if response.status_code != 200:
            return ""
        data = bytearray()
        async for chunk in response.aiter_bytes(chunk_size=65536):
            if len(data) + len(chunk) > _MAX_BYTES:
                return ""
            data.extend(chunk)
    return data.decode("utf-8-sig")


async def verified_srt(item: dict, source: dict, candidates: list[dict], references: list[int],
                       runtime: float) -> tuple[str, bool] | None:
    if not candidates or not references:
        return None
    item_id = quote(str(item["Id"]), safe="")
    source_id = quote(str(source["Id"]), safe="")
    try:
        async with httpx.AsyncClient(base_url=jellyfin._base(), headers=jellyfin._headers(),
                                     timeout=httpx.Timeout(16, connect=4), trust_env=False) as client:
            tracks = []
            for index in references[:2]:
                text = await _read(client, f"/Videos/{item_id}/{source_id}/Subtitles/{index}/0/Stream.vtt")
                if text:
                    tracks.append(text)
            if not tracks:
                return None
            for candidate in candidates[:2]:
                identifier = quote(str(candidate["Id"]), safe="")
                text = await _read(client, f"/Providers/Subtitles/Subtitles/{identifier}")
                for reference in tracks:
                    offset = matching_offset(text, reference, runtime)
                    if offset is not None:
                        return shift_srt(text, offset), bool(candidate.get("HearingImpaired"))
    except (httpx.HTTPError, UnicodeError):
        return None
    return None
