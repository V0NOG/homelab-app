from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest

from app.services import youtube_account as account


@pytest.fixture
def oauth(tmp_path, monkeypatch):
    config = SimpleNamespace(
        app_user_data_dir=tmp_path,
        youtube_oauth_client_id="test-client",
        youtube_oauth_client_secret="test-secret",
        youtube_oauth_redirect_uri="https://pimedia.example/api/v1/youtube/account/callback",
    )
    monkeypatch.setattr(account, "get_settings", lambda: config)
    return config


def test_oauth_state_requires_the_initiating_browser_and_can_only_be_used_once(oauth):
    url, browser = account.start("jellyfin:one", oauth)
    query = parse_qs(urlsplit(url).query)
    assert query["scope"] == [account.SCOPE]
    assert query["code_challenge_method"] == ["S256"]
    state = query["state"][0]
    assert account.consume(state, "another browser") is None
    user, verifier = account.consume(state, browser)
    assert user == "jellyfin:one"
    assert verifier and verifier != query["code_challenge"][0]
    assert account.consume(state, browser) is None


def test_account_storage_is_per_pimedia_user(oauth):
    one = account.user_key({"jellyfin_id": "one", "sub": "Demo"})
    two = account.user_key({"jellyfin_id": "two", "sub": "Demo"})
    with account.database() as db:
        db.execute("INSERT INTO connections VALUES (?,?)", (one, "example-one"))
        db.execute("INSERT INTO connections VALUES (?,?)", (two, "example-two"))
    assert account.refresh_token(one) == "example-one"
    assert account.refresh_token(two) == "example-two"
    assert account.refresh_token("unknown") == ""


@pytest.mark.asyncio
async def test_feed_reads_linked_subscriptions_and_sorts_public_uploads(oauth, monkeypatch):
    user = "jellyfin:fixture"
    with account.database() as db:
        db.execute("INSERT INTO connections VALUES (?,?)", (user, "example-refresh"))
    calls = []

    async def exchange(client, config, fields):
        assert fields["refresh_token"] == "example-refresh"
        return {"access_token": "example-access"}

    async def get(client, resource, access, **params):
        assert access == "example-access"
        calls.append(resource)
        if resource == "subscriptions":
            assert params["mine"] == "true"
            page = params.get("pageToken")
            return {"items": [{"snippet": {"title": "Fixture", "resourceId": {"channelId": "two" if page else "one"}}}],
                    **({} if page else {"nextPageToken": "next"})}
        if resource == "channels":
            assert params["id"] == "one,two"
            return {"items": [{"contentDetails": {"relatedPlaylists": {"uploads": "fixture-uploads"}}}]}
        assert params["playlistId"] == "fixture-uploads"
        return {"items": [
            {"snippet": {"resourceId": {"videoId": "dQw4w9WgXcQ"}, "title": "Older", "publishedAt": "2026-11-10"}},
            {"snippet": {"resourceId": {"videoId": "M7lc1UVf-VE"}, "title": "Newer", "publishedAt": "2026-11-11"}},
            {"snippet": {"resourceId": {"videoId": "bad"}, "title": "Invalid"}},
        ]}

    monkeypatch.setattr(account, "exchange", exchange)
    monkeypatch.setattr(account, "youtube_get", get)
    monkeypatch.setattr(account, "_feed_cache", {})
    result = await account.feed(user, oauth)
    assert [row["id"] for row in result["channels"]] == ["one", "two"]
    assert [row["title"] for row in result["items"]] == ["Newer", "Older"]
    assert await account.feed(user, oauth) == result
    assert await account.feed(user, oauth, refresh=True) == result
    expected = ["subscriptions", "subscriptions", "channels", "playlistItems"]
    assert calls == expected
    expires, cached = account._feed_cache[(user, False)]
    account._feed_cache[(user, False)] = (expires - account._FEED_REFRESH_INTERVAL - 1, cached)
    assert await account.feed(user, oauth, refresh=True) == result
    assert calls == expected * 2


def test_callback_only_links_the_browser_that_started_google_sign_in(oauth, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.routers import youtube

    app = FastAPI()
    app.include_router(youtube.router, prefix="/api/v1/youtube")
    origin = "https://pimedia.example"
    monkeypatch.setattr(youtube, "require_auth", lambda request: {"jellyfin_id": "initiator"})
    connections = []

    async def connect(user, verifier, code, config):
        connections.append((user, code))

    monkeypatch.setattr(account, "connect", connect)
    with TestClient(app, base_url=origin) as browser, TestClient(app, base_url=origin) as other:
        assert browser.post("/api/v1/youtube/account/connect", headers={"Origin": "https://other.example"}).status_code == 400
        started = browser.post("/api/v1/youtube/account/connect", headers={"Origin": origin})
        assert started.status_code == 200
        state = parse_qs(urlsplit(started.json()["url"]).query)["state"][0]
        callback = "/api/v1/youtube/account/callback"
        params = {"state": state, "code": "fixture-code"}
        assert "not completed" in other.get(callback, params=params).text
        assert "YouTube connected" in browser.get(callback, params=params).text
        assert "not completed" in browser.get(callback, params=params).text
    assert connections == [("jellyfin:initiator", "fixture-code")]


def test_public_discovery_and_uploads_need_only_a_pimedia_session(monkeypatch):
    from collections import OrderedDict
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.routers import youtube

    app = FastAPI()
    app.include_router(youtube.router, prefix="/api/v1/youtube")
    monkeypatch.setattr(youtube, "require_auth", lambda request: {"sub": "fixture"})
    monkeypatch.setattr(youtube, "_YT_PUBLIC_CACHE", OrderedDict())
    monkeypatch.setattr(account, "settings", lambda: None)
    channel_id = "UCabcdefghijklmnopqrstuv"
    item = {"id": "dQw4w9WgXcQ", "channel_id": channel_id}
    targets = []

    async def public_upload_page(target, limit, *, start=1):
        assert limit == 12
        targets.append((target, start))
        if target.endswith("/videos") and start == 1:
            return [{"id": f"fixture{i:04}", "channel_id": channel_id} for i in range(limit - 1)], True
        return [item], False

    monkeypatch.setattr(youtube, "_public_upload_page", public_upload_page)
    with TestClient(app) as client:
        discover = "/api/v1/youtube/discover?topic=featured"
        assert client.get(discover).json() == {"items": [item]}
        assert client.get(discover).json() == {"items": [item]}
        assert client.get(discover + "&refresh=true").json() == {"items": [item]}
        discover_key = "ytsearch12:short documentary films"
        expires, cached = youtube._YT_PUBLIC_CACHE[discover_key]
        youtube._YT_PUBLIC_CACHE[discover_key] = (expires - youtube._YT_PUBLIC_REFRESH_INTERVAL - 1, cached)
        assert client.get(discover + "&refresh=true").json() == {"items": [item]}
        candidates = "/api/v1/youtube/recommendation-candidates"
        assert client.get(candidates, params={"q": " short documentary films "}).json() == {"items": [item]}
        assert client.get(candidates, params={"q": "   "}).status_code == 400
        assert client.get(candidates, params={"q": "x" * 161}).status_code == 422
        assert client.get("/api/v1/youtube/discover?topic=unknown").status_code == 400
        uploads = f"/api/v1/youtube/channels/{channel_id}/uploads"
        first = client.get(uploads).json()
        assert len(first["items"]) == 11
        assert first["next_page"] == 2
        for _ in range(2):
            assert client.get(f"{uploads}?page=2").json() == {"items": [item]}
        assert client.get(f"{uploads}?page=0").status_code == 422
        assert client.get("/api/v1/youtube/channels/invalid/uploads").status_code == 400
    channel_url = f"https://www.youtube.com/channel/{channel_id}/videos"
    assert targets == [(discover_key, 1), (discover_key, 1), (channel_url, 1), (channel_url, 13)]


def test_channel_search_matches_a_misspelled_name_and_keeps_unrelated_channels_out():
    from app.routers.youtube import _channel_matches

    owner = "UCmGSJVG3mCRXVOP4yZrU1Dw"
    rows = [
        {"channel_id": owner, "channel": "Johnny Harris", "channel_handle": "@johnnyharris"},
        {"channel_id": "UCabcdefghijklmnopqrstuv", "channel": "Independent Films"},
    ]
    assert _channel_matches("johny harris", rows) == [
        {"id": owner, "title": "Johnny Harris", "handle": "@johnnyharris"},
    ]
    assert _channel_matches("a documentary about railways", rows) == []


@pytest.mark.asyncio
async def test_public_comments_are_bounded_and_keep_only_display_fields(monkeypatch):
    from app.routers import youtube

    async def catalog(target, limit, *, comments=False):
        assert target.endswith("watch?v=dQw4w9WgXcQ")
        assert limit == 12 and comments
        return {"comments": [
            {"author": "Viewer", "text": "Example", "author_thumbnail": "https://other.example/avatar",
             "author_id": "not-returned", "like_count": 3}
        ] * 20}

    monkeypatch.setattr(youtube, "_public_catalog", catalog)
    result = await youtube._video_comments("dQw4w9WgXcQ")
    assert len(result["items"]) == 12
    assert result["items"][0] == {"author": "Viewer", "text": "Example", "avatar": "", "likes": 3, "date": ""}


def test_pimedia_profile_sync_isolated_and_legacy_import_is_idempotent(oauth, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.routers import youtube

    app = FastAPI()
    app.include_router(youtube.router)
    monkeypatch.setattr(youtube, "require_auth", lambda request: {"jellyfin_id": request.headers["x-test-user"]})
    desktop = {"x-test-user": "viewer-one"}
    phone = {"x-test-user": "viewer-one"}
    other = {"x-test-user": "viewer-two"}
    channel = {"id": "UCabcdefghijklmnopqrstuv", "title": "Space Club"}
    second = {"id": "UCbbcdefghijklmnopqrstuv", "title": "Another creator"}
    video = {"id": "dQw4w9WgXcQ", "title": "Fixture video", "position": 81}
    with TestClient(app) as client:
        def change(headers, kind, **payload):
            response = client.post("/profile", headers=headers, json={"kind": kind, **payload})
            assert response.status_code == 200, response.text
            return response.json()

        change(desktop, "import", legacy={"follows": [channel], "history": [video], "theater": True})
        change(desktop, "follow", channel=second)
        change(phone, "watch", video={**video, "position": 122})
        state = client.get("/profile", headers=desktop)
        assert state.headers["cache-control"] == "no-store"
        assert [row["id"] for row in state.json()["follows"]] == [second["id"], channel["id"]]
        assert state.json()["history"][0]["position"] == 122
        assert state.json()["theater"] is True
        interest = {"action": "search", "title": "CNC machining"}
        change(desktop, "interest", interest=interest)
        change(phone, "interest", interest=interest)
        assert client.get("/profile", headers=desktop).json()["interests"] == [
            {**interest, "channel_id": "", "count": 2},
        ]
        assert client.get("/profile", headers=other).json() == {"follows": [], "history": [], "theater": None, "interests": [], "dismissed": []}
        change(desktop, "dismiss", dismissed_video=video["id"])
        change(phone, "dismiss", dismissed_video=video["id"])
        assert client.get("/profile", headers=phone).json()["dismissed"] == [video["id"]]
        assert client.get("/profile", headers=other).json()["dismissed"] == []
        change(phone, "unfollow", channel=channel)
        change(phone, "clear-history")
        state = change(desktop, "import", legacy={"follows": [channel], "history": [video], "theater": False})
        assert state == {"follows": [second], "history": [], "theater": True, "interests": [], "dismissed": [video["id"]]}


@pytest.mark.asyncio
async def test_public_youtube_pages_filter_members_only_and_keep_pagination(monkeypatch):
    from app.routers import youtube

    async def catalog(*args, **kwargs):
        return {"entries": [
            {"id": "aaaaaaaaaaa", "title": "Members", "availability": "subscriber_only"},
            {"id": "bbbbbbbbbbb", "title": "Public"},
        ]}

    monkeypatch.setattr(youtube, "_public_catalog", catalog)
    items, has_more = await youtube._public_upload_page("test", 2)
    assert [row["id"] for row in items] == ["bbbbbbbbbbb"]
    assert has_more


@pytest.mark.asyncio
async def test_search_recovers_uploader_fields_and_ranks_a_short_misspelling(monkeypatch):
    from app.routers import youtube

    channel_id = "UCabcdefghijklmnopqrstuv"
    calls = []

    async def catalog(target, *args, **kwargs):
        calls.append(target)
        return {"entries": [
            {"id": video, "title": "An upload", "channel": "YouTube", "uploader": "MKBHD",
             "channel_url": f"https://www.youtube.com/channel/{channel_id}", "uploader_id": "@mkbhd"}
            for video in ("aaaaaaaaaaa", "bbbbbbbbbbb")
        ]}

    monkeypatch.setattr(youtube, "_public_catalog", catalog)
    monkeypatch.setattr(youtube, "require_auth", lambda _: {})
    monkeypatch.setattr(youtube, "_YT_PUBLIC_CACHE", youtube.OrderedDict())
    result = await youtube.youtube_search(None, "MKHBD")
    assert result["channels"] == [{"id": channel_id, "title": "MKBHD", "handle": "@mkbhd"}]
    assert result["items"][0]["channel"] == "MKBHD"
    assert await youtube.youtube_search(None, "  mkhbd  ") == result
    assert calls == ["ytsearch18:MKHBD"]
