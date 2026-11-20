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
        assert s['phase'] == 'buffering'
        for viewer in (HOST, GUEST):
            s = rooms.report(sid, viewer, generation=s['syncGeneration'], ready=True, position=35,
                             buffer_ahead=90, duration=200, rtt=200)
        assert s['phase'] == 'scheduled' and s['position'] == 35
        now[0] = s['clockAt'] + 4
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
        assert guest["position"] >= 90 and guest["intentPlaying"] and guest["phase"] == "buffering"
        with pytest.raises(HTTPException) as error:
            rooms.playback(s["id"], HOST, revision=s["revision"], position=0, playing=False, rate=1)
        assert error.value.status_code == 409
        assert (await rooms.state(s["id"], GUEST))["intentPlaying"]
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
        assert s["media"]["title"] == "Episode 1" and s["intentPlaying"] and s["position"] < 1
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
    assert client.get('/rooms/clock').status_code == 401
    assert client.post('/rooms/unknown/readiness', json=dict(generation=1, ready=True, position=0, buffer_ahead=90, duration=120, rtt=100)).status_code == 401
    assert client.delete('/rooms/unknown/members/anyone').status_code == 401
    monkeypatch.setattr(router, "require_auth", lambda req: HOST)
    response = client.post('/rooms', json=YOUTUBE)
    assert response.status_code == 200
    s = response.json()["session"]
    for data in [dict(position=-1, playing=True), dict(position=0, playing="true"), dict(position=0, playing=True, rate=3)]:
        res = client.post(f'/rooms/{s["id"]}/playback', json={"revision": s["revision"], **data})
        assert res.status_code in (400, 422)
    assert client.post('/rooms', json={**YOUTUBE, "url": "http://private"}).status_code == 422
    report = dict(generation=s['syncGeneration'], ready=True, position=0, buffer_ahead=90, duration=120, rtt=100)
    assert client.post(f'/rooms/{s["id"]}/readiness', json=report).status_code == 200
    for change in ({'ready': 'true'}, {'buffer_ahead': -1}, {'rtt': 30001}, {'position': 'NaN'}, {'generation': True}):
        assert client.post(f'/rooms/{s["id"]}/readiness', json={**report, **change}).status_code == 422
    assert isinstance(client.get('/rooms/clock').json()['serverTime'], float)
    assert client.delete(f'/rooms/{s["id"]}').status_code == 200


def test_buffering_freezes_clock_until_everyone_ready_and_stale_reports_cannot_release(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(rooms.time, "monotonic", lambda: now[0])
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = await rooms.join(s['id'], GUEST)
        s = rooms.playback(s['id'], HOST, revision=s['revision'], position=20, playing=True, rate=1)
        def ready(viewer, state, yes=True, ahead=90, generation=None):
            return rooms.report(s['id'], viewer, generation=generation or state['syncGeneration'], ready=yes,
                                position=state['position'], buffer_ahead=ahead, duration=120, rtt=800)
        s = ready(HOST, s)
        now[0] += 6
        s = await rooms.state(s['id'], HOST)
        assert s['position'] == 20 and s['phase'] == 'buffering'
        s = ready(GUEST, s, ahead=4)
        assert s['phase'] == 'buffering'
        s = ready(GUEST, s)
        assert s['phase'] == 'scheduled' and s['clockAt'] >= now[0] + 1.9
        old_generation = s['syncGeneration']
        now[0] = s['clockAt'] + 1
        s = await rooms.state(s['id'], HOST)
        assert s['position'] == 21
        s = ready(GUEST, s, False)
        frozen = s['position']
        assert s['phase'] == 'buffering'
        now[0] += 25
        s = ready(HOST, s, generation=old_generation)
        assert s['position'] == frozen and s['phase'] == 'buffering'
        s = ready(GUEST, s)
        assert s['phase'] == 'buffering'
        s = ready(HOST, s)
        assert s['phase'] == 'scheduled'
        # A real pause always wins over subsequent ready reports.
        s = rooms.playback(s['id'], GUEST, revision=s['revision'], position=frozen, playing=False, rate=1,
                           transport_revision=s['transportRevision'])
        s = ready(HOST, s); s = ready(GUEST, s)
        assert s['phase'] == 'paused' and not s['playing']
    asyncio.run(run())


def test_readiness_does_not_invalidate_user_commands_and_lost_connections_pause(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(rooms.time, "monotonic", lambda: now[0])
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        original_revision, transport = s['revision'], s['transportRevision']
        s = rooms.report(s['id'], HOST, generation=s['syncGeneration'], ready=True, position=0,
                         buffer_ahead=90, duration=120, rtt=400)
        assert s['revision'] != original_revision
        s = rooms.playback(s['id'], HOST, revision=original_revision, transport_revision=transport,
                           position=5, playing=True, rate=1)
        s = rooms.report(s['id'], HOST, generation=s['syncGeneration'], ready=True, position=5,
                         buffer_ahead=90, duration=120, rtt=400)
        assert s['phase'] == 'scheduled'
        now[0] += 13
        s = await rooms.state(s['id'], HOST)
        assert s['phase'] == 'buffering'
        with pytest.raises(HTTPException) as stale:
            rooms.playback(s['id'], HOST, revision=s['revision'], transport_revision=transport,
                           position=0, playing=False, rate=1)
        assert stale.value.status_code == 409
    asyncio.run(run())


def test_only_host_can_remove_a_missing_viewer():
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = await rooms.join(s['id'], GUEST)
        guest = s['members'][1]['id']
        with pytest.raises(HTTPException): rooms.remove(s['id'], GUEST, guest)
        s = rooms.remove(s['id'], HOST, guest)
        assert len(s['members']) == 1
        with pytest.raises(HTTPException): await rooms.state(s['id'], GUEST)
    asyncio.run(run())


def test_near_end_readiness_requires_only_the_remaining_video():
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = rooms.playback(s['id'], HOST, revision=s['revision'], position=119.8, playing=True, rate=1)
        def report(ahead):
            return rooms.report(s['id'], HOST, generation=s['syncGeneration'], ready=True,
                                position=119.8, buffer_ahead=ahead, duration=120, rtt=100)
        assert report(.05)['phase'] == 'buffering'
        assert report(.2)['phase'] == 'scheduled'
    asyncio.run(run())


def test_rebuffer_increases_reserve_without_changing_quality(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(rooms.time, 'monotonic', lambda: now[0])
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        assert s['bufferTarget'] == 6
        s = rooms.playback(s['id'], HOST, revision=s['revision'], position=0, playing=True, rate=1)
        for target in (6, 12, 18, 20):
            assert s['bufferTarget'] == target
            s = rooms.report(s['id'], HOST, generation=s['syncGeneration'], ready=True,
                             position=s['position'], buffer_ahead=target-1, duration=500, rtt=100)
            assert s['phase'] == 'buffering'
            s = rooms.report(s['id'], HOST, generation=s['syncGeneration'], ready=True,
                             position=s['position'], buffer_ahead=target+1, duration=500, rtt=100)
            now[0] = s['clockAt'] + 10
            s = rooms.report(s['id'], HOST, generation=s['syncGeneration'], ready=False,
                             position=s['position'], buffer_ahead=0, duration=500, rtt=100)
        s = await rooms.select(s['id'], HOST, YOUTUBE, s['revision'])
        assert s['bufferTarget'] == 6
    asyncio.run(run())


def test_browser_preload_ceiling_does_not_bypass_actual_readiness():
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = rooms.playback(s['id'], HOST, revision=s['revision'], position=0, playing=True, rate=1)
        def report(ahead, ready=True):
            return rooms.report(s['id'], HOST, generation=s['syncGeneration'], ready=ready,
                                position=0, buffer_ahead=ahead, duration=100, rtt=100, buffer_limit=3)
        assert report(2)['phase']=='buffering'
        assert report(3,False)['phase']=='buffering'
        assert report(3)['phase']=='scheduled'
    asyncio.run(run())


def test_slow_preparation_uses_short_reserve_then_requires_explicit_retry(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(rooms.time, 'monotonic', lambda: now[0])
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = await rooms.join(s['id'], GUEST)
        def play(s):
            return rooms.playback(s['id'], HOST, revision=s['revision'], position=0, playing=True, rate=1)
        def report(s, user, ready=True, ahead=2, rtt=100):
            return rooms.report(s['id'], user, generation=s['syncGeneration'], ready=ready,
                                position=0, buffer_ahead=ahead, duration=120, rtt=rtt)
        s = play(s)
        assert report(s, HOST)['phase'] == 'buffering'
        now[0] += 15
        s = report(s, HOST)
        assert s['bufferTarget'] == 2 and s['phase'] == 'buffering'
        assert report(s, GUEST, False)['phase'] == 'buffering'
        s = report(s, GUEST)
        assert s['phase'] == 'scheduled' and s['clockAt'] <= 130
        assert s['bufferTarget'] == 2
        s = play(s)
        now[0] += 30
        s = report(s, HOST, ahead=90)
        assert s['phase'] == 'paused' and s['prepareTimedOut']
        s = report(s, GUEST, ahead=90)
        assert not s['intentPlaying'] and s['prepareTimedOut']
        s = play(s)
        assert not s['prepareTimedOut'] and s['prepareStarted'] == now[0]
        s = report(s, HOST, ahead=90)
        s = report(s, GUEST, ahead=90)
        assert s['phase'] == 'scheduled'
    asyncio.run(run())


def test_scheduled_start_must_fit_the_thirty_second_budget(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(rooms.time, 'monotonic', lambda: now[0])
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = rooms.playback(s['id'], HOST, revision=s['revision'], position=0, playing=True, rate=1)
        now[0] += 29
        s = rooms.report(s['id'], HOST, generation=s['syncGeneration'], ready=True,
                         position=0, buffer_ahead=90, duration=120, rtt=2500)
        assert s['phase'] == 'buffering'
        now[0] += 1
        s = await rooms.state(s['id'], HOST)
        assert s['prepareTimedOut'] and s['phase'] == 'paused'
    asyncio.run(run())


def test_interrupted_countdown_keeps_original_deadline(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(rooms.time, 'monotonic', lambda: now[0])
    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = rooms.playback(s['id'], HOST, revision=s['revision'], position=0, playing=True, rate=1)
        for offset in (5, 10, 15, 20, 25):
            now[0] = 100 + offset
            s = rooms.report(s['id'], HOST, generation=s['syncGeneration'], ready=True,
                             position=0, buffer_ahead=90, duration=120, rtt=100)
            assert s['phase'] == 'scheduled'
            s = rooms.report(s['id'], HOST, generation=s['syncGeneration'], ready=False,
                             position=0, buffer_ahead=0, duration=120, rtt=100)
            assert s['phase'] == 'buffering' and s['prepareStarted'] == 100
        now[0] = 130
        s = await rooms.state(s['id'], HOST)
        assert s['phase'] == 'paused' and s['prepareTimedOut']
    asyncio.run(run())


def test_repeated_buffering_stops_auto_restart_until_a_viewer_retries(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(rooms.time, "monotonic", lambda: now[0])

    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = await rooms.join(s['id'], GUEST)

        def play(state):
            return rooms.playback(state['id'], GUEST, revision=state['revision'],
                                  position=state['position'], playing=True, rate=1)

        def report(state, viewer, ready=True):
            return rooms.report(state['id'], viewer, generation=state['syncGeneration'], ready=ready,
                                position=state['position'], buffer_ahead=48, duration=120, rtt=100)

        s = play(s)
        for count in range(3):
            s = report(report(s, HOST), GUEST)
            assert s['phase'] == 'scheduled'
            now[0] = s['clockAt'] + 1
            s = report(s, GUEST, False)
            assert s['phase'] == ('buffering' if count < 2 else 'paused')
        assert s['prepareFailure'] == 'repeated-buffering'
        stopped = s['position']
        now[0] += 4
        s = report(report(s, HOST), GUEST)
        assert not s['intentPlaying'] and s['position'] == stopped
        s = play(s)
        assert not s['prepareTimedOut'] and s['phase'] == 'buffering'
        s = report(report(s, HOST), GUEST)
        assert s['phase'] == 'scheduled'

    asyncio.run(run())


def test_drift_uses_short_alignment_and_a_separate_retry_limit(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(rooms.time, 'monotonic', lambda: now[0])

    async def run():
        s = await rooms.create(HOST, YOUTUBE)
        s = await rooms.join(s['id'], GUEST)
        s = rooms.playback(s['id'], HOST, revision=s['revision'], position=10, playing=True, rate=1)

        def report(s, who, ahead, reason=None):
            return rooms.report(s['id'], who, generation=s['syncGeneration'], ready=reason is None,
                                position=s['position'], buffer_ahead=ahead, duration=120, rtt=200, reason=reason)

        def start(s, ahead):
            s = report(report(s, HOST, ahead), GUEST, ahead)
            assert s['phase'] == 'scheduled'
            now[0] = s['clockAt'] + 2
            return s

        s = report(start(s, 8), GUEST, .1, 'low-buffer')
        assert s['bufferTarget'] == 12
        s = report(start(s, 15), GUEST, 30, 'drift')
        assert s['bufferTarget'] == 2
        s = report(start(s, 3), GUEST, 30, 'drift')
        assert s['phase'] == 'buffering' and s['bufferTarget'] == 2
        s = report(start(s, 3), GUEST, 30, 'drift')
        assert s['phase'] == 'paused' and s['prepareFailure'] == 'repeated-drift'
        assert s['bufferTarget'] == 12  # Only the actual shortage grew the reserve.
        s = rooms.playback(s['id'], HOST, revision=s['revision'], position=s['position'], playing=True, rate=1)
        assert not s['prepareTimedOut'] and s['bufferTarget'] == 2
        s = report(start(s, 3), GUEST, .1, 'low-buffer')
        assert s['phase'] == 'buffering' and s['bufferTarget'] == 18

    asyncio.run(run())
