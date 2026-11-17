from __future__ import annotations

import asyncio
import csv
import io
import json

from fastapi import APIRouter, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, Response, StreamingResponse

from app.auth.deps import require_auth
from app.auth.jwt import verify_token
from app.auth.navidrome_store import get_credentials
from app.services.media import navidrome as nav
from app.services.music import jam, recommendations as recs

router = APIRouter()


def _body(data: object) -> dict:
    if not isinstance(data, dict):
        raise HTTPException(400, "JSON object required")
    return data


@router.get("")
async def discover(req: Request):
    return {"items": await jam.discover(require_auth(req))}


@router.get("/resume")
async def resume(req: Request):
    return {"session": await jam.resumable(require_auth(req))}


@router.post("")
async def create(req: Request):
    raw = await req.body()
    body = _body(json.loads(raw)) if raw else {}
    for option in ("autoplay", "crossfade"):
        if option in body and not isinstance(body[option], bool):
            raise HTTPException(400, f"{option} must be a boolean")
    session, invite = await jam.create(require_auth(req), autoplay=body.get("autoplay", False),
                                      crossfade=body.get("crossfade", False))
    return {"session": session, "invite": invite}


@router.post("/{session_id}/join")
async def join(req: Request, session_id: str):
    body = _body(await req.json())
    invite = str(body.get("invite") or "")
    if invite and not 20 <= len(invite) <= 100:
        raise HTTPException(400, "Invitation required")
    return {"session": await jam.join(session_id, require_auth(req), invite)}


@router.post("/{session_id}/admissions")
async def admissions(req: Request, session_id: str):
    body = _body(await req.json())
    if not isinstance(body.get("locked"), bool):
        raise HTTPException(400, "locked must be a boolean")
    return {"session": await jam.admissions(session_id, require_auth(req), body["locked"])}


@router.post("/{session_id}/remove-member")
async def remove_member(req: Request, session_id: str):
    body = _body(await req.json())
    return {"session": await jam.remove_member(session_id, require_auth(req), str(body.get("memberId") or ""))}


@router.get("/{session_id}")
async def detail(req: Request, session_id: str):
    return {"session": await jam.get(session_id, require_auth(req))}


@router.post("/{session_id}/listen")
async def listen(req: Request, session_id: str):
    body = _body(await req.json())
    return {"session": await jam.claim_listener(session_id, require_auth(req), str(body.get("deviceId") or ""), str(body.get("label") or "Device"), body.get("activate", True) is True)}


@router.post("/{session_id}/listener-state")
async def listener_state(req: Request, session_id: str):
    body = _body(await req.json())
    return {"session": await jam.listener_state(session_id, require_auth(req), str(body.get("deviceId") or ""), body)}


@router.post("/{session_id}/output")
async def output(req: Request, session_id: str):
    body = _body(await req.json())
    return {"session": await jam.select_output(session_id, require_auth(req), str(body.get("deviceId") or ""))}


@router.post("/{session_id}/listener-mode")
async def listener_mode(req: Request, session_id: str):
    body = _body(await req.json())
    if not isinstance(body.get("multiDevice"), bool):
        raise HTTPException(400, "multiDevice must be a boolean")
    return {"session": await jam.listener_mode(session_id, require_auth(req), str(body.get("deviceId") or ""), body["multiDevice"])}


@router.delete("/{session_id}")
async def leave(req: Request, session_id: str):
    await jam.leave(session_id, require_auth(req))
    return {"ok": True}


@router.post("/{session_id}/settings")
async def settings(req: Request, session_id: str):
    body = _body(await req.json())
    if not isinstance(body.get("allowGuestControls"), bool):
        raise HTTPException(400, "allowGuestControls must be a boolean")
    return {"session": await jam.settings(session_id, require_auth(req), body["allowGuestControls"])}


@router.post("/{session_id}/playback-option")
async def playback_option(req: Request, session_id: str):
    body = _body(await req.json())
    if not isinstance(body.get("enabled"), bool):
        raise HTTPException(400, "enabled must be a boolean")
    return {"session": await jam.playback_option(session_id, require_auth(req), str(body.get("option") or ""), body["enabled"])}


@router.post("/{session_id}/tracks")
async def add(req: Request, session_id: str):
    body = _body(await req.json())
    return {"session": await jam.add(session_id, require_auth(req),
                                     track_id=str(body.get("trackId") or "")[:128],
                                     artist=str(body.get("artist") or "")[:160],
                                     title=str(body.get("title") or "")[:200],
                                     artwork=str(body.get("artwork") or "")[:400],
                                     shared_playlist_id=str(body.get("sharedPlaylistId") or "")[:128], own_library=body.get("ownLibrary") is True)}


@router.post("/{session_id}/queue")
async def queue(req: Request, session_id: str):
    body = _body(await req.json())
    try:
        index = int(body.get("index") or 0)
    except (TypeError, ValueError, OverflowError):
        raise HTTPException(400, "Invalid queue position")
    return {"session": await jam.edit_queue(session_id, require_auth(req),
                                           str(body.get("action") or ""),
                                           str(body.get("entryId") or ""),
                                           index)}


@router.post("/{session_id}/playback")
async def playback(req: Request, session_id: str):
    body = _body(await req.json())
    if not isinstance(body.get("playing"), bool):
        raise HTTPException(400, "playing must be a boolean")
    try:
        position = float(body.get("position") or 0)
    except (TypeError, ValueError):
        raise HTTPException(400, "Invalid position")
    return {"session": await jam.playback(session_id, require_auth(req),
                                         str(body.get("entryId") or ""), body["playing"], position,
                                         expected_revision=body.get("expectedRevision"))}


@router.post("/{session_id}/advance")
async def advance(req: Request, session_id: str):
    body = _body(await req.json())
    return {"session": await jam.advance_finished(session_id, require_auth(req),
                                                  str(body.get("entryId") or ""), str(body.get("deviceId") or ""),
                                                  str(body.get("fadeTo") or ""))}


@router.post("/{session_id}/refresh")
async def refresh(req: Request, session_id: str):
    return {"session": await jam.resolve_pending(session_id, require_auth(req))}


@router.get("/{session_id}/recommendations")
async def recommendations(req: Request, session_id: str):
    claims = require_auth(req)
    session = await jam.get(session_id, claims)
    # Only participants contribute signals. Favourites are optional: recent
    # listening supplies seeds, and the public chart supplies a cold start.
    raw = jam._read(session_id)
    async def seeds(member: dict) -> list[str]:
        credentials = get_credentials(member["id"])
        stars = await nav.starred_tracks(20, user=credentials[0], password=credentials[1]) if credentials else []
        artists = [str(row.get("artist") or "") for row in stars]
        if not artists:
            artists = [str(row.get("artist") or "") for row in recs.listening_history(member["id"])[:15]]
        if not artists and credentials:
            artists = [str(row.get("artist") or "") for row in await nav.random_songs(12, user=credentials[0], password=credentials[1])]
        return list(dict.fromkeys(artist for artist in artists if artist))[:3]

    votes = await asyncio.gather(*(seeds(member) for member in raw["members"]), return_exceptions=True)
    artists = list(dict.fromkeys(artist for rows in votes if isinstance(rows, list) for artist in rows))[:8]
    provider = recs.provider()
    rows = await asyncio.gather(*(provider.get_recommended_tracks(artist, limit=5) for artist in artists), return_exceptions=True)
    candidates = [row for result in rows if isinstance(result, list) for row in result]
    if not candidates and hasattr(provider, "get_trending_tracks"):
        candidates = await provider.get_trending_tracks(24)
    seen = {recs.song_key(row["artist"], row["title"]) for row in session["queue"]}
    picks = []
    for row in candidates:
        artist, title = str(row.get("artist") or ""), str(row.get("track") or "")
        key = recs.song_key(artist, title)
        if not artist or not title or key in seen:
            continue
        seen.add(key)
        picks.append({"artist": artist, "title": title, "album": row.get("album") or "",
                      "artwork": row.get("artwork") or "", "reason": "Fits this group's listening" if artists else "Popular right now"})
        if len(picks) >= 16:
            break
    return {"items": picks}


@router.post("/{session_id}/acquire/{entry_id}")
async def acquire(req: Request, session_id: str, entry_id: str):
    claims = require_auth(req)
    entry = await jam.mark_requested(session_id, claims, entry_id, True)
    from app.routers import music
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["artist", "title", "album"])
    writer.writerow([entry["artist"], entry["title"], entry.get("album") or ""])
    file = UploadFile(filename="jam-song.csv", file=io.BytesIO(output.getvalue().encode("utf-8")))
    try:
        result = await music.upload_csv(req, file=file, playlist_name="Jam request",
                                        make_navidrome_playlist="false")
    except Exception:
        await jam.mark_requested(session_id, claims, entry_id, False)
        raise
    return {"queued": True, "result": json.loads(result.body) if isinstance(result, JSONResponse) else result}


@router.get("/{session_id}/stream/{entry_id}")
async def stream(req: Request, session_id: str, entry_id: str):
    auth = (req.headers.get("authorization") or "").removeprefix("Bearer ").strip()
    claims = verify_token(auth or req.cookies.get("hl_jam_token") or "")
    if not claims:
        raise HTTPException(401, "Sign in to listen")
    track_id, user, password = await jam.stream_access(session_id, claims, entry_id)
    result = await nav.open_track_stream(track_id, range_header=req.headers.get("range") or "",
                                         user=user, password=password)
    if not result:
        raise HTTPException(404, "Song is unavailable")
    client, upstream = result

    async def chunks():
        try:
            async for chunk in upstream.aiter_bytes(256 * 1024):
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    headers = {"Cache-Control": "no-store", "Accept-Ranges": upstream.headers.get("accept-ranges") or "bytes"}
    for name in ("content-length", "content-range"):
        if upstream.headers.get(name):
            headers[name.title()] = upstream.headers[name]
    return StreamingResponse(chunks(), status_code=upstream.status_code,
                             media_type=(upstream.headers.get("content-type") or "audio/mpeg").split(";", 1)[0],
                             headers=headers)


@router.get("/{session_id}/lyrics/{entry_id}")
async def lyrics(req: Request, session_id: str, entry_id: str):
    import httpx
    from app.services.music import lyrics as source_lyrics
    claims = require_auth(req)
    track_id, user, password = await jam.stream_access(session_id, claims, entry_id)
    session = jam._read(session_id)
    row = next(entry for entry in session["queue"] if entry["id"] == entry_id)
    try:
        async with asyncio.timeout(2):
            local = source_lyrics.library_lyrics(await nav.track_lyrics(track_id, user, password))
            if local["status"] != "missing":
                return local
    except (TimeoutError, ValueError):
        pass
    try:
        return await source_lyrics.lookup(row.get("artist", ""), row.get("title", ""), row.get("album", ""), float(row.get("duration") or 0))
    except (httpx.HTTPError, TimeoutError, ValueError) as error:
        raise HTTPException(503, "Lyrics are temporarily unavailable") from error


@router.get("/{session_id}/cover/{entry_id}")
async def cover(req: Request, session_id: str, entry_id: str, large: bool = False):
    auth = (req.headers.get("authorization") or "").removeprefix("Bearer ").strip()
    claims = verify_token(auth or req.cookies.get("hl_jam_token") or "")
    if not claims:
        raise HTTPException(401, "Sign in to view Jam artwork")
    track_id, user, password = await jam.stream_access(session_id, claims, entry_id)
    entry = next((row for row in jam._read(session_id)["queue"] if row["id"] == entry_id), None)
    if not entry:
        raise HTTPException(404, "Song is unavailable")
    from app.services.music import hires_art
    art = await hires_art.album_art(entry.get("artist") or "", entry.get("title") or "",
                                   entry.get("album") or "", "large" if large else "small", wait=3)
    if not art:
        for cover_id in dict.fromkeys(filter(None, (entry.get("coverArt"), track_id))):
            art = await nav.cover_art(cover_id, user=user, password=password)
            if art:
                break
    if not art:
        raise HTTPException(404, "Cover art unavailable")
    data, content_type = art
    return Response(content=data, media_type=content_type, headers={"Cache-Control": "private, max-age=300"})
