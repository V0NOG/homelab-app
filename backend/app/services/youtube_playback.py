"""Resolve public YouTube VOD to a short-lived, same-origin HLS session."""
import asyncio
import hashlib
import json
import logging
import os
import re
import secrets
import signal
import socket
import time
import struct
from collections import OrderedDict
from math import ceil, isfinite
from dataclasses import dataclass, field
from urllib.parse import parse_qs, urljoin, urlsplit

import httpx
from fastapi import HTTPException
from fastapi.responses import Response, StreamingResponse

logger = logging.getLogger(__name__)

RESTRICTED_AVAILABILITY = frozenset({"subscriber_only", "premium_only", "needs_auth", "private"})
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
TOKEN = re.compile(r"[A-Za-z0-9_-]{32}")
FORMAT = (
    "bestvideo[vcodec^=avc1][height<={height}][protocol^=m3u8]+bestaudio[acodec^=mp4a][protocol^=m3u8]"
    "/best[vcodec^=avc1][acodec^=mp4a][height<={height}][protocol^=m3u8]"
)
SPLIT_FORMAT = "bestvideo[vcodec^=avc1][height<={height}][protocol=https]+bestaudio[acodec^=mp4a][protocol=https]"
DIRECT_FORMAT = "best[ext=mp4][vcodec^=avc1][acodec^=mp4a][height<={height}][protocol=https]"
M3U = "application/vnd.apple.mpegurl"
_CACHE_CONTROL = {"Cache-Control": "private, no-store"}
_SLOTS = asyncio.Semaphore(2)
_TTL = 60 * 60 * 3
_RESOLVE_TIMEOUT = 15
_SOURCE_TTL = 90
SourceKey = tuple[str, str, int] | tuple[str, str, int, bool]
_sources: OrderedDict[SourceKey, tuple[float, tuple]] = OrderedDict()
_source_tasks: dict[tuple[SourceKey, str], asyncio.Task] = {}


@dataclass
class Session:
    owner: str
    expires: float
    playlist: str
    tracks: dict[str, tuple[str, tuple[str, ...]]]
    headers: dict[str, str]
    captions: tuple[str, ...] = ()
    direct: str = ""
    ranges: dict[str, list[str]] = field(default_factory=dict)


_sessions: dict[str, Session] = {}


def media_url(url: str) -> str:
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ""
        if (parsed.scheme == "https" and host.endswith(".googlevideo.com")
                and parsed.port in (None, 443) and not parsed.username and not parsed.password):
            return url
    except ValueError:
        pass
    raise HTTPException(502, "YouTube returned an unsupported media source.")


def caption_url(url: str) -> str:
    try:
        parsed = urlsplit(url)
        if (parsed.scheme == "https" and parsed.hostname == "www.youtube.com"
                and parsed.path == "/api/timedtext" and parsed.port in (None, 443)
                and not parsed.username and not parsed.password):
            return url
    except ValueError:
        pass
    raise HTTPException(502, "YouTube returned an unsupported caption source.")


def caption_tracks(info: dict) -> list[tuple[dict, str]]:
    tracks = []
    seen = set()
    for group in ("subtitles", "automatic_captions"):
        automatic = group == "automatic_captions"
        for key, entries in (info.get(group) or {}).items():
            for entry in entries:
                if not isinstance(entry, dict) or entry.get("ext") != "vtt":
                    continue
                try:
                    url = caption_url(entry.get("url") or "")
                except HTTPException:
                    continue
                params = parse_qs(urlsplit(url).query)
                language = params.get("lang", [key])[0]
                if automatic and params.get("tlang"):
                    continue
                if (language, automatic) in seen:
                    break
                seen.add((language, automatic))
                name = (entry.get("name") or language).removesuffix(" (Original)")
                tracks.append(({
                    "language": language, "label": name + (" (auto-generated)" if automatic else ""),
                    "automatic": automatic,
                }, url))
                break
    return tracks


def rewrite_playlist(text: str, source: str, track: str = "video") -> tuple[str, tuple[str, ...]]:
    if not text.startswith("#EXTM3U") or "#EXT-X-ENDLIST" not in text:
        raise HTTPException(422, "This video is unavailable in the Atrium player.")
    lines, segments = [], []
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#"):
            if ('URI=' in line or line.startswith(("#EXT-X-KEY", "#EXT-X-STREAM-INF"))
                    or "https://" in line or "http://" in line):
                raise HTTPException(422, "This video uses an unsupported playlist format.")
            lines.append(line)
        else:
            segments.append(media_url(urljoin(source, line)))
            suffix = "aac" if track == "audio" else "ts"
            lines.append(f"{track}/segments/{len(segments) - 1}.{suffix}")
    if not segments or len(segments) > 10000:
        raise HTTPException(422, "This video is unavailable in the Atrium player.")
    return "\n".join(lines) + "\n", tuple(segments)


def restricted_video(message: str) -> HTTPException:
    return HTTPException(422, detail={"code": "YOUTUBE_RESTRICTED", "message": message})


async def _resolve(binary: str, video_id: str, height: int) -> dict:
    if _SLOTS.locked():
        raise HTTPException(503, "YouTube is busy. Try again in a moment.")
    async with _SLOTS:
        try:
            proc = await asyncio.create_subprocess_exec(
                binary, "--ignore-config", "--js-runtimes", "node", "--dump-single-json",
                "--no-playlist", "--socket-timeout", "8", "--retries", "0",
                "--format", "/".join((FORMAT, SPLIT_FORMAT, DIRECT_FORMAT)).format(height=height), "--", f"https://www.youtube.com/watch?v={video_id}",
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, start_new_session=True,
            )
        except OSError as exc:
            raise HTTPException(503, "The YouTube resolver is unavailable.") from exc
        try:
            output, stderr = await asyncio.wait_for(proc.communicate(), _RESOLVE_TIMEOUT)
        except (asyncio.TimeoutError, asyncio.CancelledError) as exc:
            if proc.returncode is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            await proc.communicate()
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise HTTPException(504, "YouTube took too long to start.") from exc
    if proc.returncode:
        diagnostic = stderr.lower()
        if any(marker in diagnostic for marker in (b"members-only", b"members only", b"join this channel", b"channel membership")):
            raise restricted_video("This YouTube video is for channel members.")
        if b"private video" in diagnostic:
            raise restricted_video("This YouTube video is private.")
        if b"requested format" in diagnostic:
            logger.info("YouTube playback %s: no compatible formats", video_id)
            raise HTTPException(422, "YouTube did not offer a compatible stream for this video.")
        if b"sign in to confirm" in diagnostic and b"bot" in diagnostic:
            logger.info("YouTube playback %s: upstream verification required", video_id)
            raise HTTPException(502, detail={"code": "YOUTUBE_UPSTREAM_CHECK",
                                            "message": "YouTube asked Atrium’s server to verify its connection."})
        if any(marker in diagnostic for marker in (b"timed out", b"temporary failure", b"connection reset")):
            logger.info("YouTube playback %s: resolver network failure", video_id)
            raise HTTPException(504, "Atrium timed out getting the video’s stream from YouTube.")
        logger.info("YouTube playback %s: extraction failed", video_id)
        raise HTTPException(422, "Atrium couldn’t get a stream for this YouTube video.")
    try:
        info = json.loads(output)
    except ValueError as exc:
        raise HTTPException(502, "YouTube returned an invalid video source.") from exc
    if not isinstance(info, dict) or info.get("has_drm") or info.get("is_live"):
        raise HTTPException(422, "This video is unavailable in the Atrium player.")
    if info.get("availability") in RESTRICTED_AVAILABILITY:
        message = ("This YouTube video is for channel members." if info["availability"] == "subscriber_only"
                   else "This YouTube video requires access that Atrium does not have.")
        raise restricted_video(message)
    return info


async def _get(client: httpx.AsyncClient, url: str, headers: dict, *, stream=False, validate_url=media_url) -> httpx.Response:
    for _ in range(3):
        request = client.build_request("GET", validate_url(url), headers=headers)
        try:
            response = await client.send(request, stream=True)
        except (httpx.ConnectTimeout, httpx.ReadError, httpx.RemoteProtocolError):
            # A CDN can close an idle connection before sending any bytes.
            response = await client.send(client.build_request("GET", request.url, headers=headers), stream=True)
        if response.is_redirect and (target := response.headers.get("location")):
            await response.aclose()
            url = urljoin(url, target)
            continue
        if response.status_code not in (200, 206):
            status = response.status_code
            await response.aclose()
            raise HTTPException(502, f"YouTube's media server returned HTTP {status}.")
        if stream:
            return response
        try:
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > 2 * 1024 * 1024:
                    raise HTTPException(502, "YouTube returned an oversized playlist.")
            return httpx.Response(response.status_code, content=bytes(body), request=request)
        finally:
            await response.aclose()
    raise HTTPException(502, "YouTube returned too many media redirects.")


def storyboard(info: dict, video_id: str) -> dict | None:
    best = None
    for fmt in info.get("formats") or []:
        if fmt.get("protocol") != "mhtml":
            continue
        width, height, cols, rows = (fmt.get(key) for key in ("width", "height", "columns", "rows"))
        if not all(type(value) is int and 0 < value <= 1024 for value in (width, height, cols, rows)):
            continue
        if best and width <= best["width"]:
            continue
        fps = fmt.get("fps")
        if not isinstance(fps, (int, float)) or not 0 < fps <= 10:
            continue
        sheets = [fragment.get("url") for fragment in fmt.get("fragments") or []]
        prefix = f"https://i.ytimg.com/sb/{video_id}/"
        if not sheets or len(sheets) > 500 or any(
            not isinstance(url, str) or not url.startswith(prefix)
            or not re.fullmatch(r"[A-Za-z0-9_:/?&=%+.$-]+", url) for url in sheets
        ):
            continue
        best = {"width": width, "height": height, "cols": cols, "rows": rows,
                "interval": 1 / fps, "count": len(sheets) * cols * rows, "sheets": sheets}
    return best


def source_candidates(info: dict, ceiling: int):
    selected = info.get("requested_formats") or [info]
    candidates = [selected] if isinstance(selected, list) and selected and all(isinstance(fmt, dict) for fmt in selected) else []
    formats = [fmt for fmt in info.get("formats") or () if isinstance(fmt, dict) and fmt.get("url")]
    for protocol in ("m3u8", "https"):
        compatible = [fmt for fmt in reversed(formats) if str(fmt.get("protocol", "")).startswith(protocol)]
        videos = [fmt for fmt in compatible if str(fmt.get("vcodec", "")).startswith("avc1")
                  and isinstance(fmt.get("height"), int) and 144 <= fmt["height"] <= ceiling]
        videos.sort(key=lambda fmt: fmt["height"], reverse=True)
        audio_formats = [fmt for fmt in compatible if fmt.get("vcodec") == "none"
                         and str(fmt.get("acodec", "")).startswith("mp4a")]
        audio = next((fmt for fmt in audio_formats if fmt.get("audio_channels") == 2),
                     audio_formats[0] if audio_formats else None)
        for video in videos:
            codec = str(video.get("acodec", ""))
            if codec.startswith("mp4a"):
                candidates.append([video])
            elif codec == "none" and audio:
                candidates.append([video, audio])
    candidates.sort(key=lambda row: (
        row[0].get("height") or 0, len(row) < 2 or row[1].get("audio_channels") == 2,
    ), reverse=True)
    seen = set()
    for formats in candidates:
        identity = tuple(fmt.get("url") for fmt in formats)
        if identity not in seen:
            seen.add(identity)
            yield formats


def _source_id(formats: list) -> str:
    parts = [(fmt.get("format_id"), fmt.get("protocol"), fmt.get("height"),
              fmt.get("vcodec"), fmt.get("acodec")) for fmt in formats]
    return hashlib.sha256(repr(parts).encode()).hexdigest()[:24]


def _is_dns_failure(error: BaseException) -> bool:
    while error is not None:
        if isinstance(error, socket.gaierror):
            return True
        error = error.__cause__ or error.__context__
    return False


async def _load_source(key: SourceKey, avoid: str = ""):
    try:
        info = await _resolve(*key[:3])
        error = None
        failures = []
        # Validate a bounded number of candidates within the client's startup budget.
        # A manifest that fails to load or parse must not block another HD source.
        candidates = list(source_candidates(info, key[2]))
        if len(key) == 4 and key[3]:
            candidates = [row for row in candidates if (row[0].get('height') or 0) >= key[2]]
            if not candidates:
                raise HTTPException(422, f"This video has no compatible {key[2]}p source. Watch Together will not silently lower the quality.")
        if not candidates:
            raise HTTPException(422, "No compatible YouTube streams were available.")
        alternatives = [row for row in candidates if _source_id(row) != avoid]
        if alternatives:
            candidates = alternatives
        # Reserve the last attempt for a progressive source when one exists.
        chosen = candidates[:2]
        other_transport = next((row for row in candidates if len(row) == 2
                                and row[0].get("protocol", "").startswith("m3u8") != chosen[0][0].get("protocol", "").startswith("m3u8")), None)
        if other_transport and other_transport not in chosen:
            chosen.append(other_transport)
        elif len(candidates) > 2:
            chosen.append(candidates[2])
        chosen.sort(key=lambda row: row[0].get("height") or 0, reverse=True)
        progressive = next((row for row in candidates if len(row) == 1 and row[0].get("protocol") == "https"), None)
        if progressive and progressive not in chosen:
            chosen.append(progressive)
        try:
            async with asyncio.timeout(18):
                for formats in chosen:
                    # yt-dlp's downloader honors this per-format timestamp.
                    # Metadata-only extraction leaves the wait to the caller.
                    available_at = max(
                        (value for fmt in formats if isinstance(value := fmt.get("available_at"), (int, float))
                         and isfinite(value)),
                        default=0,
                    )
                    delay = available_at - time.time()
                    if delay > 0:
                        await asyncio.sleep(delay)
                    try:
                        async with asyncio.timeout(4):
                            prepared = await _prepare_source(info, formats)
                    except (HTTPException, httpx.HTTPError, TimeoutError) as exc:
                        error = exc
                        failures.append(exc)
                        logger.info("YouTube playback %s: source validation failed at %sp (%s)",
                                    key[1], formats[0].get("height"),
                                    exc.detail if isinstance(exc, HTTPException) else type(exc).__name__)
                        continue
                    result = (info, formats, prepared)
                    actual = formats[0].get("height") or 0
                    ttl = _SOURCE_TTL if actual >= key[2] else 10
                    if not avoid:
                        _sources[key] = (time.monotonic() + ttl, result)
                        _sources.move_to_end(key)
                        while len(_sources) > 32:
                            _sources.popitem(last=False)
                    return result
        except TimeoutError as exc:
            raise HTTPException(504, "YouTube took too long to start.") from exc
        if failures and all(isinstance(exc, httpx.ConnectError) for exc in failures):
            if all(_is_dns_failure(exc) for exc in failures):
                logger.info("YouTube playback %s: media hostname could not resolve", key[1])
                raise HTTPException(502, detail={"code": "YOUTUBE_MEDIA_DNS",
                                                "message": "Atrium’s server could not resolve YouTube’s video addresses."}) from error
            raise HTTPException(502, "Atrium could not connect to YouTube’s video servers.") from error
        raise HTTPException(502, "YouTube offered streams, but none delivered playable media.") from error
    finally:
        _source_tasks.pop((key, avoid), None)


async def _stream_source(key: SourceKey, fresh: bool = False, avoid: str = ""):
    if fresh or avoid:
        _sources.pop(key[:3], None)
        _sources.pop((*key[:3], True), None)
    cached = _sources.get(key)
    if cached and cached[0] > time.monotonic():
        _sources.move_to_end(key)
        return cached[1]
    # Joining a room must not extract the same public video again just because
    # solo playback used a different cache key. Only reuse validated HD media;
    # an explicit retry still bypasses this, and SD never satisfies strict HD.
    if len(key) == 4 and key[3] and not fresh and not avoid:
        solo_key = key[:3]
        solo = _sources.get(solo_key)
        if solo and solo[0] > time.monotonic() and (solo[1][1][0].get("height") or 0) >= key[2]:
            _sources.move_to_end(solo_key)
            return solo[1]
    task_key = (key, avoid)
    task = _source_tasks.get(task_key)
    if task is None:
        task = _source_tasks[task_key] = asyncio.create_task(_load_source(key, avoid))
    return await asyncio.shield(task)


def indexed_track(data: bytes, url: str, track: str):
    """Turn a fragmented MP4 segment index into a same-origin VOD playlist."""
    offset = 0
    kind = b""
    size = 0
    try:
        while offset + 8 <= len(data):
            size, kind = struct.unpack_from(">I4s", data, offset)
            if size < 8 or offset + size > len(data):
                break
            if kind == b"sidx":
                break
            offset += size
        if offset + 8 > len(data) or kind != b"sidx" or offset == 0 or offset + size > len(data):
            raise ValueError
        end = offset + size
        version = data[offset + 8]
        timescale = struct.unpack_from(">I", data, offset + 16)[0]
        if version == 0:
            first = struct.unpack_from(">I", data, offset + 24)[0]
            cursor = offset + 28
        elif version == 1:
            first = struct.unpack_from(">Q", data, offset + 28)[0]
            cursor = offset + 36
        else:
            raise ValueError
        count = struct.unpack_from(">H", data, cursor + 2)[0]
        cursor += 4
        if not timescale or not count or cursor + count * 12 > end:
            raise ValueError
        position = end + first
        ranges = [f"bytes=0-{offset - 1}"]
        durations = []
        for index in range(count):
            length, duration, _ = struct.unpack_from(">III", data, cursor + index * 12)
            if not 0 < length < 2**31 or not duration:
                raise ValueError
            ranges.append(f"bytes={position}-{position + length - 1}")
            durations.append(duration / timescale)
            position += length
    except (ValueError, struct.error) as exc:
        raise HTTPException(422, "This YouTube stream has no usable segment index.") from exc
    suffix = "aac" if track == "audio" else "ts"
    target = max(1, ceil(max(durations)))
    lines = ["#EXTM3U", "#EXT-X-VERSION:7", f"#EXT-X-TARGETDURATION:{target}",
             "#EXT-X-PLAYLIST-TYPE:VOD", f'#EXT-X-MAP:URI="{track}/segments/0.{suffix}"']
    for index, duration in enumerate(durations, 1):
        lines.extend([f"#EXTINF:{duration:.6f},", f"{track}/segments/{index}.{suffix}"])
    return ("\n".join([*lines, "#EXT-X-ENDLIST", ""]), (url,) * len(ranges)), ranges


async def _prepare_source(info: dict, formats: list):
    direct = ""
    split = isinstance(formats, list) and len(formats) == 2 and all(
        isinstance(fmt, dict) and fmt.get("protocol") == "https" for fmt in formats
    )
    if split:
        for fmt in formats:
            media_url(fmt.get("url") or "")
    elif isinstance(formats, list) and len(formats) == 1 and isinstance(formats[0], dict) and formats[0].get("protocol") == "https":
        direct = media_url(formats[0].get("url") or "")
    elif (not isinstance(formats, list) or len(formats) not in (1, 2)
          or any(not isinstance(fmt, dict) or not str(fmt.get("protocol", "")).startswith("m3u8") for fmt in formats)):
        raise HTTPException(422, "This video is unavailable in the Atrium player.")
    headers = {
        k: v for k, v in (info.get("http_headers") or {}).items()
        if k.lower() in {"user-agent", "accept", "accept-language", "referer", "origin", "sec-fetch-mode"} and isinstance(v, str)
    }
    ranges = {}
    tracks = {}
    async with httpx.AsyncClient(timeout=4, trust_env=False, follow_redirects=False) as client:
        if split:
            responses = await asyncio.gather(*(
                _get(client, fmt["url"], {**headers, "Range": "bytes=0-65535"}) for fmt in formats
            ))
            for track, fmt, response in zip(("video", "audio"), formats, responses):
                tracks[track], ranges[track] = indexed_track(response.content, fmt["url"], track)
        elif not direct:
            responses = await asyncio.gather(*(_get(client, fmt.get("url") or "", headers) for fmt in formats))
            tracks = {
                track: rewrite_playlist(response.text, str(response.url), track)
                for track, response in zip(("video", "audio"), responses)
            }
        async def check_first_bytes(url, byte_range=""):
            request_headers = {**headers, "Range": byte_range} if byte_range else headers
            response = await _get(client, url, request_headers, stream=True)
            try:
                if byte_range and response.status_code != 206:
                    raise HTTPException(502, "YouTube did not return the requested media range.")
                if not await anext(response.aiter_bytes(), b""):
                    raise HTTPException(502, "YouTube returned an empty media response.")
            finally:
                await response.aclose()

        if direct:
            await check_first_bytes(direct, "bytes=0-0")
        else:
            # A valid playlist or segment index does not guarantee its media
            # can be fetched. Probe the first playable fragment of each track.
            await asyncio.gather(*(check_first_bytes(
                segments[0], ranges[track][1] if split else "",
            ) for track, (_, segments) in tracks.items()))
    return direct, split, headers, tracks, ranges


async def open_session(binary: str, video_id: str, owner: str, height: int = 1080, *, fresh: bool = False, avoid: str = "", strict: bool = False) -> dict:
    if not 144 <= height <= 2160:
        raise HTTPException(400, "Invalid playback quality.")
    if not VIDEO_ID.fullmatch(video_id):
        raise HTTPException(400, "Invalid YouTube video ID.")
    info, formats, prepared = await _stream_source((binary, video_id, height, True) if strict else (binary, video_id, height), fresh, avoid)
    direct, split, headers, tracks, ranges = prepared
    master = ["#EXTM3U", "#EXT-X-VERSION:7" if split else "#EXT-X-VERSION:3"]
    attributes = ["BANDWIDTH=6500000"]
    vcodec = str(formats[0].get("vcodec") or "")
    acodec = str(formats[-1].get("acodec") or "")
    if re.fullmatch(r"avc1\.[a-fA-F0-9]{6}", vcodec) and re.fullmatch(r"mp4a\.40\.\d+", acodec):
        attributes.append(f'CODECS="{vcodec},{acodec}"')
    if "audio" in tracks:
        master.append('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Original",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"')
        attributes.append('AUDIO="audio"')
    master.extend(["#EXT-X-STREAM-INF:" + ",".join(attributes), "video.m3u8", ""])
    now = time.monotonic()
    for token in tuple(_sessions):
        if _sessions[token].expires <= now:
            _sessions.pop(token, None)
    if len(_sessions) >= 48:
        _sessions.pop(next(iter(_sessions)))
    token = secrets.token_urlsafe(24)
    captions = caption_tracks(info)
    _sessions[token] = Session(owner, now + _TTL, "\n".join(master), tracks, headers,
                               tuple(url for _, url in captions), direct, ranges)
    return {
        "token": token, "kind": "file" if direct else "hls",
        "url": f"/api/v1/youtube/playback/{token}/" + ("file" if direct else "index.m3u8"),
        "background_audio_url": f"/api/v1/youtube/playback/{token}/audio.m3u8" if "audio" in tracks else None,
        "height": formats[0].get("height"),
        "source_id": _source_id(formats),
        "qualities": [formats[0]["height"]] if direct and formats[0].get("height") else sorted({
            fmt["height"] for fmt in info.get("formats") or []
            if isinstance(fmt.get("height"), int) and 144 <= fmt["height"] <= 2160
            and str(fmt.get("vcodec", "")).startswith("avc1")
            and (str(fmt.get("protocol", "")).startswith("m3u8") or fmt.get("protocol") == "https")
        }, reverse=True),
        "trickplay": storyboard(info, video_id),
        "title": info.get("title") or "", "channel": info.get("channel") or "",
        "channel_id": info.get("channel_id") or "", "duration": info.get("duration") or 0,
        "description": str(info.get("description") or "")[:6000],
        "views": info.get("view_count"), "upload_date": info.get("upload_date") or "",
        "published_at_estimate": info.get("timestamp"),
        "subtitles": [
            {**track, "index": index, "url": f"/api/v1/youtube/playback/{token}/captions/{index}.vtt"}
            for index, (track, _) in enumerate(captions)
        ],

    }


def session(token: str) -> Session:
    result = _sessions.get(token) if TOKEN.fullmatch(token) else None
    if not result or result.expires <= time.monotonic():
        _sessions.pop(token, None)
        raise HTTPException(404, "This YouTube playback session has ended.")
    return result


def close(token: str, owner: str):
    if (active := _sessions.get(token)) and active.owner == owner:
        _sessions.pop(token, None)


def track_data(active: Session, track: str) -> tuple[str, tuple[str, ...]]:
    if track not in active.tracks:
        raise HTTPException(404, "Unknown YouTube media track.")
    return active.tracks[track]


async def caption(token: str, index: int) -> Response:
    active = session(token)
    if not 0 <= index < len(active.captions):
        raise HTTPException(404, "Unknown YouTube caption track.")
    try:
        async with httpx.AsyncClient(timeout=10, trust_env=False, follow_redirects=False) as client:
            upstream = await _get(client, active.captions[index], active.headers, validate_url=caption_url)
    except httpx.HTTPError as exc:
        raise HTTPException(502, "Could not reach the YouTube caption source.") from exc
    if not upstream.content.removeprefix(b"\xef\xbb\xbf").startswith(b"WEBVTT"):
        raise HTTPException(502, "YouTube did not return a usable caption track.")
    return Response(upstream.content, media_type="text/vtt", headers=_CACHE_CONTROL)


async def segment(token: str, track: str, index: int, byte_range: str) -> StreamingResponse:
    active = session(token)
    if track == "file" and active.direct:
        url = active.direct
    else:
        _, segments = track_data(active, track)
        if not 0 <= index < len(segments):
            raise HTTPException(404, "Unknown YouTube video segment.")
        url = segments[index]
    headers = dict(active.headers)
    indexed = active.ranges.get(track)
    if indexed:
        headers["Range"] = indexed[index]
    elif re.fullmatch(r"bytes=\d*-\d*", byte_range):
        headers["Range"] = byte_range
    client = httpx.AsyncClient(timeout=20, trust_env=False, follow_redirects=False)
    try:
        upstream = await _get(client, url, headers, stream=True)
    except BaseException:
        await client.aclose()
        raise

    async def body():
        try:
            async for chunk in upstream.aiter_bytes(64 * 1024):
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    headers = {name: upstream.headers[name] for name in ("Content-Length", "Content-Range", "Accept-Ranges")
               if name in upstream.headers}
    if indexed:
        if upstream.status_code != 206:
            await upstream.aclose()
            await client.aclose()
            raise HTTPException(502, "YouTube did not return the requested video segment.")
        headers.pop("Content-Range", None)
        return StreamingResponse(body(), media_type=f"{track}/mp4",
                                 headers={**headers, **_CACHE_CONTROL})
    return StreamingResponse(body(), status_code=upstream.status_code, media_type={"audio": "audio/aac", "file": "video/mp4"}.get(track, "video/mp2t"),
                             headers={**headers, **_CACHE_CONTROL})
