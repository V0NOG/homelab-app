import asyncio

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.services import watch_together as rooms
from app.routers import watch_together as router

HOST = {"sub": "host", "jellyfin_id": "host-id", "name": "Host"}
GUEST = {"sub": "guest", "jellyfin_id": "guest-id", "name": "Guest"}
OTHER = {"sub": "other", "jellyfin_id": "other-id", "name": "Other"}
YOUTUBE = {"kind": "youtube", "id": "abcdefghijk", "title": "A video"}
MOVIE = {"kind": "library", "id": "a" * 32}


@pytest.fixture(autouse=True)
def clean_rooms():
    rooms._rooms.clear()
    yield
    rooms._rooms.clear()


def test_discover_join_everyone_controls_clock_and_leave(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(rooms.time, "monotonic", lambda: now[0])

    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        sid = s["id"]
        listed = rooms.discover(GUEST)[0]
        assert listed["hostName"] == "Host" and listed["members"] == 1
        assert "media" not in listed and "invite" not in listed
        with pytest.raises(HTTPException) as error:
            await rooms.state(sid, GUEST)
        assert error.value.status_code == 403
        s = await rooms.join(sid, GUEST)
        assert not s["isHost"] and len(s["members"]) == 2
        s = rooms.playback(sid, GUEST, revision=s["revision"], position=35, playing=True, rate=1.5)
        now[0] += 4
        s = await rooms.state(sid, HOST)
        assert s["position"] == 41
        s = rooms.playback(sid, HOST, revision=s["revision"], position=80, playing=False, rate=1)
        now[0] += 3
        assert (await rooms.state(sid, GUEST))["position"] == 80
        rooms.leave(sid, GUEST)
        assert len((await rooms.state(sid, HOST))["members"]) == 1
        with pytest.raises(HTTPException):
            rooms.playback(sid, GUEST, revision=s["revision"], position=0, playing=True, rate=1)
        rooms.leave(sid, HOST)
        assert not rooms.discover(OTHER)
        with pytest.raises(HTTPException) as error:
            await rooms.state(sid, HOST)
        assert error.value.status_code == 410
    asyncio.run(run())


def test_late_join_clock_and_stale_command_cannot_rewind_room():
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = rooms.playback(s["id"], HOST, revision=s["revision"], position=90, playing=True, rate=1)
        guest = await rooms.join(s["id"], GUEST)
        assert guest["position"] >= 90 and guest["playing"]
        with pytest.raises(HTTPException) as error:
            rooms.playback(s["id"], HOST, revision=s["revision"], position=0, playing=False, rate=1)
        assert error.value.status_code == 409
        assert (await rooms.state(s["id"], GUEST))["playing"]
    asyncio.run(run())


def test_library_permission_is_checked_for_each_join_and_selection(monkeypatch):
    calls = []

    async def item(path):
        calls.append(path)
        if "guest-id" in path:
            return None
        return {"Id": MOVIE["id"], "Type": "Movie", "Name": "Private movie"}
    monkeypatch.setattr(rooms.jellyfin, "_get", item)

    async def run():
        s = await rooms.create(HOST, MOVIE)
        assert "Private movie" not in str(rooms.discover(GUEST))
        with pytest.raises(HTTPException) as denied:
            await rooms.join(s["id"], GUEST)
        assert denied.value.status_code == 403
        assert len((await rooms.state(s["id"], HOST))["members"]) == 1
        s = await rooms.select(s["id"], HOST, YOUTUBE, s["revision"])
        s = await rooms.join(s["id"], GUEST)
        with pytest.raises(HTTPException):
            await rooms.select(s["id"], GUEST, MOVIE, s["revision"])
        assert (await rooms.state(s["id"], HOST))["media"]["kind"] == "youtube"
        assert any("guest-id" in p for p in calls)
    asyncio.run(run())


def test_tv_episode_selection_and_rejoining_preserve_member_identity(monkeypatch):
    async def item(path):
        return {"Id": MOVIE["id"], "Type": "Episode", "Name": "Episode 1"}
    monkeypatch.setattr(rooms.jellyfin, "_get", item)

    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = await rooms.join(s["id"], GUEST)
        member = s["members"][1]["id"]
        s = await rooms.join(s["id"], GUEST)
        assert s["members"][1]["id"] == member
        s = await rooms.select(s["id"], GUEST, MOVIE, s["revision"])
        assert s["media"]["title"] == "Episode 1" and s["playing"] and s["position"] < 1
    asyncio.run(run())


def test_long_poll_wakes_on_member_departure_and_host_end():
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = await rooms.join(s["id"], GUEST)
        waiting = asyncio.create_task(rooms.state(s["id"], HOST, s["revision"]))
        await asyncio.sleep(0)
        assert not waiting.done()
        rooms.leave(s["id"], GUEST)
        result = await asyncio.wait_for(waiting, 1)
        assert len(result["members"]) == 1
        s = await rooms.join(s["id"], GUEST)
        waiting = asyncio.create_task(rooms.state(s["id"], GUEST, s["revision"]))
        await asyncio.sleep(0)
        rooms.leave(s["id"], HOST)
        with pytest.raises(HTTPException) as ended:
            await asyncio.wait_for(waiting, 1)
        assert ended.value.status_code == 410
    asyncio.run(run())


def test_room_expiry_and_capacity_are_bounded(monkeypatch):
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        with pytest.raises(HTTPException) as duplicate:
            await rooms.create(HOST, YOUTUBE)
        assert duplicate.value.status_code == 409
        monkeypatch.setattr(rooms, "MAX_MEMBERS", 1)
        with pytest.raises(HTTPException):
            await rooms.join(s["id"], GUEST)
        monkeypatch.setattr(rooms, "MAX_ROOMS", 1)
        with pytest.raises(HTTPException) as full:
            await rooms.create(GUEST, YOUTUBE)
        assert full.value.status_code == 429
        rooms._rooms[s["id"]].touched -= rooms.TTL + 1
        assert not rooms.discover(GUEST)
    asyncio.run(run())


@pytest.mark.parametrize("media", [
    {"kind": "youtube", "id": "https://localhost"},
    {"kind": "library", "id": "../../etc/passwd"},
    {"kind": "url", "id": "https://example.com/video"},
])
def test_arbitrary_urls_and_paths_rejected(media):
    with pytest.raises(HTTPException):
        asyncio.run(rooms.create(HOST, media))


def test_routes_require_sign_in_and_validate_commands(monkeypatch):
    app = FastAPI()
    app.include_router(router.router, prefix="/rooms")
    client = TestClient(app)
    assert client.get('/rooms').status_code == 401
    monkeypatch.setattr(router, "require_auth", lambda req: HOST)
    response = client.post('/rooms', json=YOUTUBE)
    assert response.status_code == 200
    s = response.json()["session"]
    for data in [dict(position=-1, playing=True), dict(position=0, playing="true"), dict(position=0, playing=True, rate=3)]:
        res = client.post(f'/rooms/{s["id"]}/playback', json={"revision": s["revision"], **data})
        assert res.status_code in (400, 422)
    assert client.post('/rooms', json={**YOUTUBE, "url": "http://private"}).status_code == 422
    assert client.delete(f'/rooms/{s["id"]}').status_code == 200
