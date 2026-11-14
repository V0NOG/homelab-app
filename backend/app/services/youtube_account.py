"""Read-only Google authorization and recent uploads from subscribed channels."""
import asyncio
import base64
import hashlib
import os
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from urllib.parse import urlencode, urlsplit

import httpx
from fastapi import HTTPException

from app.config import get_settings

GOOGLE_TOKEN = "https://oauth2.googleapis.com/token"
DATA_API = "https://www.googleapis.com/youtube/v3"
CALLBACK = "/api/v1/youtube/account/callback"
SCOPE = "https://www.googleapis.com/auth/youtube.readonly"
COOKIE = "pimedia_yt_oauth"
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
_feed_cache: dict[tuple[str, bool], tuple[float, dict]] = {}
_FEED_TTL = 900
_FEED_REFRESH_INTERVAL = 60
_feed_locks = [asyncio.Lock() for _ in range(16)]


def settings():
    config = get_settings()
    try:
        redirect = urlsplit(config.youtube_oauth_redirect_uri)
    except ValueError:
        return None
    secure = redirect.scheme == "https" or (redirect.scheme == "http" and redirect.hostname == "localhost")
    if (config.youtube_oauth_client_id and config.youtube_oauth_client_secret and secure
            and redirect.hostname and not redirect.username and redirect.path == CALLBACK
            and not redirect.query and not redirect.fragment):
        return config
    return None


def user_key(claims: dict) -> str:
    if claims.get("jellyfin_id"):
        return "jellyfin:" + str(claims["jellyfin_id"])
    if claims.get("sub"):
        return "user:" + str(claims["sub"]).casefold()
    raise HTTPException(401, "Sign in to PiMedia first.")


@contextmanager
def database():
    folder = get_settings().app_user_data_dir / "_system"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "youtube-accounts.sqlite3"
    os.close(os.open(path, os.O_CREAT | os.O_WRONLY, 0o600))
    with closing(sqlite3.connect(path, timeout=3)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS connections (user TEXT PRIMARY KEY, refresh TEXT NOT NULL)")
        db.execute("""CREATE TABLE IF NOT EXISTS pending (
            state TEXT PRIMARY KEY, user TEXT, browser TEXT, verifier TEXT, expires INTEGER)""")
        yield db


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def start(user: str, config) -> tuple[str, str]:
    state, browser, verifier = (secrets.token_urlsafe(32) for _ in range(3))
    with database() as db:
        db.execute("DELETE FROM pending WHERE expires < ? OR user = ?", (time.time(), user))
        db.execute("INSERT INTO pending VALUES (?,?,?,?,?)",
                   (digest(state), user, digest(browser), verifier, int(time.time()) + 600))
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    query = urlencode({
        "client_id": config.youtube_oauth_client_id, "redirect_uri": config.youtube_oauth_redirect_uri,
        "response_type": "code", "scope": SCOPE, "state": state, "access_type": "offline",
        "prompt": "consent select_account", "code_challenge": challenge, "code_challenge_method": "S256",
    })
    return "https://accounts.google.com/o/oauth2/v2/auth?" + query, browser


def consume(state: str, browser: str) -> tuple[str, str] | None:
    if not state or not browser:
        return None
    with database() as db:
        return db.execute(
            "DELETE FROM pending WHERE state=? AND browser=? AND expires>=? RETURNING user, verifier",
            (digest(state), digest(browser), int(time.time())),
        ).fetchone()


def refresh_token(user: str) -> str:
    with database() as db:
        row = db.execute("SELECT refresh FROM connections WHERE user=?", (user,)).fetchone()
    return row[0] if row else ""


async def exchange(client, config, fields: dict) -> dict:
    response = await client.post(GOOGLE_TOKEN, data={
        "client_id": config.youtube_oauth_client_id,
        "client_secret": config.youtube_oauth_client_secret,
        **fields,
    })
    if response.status_code >= 400:
        detail = response.json().get("error") if response.headers.get("content-type", "").startswith("application/json") else None
        if detail == "invalid_grant" and fields.get("grant_type") == "refresh_token":
            raise HTTPException(409, "Reconnect your YouTube account.")
        raise HTTPException(502, "Google could not authorize YouTube.")
    return response.json()


async def connect(user: str, verifier: str, code: str, config):
    async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
        token = await exchange(client, config, {
            "code": code, "grant_type": "authorization_code", "code_verifier": verifier,
            "redirect_uri": config.youtube_oauth_redirect_uri,
        })
    refresh = token.get("refresh_token")
    if not refresh or SCOPE not in token.get("scope", "").split():
        raise HTTPException(400, "Allow read-only YouTube access to connect your account.")
    with database() as db:
        db.execute("INSERT OR REPLACE INTO connections VALUES (?,?)", (user, refresh))
    for channels_only in (False, True):
        _feed_cache.pop((user, channels_only), None)


async def disconnect(user: str):
    with database() as db:
        row = db.execute("DELETE FROM connections WHERE user=? RETURNING refresh", (user,)).fetchone()
        db.execute("DELETE FROM pending WHERE user=?", (user,))
    for channels_only in (False, True):
        _feed_cache.pop((user, channels_only), None)
    if row:
        try:
            async with httpx.AsyncClient(timeout=6, trust_env=False) as client:
                await client.post("https://oauth2.googleapis.com/revoke", data={"token": row[0]})
        except httpx.HTTPError:
            pass


async def youtube_get(client, resource: str, access: str, **params) -> dict:
    response = await client.get(f"{DATA_API}/{resource}", params=params,
                                headers={"Authorization": f"Bearer {access}"})
    if response.status_code >= 400:
        raise HTTPException(502, "YouTube could not load your subscriptions. Try again later.")
    return response.json()


def channel_rows(data: dict) -> list[dict]:
    return [
        {"id": snippet["resourceId"]["channelId"], "title": snippet.get("title") or "YouTube channel"}
        for row in data.get("items", []) if (snippet := row.get("snippet", {}))
        and snippet.get("resourceId", {}).get("channelId")
    ]


async def feed(user: str, config, *, refresh: bool = False, channels_only: bool = False) -> dict:
    cache_key = (user, channels_only)
    async with _feed_locks[hash(user) % len(_feed_locks)]:
        cached = _feed_cache.get(cache_key)
        if cached and time.monotonic() < cached[0] - (_FEED_TTL - _FEED_REFRESH_INTERVAL if refresh else 0):
            return cached[1]
        refresh = refresh_token(user)
        if not refresh:
            raise HTTPException(409, "Connect your YouTube account.")
        async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
            access = (await exchange(client, config, {"grant_type": "refresh_token", "refresh_token": refresh}))["access_token"]
            channels = []
            token = ""
            for _ in range(20):
                page = await youtube_get(client, "subscriptions", access, part="snippet", mine="true",
                                         maxResults=50, **({"pageToken": token} if token else {}))
                channels.extend(channel_rows(page))
                token = page.get("nextPageToken")
                if not token:
                    break
            # Resolve uploads playlists in one quota unit, then fetch with
            # bounded concurrency and cache the results per PiMedia account.
            limit = 40
            videos = []
            if channels and not channels_only:
                details = await youtube_get(client, "channels", access, part="contentDetails",
                                            id=",".join(row["id"] for row in channels[:limit]))
                slots = asyncio.Semaphore(8)

                async def uploads(row):
                    playlist = row.get("contentDetails", {}).get("relatedPlaylists", {}).get("uploads")
                    if not playlist:
                        return []
                    async with slots:
                        page = await youtube_get(client, "playlistItems", access, part="snippet",
                                                 playlistId=playlist, maxResults=4)
                    return [
                        {"id": video_id, "title": info.get("title") or "YouTube video",
                         "channel": info.get("videoOwnerChannelTitle") or info.get("channelTitle", ""),
                         "channel_id": info.get("videoOwnerChannelId") or info.get("channelId", ""),
                         "published_at": info.get("publishedAt", "")}
                        for item in page.get("items", []) if (info := item.get("snippet", {}))
                        and (video_id := info.get("resourceId", {}).get("videoId", ""))
                        and VIDEO_ID.fullmatch(video_id) and info.get("title") not in {"Deleted video", "Private video"}
                    ]

                batches = await asyncio.gather(*(uploads(row) for row in details.get("items", [])), return_exceptions=True)
                if batches and all(isinstance(batch, Exception) for batch in batches):
                    raise HTTPException(502, "YouTube could not load recent uploads.")
                videos = [video for batch in batches if isinstance(batch, list) for video in batch]
            result = {"channels": channels, "items": sorted(videos, key=lambda video: video["published_at"], reverse=True)[:36],
                      "feed_channel_limit": limit}
        # A disconnect or a new link can happen while Google is responding.
        if refresh_token(user) != refresh:
            raise HTTPException(409, "The YouTube connection changed. Refresh to continue.")
        if len(_feed_cache) >= 128:
            _feed_cache.pop(next(iter(_feed_cache)), None)
        _feed_cache[cache_key] = (time.monotonic() + _FEED_TTL, result)
        return result
