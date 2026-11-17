import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.auth import navidrome_store
from app.services.media import navidrome
from app.services.music import jam
from app.services.music import recommendations
from app.routers import jam as jam_router
from starlette.requests import Request


def test_jam_membership_queue_and_host_stream(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))

    async def credentials(_claims):
        return "host", "private-password"

    async def get_song(_path, _params, **_kwargs):
        return {"status": "ok", "song": {"id": "song-1", "artist": "Artist", "title": "Song", "duration": 190}}

    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    monkeypatch.setattr(navidrome, "_get", get_song)
    monkeypatch.setattr(navidrome_store, "get_credentials", lambda user: ("host", "private-password") if user == "host-id" else None)
    host, guest, stranger = ({"jellyfin_id": value, "name": value} for value in ("host-id", "guest-id", "other-id"))

    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        assert "private-password" not in jam._path(sid).read_text()
        with pytest.raises(HTTPException) as denied:
            await jam.get(sid, guest)
        assert denied.value.status_code == 403
        with pytest.raises(HTTPException):
            await jam.join(sid, guest, "wrong")
        await jam.join(sid, guest, invite)
        with pytest.raises(HTTPException):
            await jam.stream_access(sid, stranger, "anything")
        with pytest.raises(HTTPException) as forbidden:
            await jam.playback(sid, stranger, "none", True, 0)
        assert forbidden.value.status_code == 403
        state = await jam.add(sid, guest, track_id="song-1")
        entry = state["queue"][0]
        assert entry["addedBy"] == "guest-id"
        assert (await jam.stream_access(sid, guest, entry["id"])) == ("song-1", "host", "private-password")
        state = await jam.playback(sid, guest, entry["id"], True, 12)
        assert state["playing"] and state["position"] == 12
        assert state["allowGuestControls"]
        assert (await jam.settings(sid, host, False))["allowGuestControls"]
        assert "hostId" not in state and "inviteHash" not in state
        await jam.leave(sid, host)
        with pytest.raises(HTTPException) as ended:
            await jam.get(sid, guest)
        assert ended.value.status_code == 410

    asyncio.run(exercise())


def test_recommendation_cover_uses_authenticated_proxy():
    assert recommendations._cover_url("album 12") == "/api/v1/navidrome/cover/album%2012?r=2"
    assert recommendations._cover_url("") == ""


def test_pending_jam_artwork_is_kept_for_guests(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))

    async def credentials(_claims):
        return "host", "private-password"

    async def no_match(*_args, **_kwargs):
        return []

    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    monkeypatch.setattr(navidrome, "search_tracks", no_match)
    monkeypatch.setattr(navidrome_store, "get_credentials", lambda _user: ("host", "private-password"))
    host = {"jellyfin_id": "host-id", "name": "Host"}
    guest = {"jellyfin_id": "guest-id", "name": "Guest"}

    async def exercise():
        state, invite = await jam.create(host)
        await jam.join(state["id"], guest, invite)
        artwork = "https://is1-ssl.mzstatic.com/image/thumb/cover.jpg"
        state = await jam.add(state["id"], guest, artist="Artist", title="New song", artwork=artwork)
        assert state["queue"][0]["artwork"] == artwork
        assert (await jam.get(state["id"], host))["queue"][0]["artwork"] == artwork
        state = await jam.add(state["id"], guest, artist="Artist", title="Other song", artwork="http://127.0.0.1/cover")
        assert state["queue"][1]["artwork"] == ""

    asyncio.run(exercise())


def test_jam_cover_uses_catalog_then_falls_back_to_source_album(monkeypatch):
    from app.services.music import hires_art
    monkeypatch.setattr(jam_router, "verify_token", lambda token: {"jellyfin_id": "guest"} if token == "member" else None)

    async def access(_sid, claims, _entry):
        assert claims["jellyfin_id"] == "guest"
        return "song-1", "owner", "owner-password"

    async def catalogue(artist, title, album, size, wait):
        assert (artist, title, album) == ("Artist", "Song", "Album")
        return (b"high resolution", "image/jpeg") if size == "large" else None

    async def cover_art(cover_id, *, user, password):
        assert (cover_id, user, password) == ("album-cover", "owner", "owner-password")
        return b"cover bytes", "image/jpeg"

    monkeypatch.setattr(jam_router.jam, "stream_access", access)
    monkeypatch.setattr(jam_router.jam, "_read", lambda sid: {"queue": [{"id": "entry-1", "artist": "Artist", "title": "Song", "album": "Album", "coverArt": "album-cover"}]})
    monkeypatch.setattr(hires_art, "album_art", catalogue)
    monkeypatch.setattr(jam_router.nav, "cover_art", cover_art)
    req = Request({"type": "http", "method": "GET", "path": "/", "headers": [(b"authorization", b"Bearer member")]})
    response = asyncio.run(jam_router.cover(req, "session", "entry-1"))
    assert response.body == b"cover bytes" and response.media_type == "image/jpeg"
    large = asyncio.run(jam_router.cover(req, "session", "entry-1", large=True))
    assert large.body == b"high resolution"


def test_guest_controls_and_pause_publish_changes(tmp_path, monkeypatch):
    from app.services import events
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    sent = []
    monkeypatch.setattr(events, "publish", lambda kind, payload: sent.append((kind, payload)))
    monkeypatch.setattr(navidrome_store, "get_credentials", lambda _: ("host", "password"))

    async def song(_path, _params, **_kwargs):
        return {"status": "ok", "song": {"id": "song-1", "artist": "Artist", "title": "Song", "coverArt": "album-cover"}}

    monkeypatch.setattr(navidrome, "_get", song)
    host = {"jellyfin_id": "host-id", "name": "Host"}
    guest = {"jellyfin_id": "guest-id", "name": "Guest"}

    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        entry = (await jam.add(sid, host, track_id="song-1"))["queue"][0]
        assert entry["coverArt"] == "album-cover"
        sent.clear()
        assert (await jam.get(sid, guest))["allowGuestControls"]
        await jam.playback(sid, guest, entry["id"], True, 11)
        await jam.playback(sid, host, entry["id"], False, 17)
        assert not (await jam.get(sid, guest))["playing"]
        await jam.edit_queue(sid, guest, "move", entry["id"], 0)
        assert len(sent) >= 3 and all(kind == "jam.changed" and payload == {"sessionId": sid} for kind, payload in sent)

    asyncio.run(exercise())


def test_shared_output_device_transfers_between_members_and_all_mode(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))

    async def credentials(_claims):
        return "host", "private-password"

    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host = {"jellyfin_id": "host-id", "name": "Host"}
    guest = {"jellyfin_id": "guest-id", "name": "Guest"}

    async def exercise():
        session, invite = await jam.create(host)
        sid = session["id"]
        await jam.join(sid, guest, invite)
        first, second = "a" * 32, "b" * 32
        state = await jam.claim_listener(sid, host, first, "Mac")
        assert state["outputDeviceId"] == first
        assert state["devices"] == [{"id": first, "name": "Host", "label": "Mac", "connectionIds": [first], "state": "connecting", "clientVersion": ""}]
        assert (await jam.get(sid, guest))["outputDeviceId"] == first
        state = await jam.claim_listener(sid, guest, second, "iPhone")
        assert state["outputDeviceId"] == second
        assert (await jam.get(sid, host))["outputDeviceId"] == second
        assert (await jam.select_output(sid, guest, first))["outputDeviceId"] == first
        assert (await jam.listener_mode(sid, guest, second, True))["multiDevice"]
        assert (await jam.get(sid, host))["multiDevice"]
        assert (await jam.select_output(sid, host, second))["multiDevice"] is False
        with pytest.raises(HTTPException) as unknown:
            await jam.select_output(sid, host, "c" * 32)
        assert unknown.value.status_code == 404
        with pytest.raises(HTTPException) as invalid:
            await jam.claim_listener(sid, host, "not-a-device")
        assert invalid.value.status_code == 400
        await jam.leave(sid, guest)
        assert (await jam.get(sid, host))["outputDeviceId"] == first
        assert len((await jam.get(sid, host))["devices"]) == 1

    asyncio.run(exercise())


def test_finished_song_advances_once_from_selected_output(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))

    async def credentials(_claims):
        return "host", "password"

    async def song(_path, params, **_kwargs):
        return {"status": "ok", "song": {"id": params["id"], "artist": "Artist", "title": params["id"], "duration": 20}}

    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    monkeypatch.setattr(navidrome, "_get", song)
    monkeypatch.setattr(navidrome_store, "get_credentials", lambda _: ("host", "password"))
    host = {"jellyfin_id": "host-id", "name": "Host"}
    guest = {"jellyfin_id": "guest-id", "name": "Guest"}

    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        one = (await jam.add(sid, host, track_id="one"))["queue"][0]["id"]
        two = (await jam.add(sid, host, track_id="two"))["queue"][1]["id"]
        first, second = "a" * 32, "b" * 32
        await jam.claim_listener(sid, host, first)
        await jam.claim_listener(sid, guest, second)
        await jam.playback(sid, host, one, True, 19)
        with pytest.raises(HTTPException) as wrong_device:
            await jam.advance_finished(sid, host, one, first)
        assert wrong_device.value.status_code == 403
        assert (await jam.advance_finished(sid, guest, one, second))["currentId"] == two
        assert (await jam.advance_finished(sid, guest, one, second))["currentId"] == two

    asyncio.run(exercise())


def test_reordering_upcoming_songs_preserves_playback_clock(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))

    async def credentials(_claims):
        return "host", "password"

    async def song(_path, params, **_kwargs):
        return {"status": "ok", "song": {"id": params["id"], "artist": "Artist", "title": params["id"], "duration": 180}}

    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    monkeypatch.setattr(navidrome, "_get", song)
    monkeypatch.setattr(navidrome_store, "get_credentials", lambda _: ("host", "password"))
    host = {"jellyfin_id": "host-id", "name": "Host"}
    guest = {"jellyfin_id": "guest-id", "name": "Guest"}

    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        for title in ("one", "two", "three"):
            await jam.add(sid, host, track_id=title)
        rows = (await jam.get(sid, host))["queue"]
        before = await jam.playback(sid, host, rows[0]["id"], True, 51)
        after = await jam.edit_queue(sid, guest, "move", rows[2]["id"], 1)
        assert after["currentId"] == before["currentId"]
        assert after["position"] == before["position"] == 51
        assert after["updatedAt"] == before["updatedAt"]
        assert [row["title"] for row in after["queue"]] == ["one", "three", "two"]

    asyncio.run(exercise())


def test_shared_shuffle_repeat_and_autoplay(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))

    async def credentials(_claims):
        return "host", "password"

    async def song(_path, params, **_kwargs):
        return {"status": "ok", "song": {"id": params["id"], "artist": "Artist", "title": params["id"], "duration": 20}}

    async def similar(_artist, **_kwargs):
        return [{"id": "radio", "artist": "Artist", "title": "Radio", "duration": 20}]

    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    monkeypatch.setattr(navidrome, "_get", song)
    monkeypatch.setattr(navidrome, "search_tracks", similar)
    monkeypatch.setattr(navidrome_store, "get_credentials", lambda _: ("host", "password"))
    host = {"jellyfin_id": "host-id", "name": "Host"}
    guest = {"jellyfin_id": "guest-id", "name": "Guest"}

    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        first = (await jam.add(sid, host, track_id="one"))["queue"][0]["id"]
        await jam.claim_listener(sid, host, "a" * 32)
        await jam.playback(sid, host, first, True, 19)
        state = await jam.playback_option(sid, guest, "repeat", True)
        assert state["repeat"]
        state = await jam.advance_finished(sid, host, first, "a" * 32)
        assert state["currentId"] == first and state["playing"] and state["position"] == 0
        await jam.playback_option(sid, guest, "repeat", False)
        state = await jam.playback_option(sid, guest, "autoplay", True)
        assert state["queue"][-1]["title"] == "Radio" and state["queue"][-1]["autoplay"]
        assert (await jam.get(sid, host))["queue"] == state["queue"]
        assert state["currentId"] == first
        await jam.playback(sid, host, first, True, 19)
        state = await jam.advance_finished(sid, host, first, "a" * 32)
        assert state["playing"] and state["queue"][-1]["title"] == "Radio"
        assert state["currentId"] == state["queue"][-1]["id"]
        before = state["updatedAt"]
        state = await jam.playback_option(sid, guest, "shuffle", True)
        assert state["shuffle"] and state["updatedAt"] == before

    asyncio.run(exercise())


def test_public_playlist_track_plays_from_owner_and_revokes_with_visibility(tmp_path, monkeypatch):
    from app.auth import navidrome_store
    from app.routers import services
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))

    async def credentials(claims):
        return claims["jellyfin_id"], "private-password"

    track = {"id": "shared-song", "artist": "Artist", "title": "Shared song", "coverArt": "cover"}
    public = True

    async def playlist(_id, *, user, password):
        assert user in {"guest-id", "owner"}
        return {"id": "public-playlist", "owner": "owner", "public": public, "tracks": [track] if user == "owner" else []}

    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    monkeypatch.setattr(navidrome, "playlist_detail", playlist)
    monkeypatch.setattr(navidrome_store, "credentials_for_user", lambda owner: (owner, "owner-password"))
    monkeypatch.setattr(services, "credentials_for_user", lambda owner: (owner, "owner-password"))
    host = {"jellyfin_id": "host-id", "name": "Host"}
    guest = {"jellyfin_id": "guest-id", "name": "Guest"}

    async def exercise():
        nonlocal public
        session, invite = await jam.create(host)
        await jam.join(session["id"], guest, invite)
        state = await jam.add(session["id"], guest, track_id=track["id"], shared_playlist_id="public-playlist")
        entry = state["queue"][0]
        assert entry["status"] == "ready" and entry["sharedPlaylistId"] == "public-playlist"
        assert (await jam.stream_access(session["id"], guest, entry["id"])) == (track["id"], "owner", "owner-password")
        playing = await jam.playback(session["id"], guest, entry["id"], True, 0)
        assert playing["currentId"] == entry["id"] and playing["playing"]
        public = False
        with pytest.raises(HTTPException) as revoked:
            await jam.stream_access(session["id"], guest, entry["id"])
        assert revoked.value.status_code == 404

    asyncio.run(exercise())


def test_device_registration_presence_and_transfer_do_not_reset_clock(tmp_path, monkeypatch):
    from app.services import events
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    now = [1000.0]
    monkeypatch.setattr(jam.time, "time", lambda: now[0])
    published = []
    monkeypatch.setattr(events, "publish", lambda kind, data: published.append((kind, data)))

    async def credentials(_):
        return "host", "test-only"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host, guest = ({"jellyfin_id": who, "name": who} for who in ("host", "guest"))

    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        await jam.claim_listener(sid, host, "a" * 32, "Mac")
        state = await jam.claim_listener(sid, guest, "b" * 32, "iPhone", activate=False)
        assert len(state["devices"]) == 2
        assert state["outputDeviceId"] == "a" * 32
        assert (await jam.get(sid, host))["devices"] == state["devices"]
        stored = jam._read(sid)
        stored.update(queue=[{"id": "one", "status": "ready"}], currentId="one", playing=True, position=51)
        jam._save(stored)
        published.clear()
        state = await jam.select_output(sid, host, "b" * 32)
        assert published == [("jam.changed", {"sessionId": sid})]
        assert state["currentId"] == "one" and state["position"] == 51
        assert state["updatedAt"] == 1000.0 and state["playing"]
        revision = state["revision"]
        published.clear()
        now[0] += 20
        state = await jam.claim_listener(sid, guest, "b" * 32, "iPhone", activate=False)
        assert state["revision"] == revision and not published
        assert state["outputDeviceId"] == "b" * 32 and state["updatedAt"] == 1000.0
        with pytest.raises(HTTPException) as collision:
            await jam.claim_listener(sid, host, "b" * 32, "Mac", activate=False)
        assert collision.value.status_code == 409
        now[0] += 75
        state = await jam.get(sid, guest)
        assert [d["id"] for d in state["devices"]] == ["b" * 32]
        with pytest.raises(HTTPException) as stale:
            await jam.select_output(sid, guest, "a" * 32)
        assert stale.value.status_code == 404
        # Rejoining re-advertises the Mac without stealing the iPhone's output.
        state = await jam.claim_listener(sid, host, "a" * 32, "Mac", activate=False)
        assert len(state["devices"]) == 2 and state["outputDeviceId"] == "b" * 32
        assert state["position"] == 51 and state["updatedAt"] == 1000.0
    asyncio.run(exercise())


def test_member_can_share_own_library_track_only_with_joined_members(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    async def credentials(claims):
        return claims["jellyfin_id"], "test-only"
    async def song(_path, params, **kwargs):
        assert kwargs["user"] == "guest"
        if params["id"] == "private-song":
            return {"status": "ok", "song": {"id": "private-song", "title": "Guest song", "artist": "Artist", "duration": 200}}
        return {"status": "failed"}
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    monkeypatch.setattr(navidrome, "_get", song)
    monkeypatch.setattr(navidrome_store, "get_credentials", lambda user: (user, "test-only"))
    host, guest, stranger = ({"jellyfin_id": who, "name": who} for who in ("host", "guest", "stranger"))
    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        state = await jam.add(sid, guest, track_id="private-song", own_library=True)
        entry = state["queue"][0]
        assert entry["status"] == "ready"
        assert "sourceMemberId" not in entry
        assert await jam.stream_access(sid, host, entry["id"]) == ("private-song", "guest", "test-only")
        with pytest.raises(HTTPException) as unrelated:
            await jam.stream_access(sid, stranger, entry["id"])
        assert unrelated.value.status_code == 403
        with pytest.raises(HTTPException) as unavailable:
            await jam.add(sid, guest, track_id="not-in-library", own_library=True)
        assert unavailable.value.status_code == 404
        await jam.leave(sid, guest)
        with pytest.raises(HTTPException) as revoked:
            await jam.stream_access(sid, host, entry["id"])
        assert revoked.value.status_code == 404
    asyncio.run(exercise())

def test_crossfade_starts_once_and_keeps_output_and_clock(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    clock = [1000.0]
    monkeypatch.setattr(jam.time, "time", lambda: clock[0])
    host = {"jellyfin_id": "host", "name": "Host"}
    guest = {"jellyfin_id": "guest", "name": "Guest"}

    async def credentials(_):
        return "host", "test-password"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)

    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        await jam.claim_listener(sid, host, "a" * 32, "Phone")
        await jam.claim_listener(sid, guest, "b" * 32, "Desktop", activate=False)
        room = jam._read(sid)
        room.update(queue=[{"id": name, "status": "ready", "duration": 100} for name in ("one", "two")],
                    currentId="one", playing=True, position=90)
        jam._save(room)
        await jam.playback_option(sid, guest, "crossfade", True)
        assert (await jam.advance_finished(sid, host, "one", "a" * 32, "two"))["currentId"] == "one"
        clock[0] += 4
        early = await jam.advance_finished(sid, host, "one", "a" * 32, "two")
        assert early["currentId"] == "two" and early["transition"] == {"fromId": "one", "seconds": 6}
        duplicate = await jam.advance_finished(sid, host, "one", "a" * 32, "two")
        assert duplicate["revision"] == early["revision"]
        moved = await jam.select_output(sid, host, "b" * 32)
        assert moved["playing"] and moved["currentId"] == "two"
        assert moved["updatedAt"] == early["updatedAt"]
        assert moved["outputDeviceId"] == "b" * 32
        paused = await jam.playback(sid, guest, "two", False, 1)
        assert paused["transition"] is None
    asyncio.run(exercise())


def test_device_output_labels_and_creator_preferences(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    async def credentials(_):
        return "host", "test-only"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host = {"jellyfin_id": "host", "name": "Host"}

    async def exercise():
        state, _ = await jam.create(host, autoplay=True, crossfade=True)
        assert state["autoplay"] and state["crossfade"]
        sid = state["id"]
        await jam.claim_listener(sid, host, "a" * 32, "Mac · Safari")
        state = await jam.claim_listener(sid, host, "b" * 32, "Mac · Safari", activate=False)
        labels = [device["label"] for device in state["devices"]]
        assert labels == ["Mac"]
        assert state["devices"][0]["connectionIds"] == ["a" * 32, "b" * 32]
        assert state["outputDeviceId"] == "a" * 32
        stored = jam._read(sid)
        stored["devices"]["b" * 32]["lastSeen"] = 0
        jam._save(stored)
        state = await jam.get(sid, host)
        assert state["devices"] == [{"id": "a" * 32, "name": "Host", "label": "Mac", "connectionIds": ["a" * 32], "state": "connecting", "clientVersion": ""}]
        assert state["outputDeviceId"] == "a" * 32
    asyncio.run(exercise())

def test_output_transfer_groups_connections_without_pausing_playback(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    async def credentials(_):
        return "host", "test-only"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host = {"jellyfin_id": "host", "name": "Host"}
    guest = {"jellyfin_id": "guest", "name": "Guest"}
    phone, mac, mac_tab = ("a" * 32, "b" * 32, "c" * 32)

    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        await jam.claim_listener(sid, host, phone, "iPhone · Atrium app")
        await jam.claim_listener(sid, guest, mac, "Mac · Safari", activate=False)
        state = await jam.claim_listener(sid, guest, mac_tab, "Mac · Chrome", activate=False)
        assert len(state["devices"]) == 2
        stored = jam._read(sid)
        stored.update(queue=[{"id": "song", "status": "ready"}], currentId="song", playing=True, position=35)
        jam._save(stored)
        initial = await jam.get(sid, host)
        moved = await jam.select_output(sid, host, mac)
        assert moved["playing"] and moved["currentId"] == "song" and moved["position"] == 35
        assert moved["updatedAt"] == initial["updatedAt"]
        assert moved["activeOutputIds"] == [mac]
        # A pause command from an old lock-screen state must not pause the new output.
        stale = await jam.playback(sid, host, "song", False, 35, expected_revision=initial["revision"])
        assert stale["playing"] and stale["outputDeviceId"] == mac
        all_devices = await jam.listener_mode(sid, guest, mac_tab, True)
        assert set(all_devices["activeOutputIds"]) == {phone, mac_tab}
        assert len(all_devices["devices"]) == 2
        single = await jam.claim_listener(sid, guest, mac, "Mac · Safari", activate=True)
        assert single["activeOutputIds"] == [mac]
        assert single["playing"] and single["position"] == 35
    asyncio.run(exercise())


def test_discovery_locked_admissions_removal_and_stream_revocation(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    async def credentials(_claims):
        return "host", "private-password"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host, guest, other = ({"jellyfin_id": value, "name": value} for value in ("host-id", "guest-id", "other-id"))
    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        assert await jam.discover(guest) == []  # No connected device, no ghost listing.
        await jam.claim_listener(sid, host, "a" * 32, "Mac")
        rooms = await jam.discover(guest)
        assert rooms[0]["id"] == sid and not rooms[0]["joinLocked"]
        assert "inviteHash" not in str(rooms) and "host-id" not in str(rooms[0].keys())
        state = await jam.join(sid, guest, "")  # Directory joins need no shared secret.
        await jam.claim_listener(sid, guest, "b" * 32, "iPhone", activate=False)
        for action in (lambda: jam.admissions(sid, guest, True), lambda: jam.remove_member(sid, guest, state["members"][0]["id"])):
            with pytest.raises(HTTPException) as denied:
                await action()
            assert denied.value.status_code == 403
        state = await jam.admissions(sid, host, True)
        assert state["joinLocked"] and (await jam.discover(other))[0]["joinLocked"]
        with pytest.raises(HTTPException) as locked:
            await jam.join(sid, other, invite)
        assert locked.value.status_code == 409
        assert (await jam.join(sid, guest, ""))["id"] == sid  # Reconnection remains allowed.
        key = next(row["id"] for row in state["members"] if not row["isHost"])
        state = await jam.remove_member(sid, host, key)
        assert len(state["members"]) == 1 and len(state["devices"]) == 1
        assert not await jam.discover(guest)
        with pytest.raises(HTTPException) as removed:
            await jam.stream_access(sid, guest, "some-entry")
        assert removed.value.status_code == 403
        await jam.admissions(sid, host, False)
        with pytest.raises(HTTPException) as blocked:
            await jam.join(sid, guest, "")
        assert blocked.value.status_code == 403
        await jam.join(sid, other, "")
        await jam.leave(sid, host)
        assert not await jam.discover(other)
    asyncio.run(exercise())


def test_output_acknowledgements_are_owner_scoped_and_preserve_playback_clock(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    async def credentials(_claims): return "host", "private-password"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host, guest = ({"jellyfin_id": value, "name": value} for value in ("host-id", "guest-id"))
    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        await jam.claim_listener(sid, host, "a" * 32, "iPhone")
        await jam.claim_listener(sid, guest, "b" * 32, "Mac", activate=False)
        raw = jam._read(sid)
        raw.update(currentId="song", playing=True, position=37)
        jam._save(raw)
        state = await jam.select_output(sid, host, "b" * 32)
        clock = state["updatedAt"]
        report = {"state": "blocked", "entryId": "song", "outputRevision": state["outputRevision"], "clientVersion": "754"}
        with pytest.raises(HTTPException) as denied:
            await jam.listener_state(sid, host, "b" * 32, report)
        assert denied.value.status_code == 403
        state = await jam.listener_state(sid, guest, "b" * 32, report)
        assert state["devices"][1]["state"] == "blocked"
        assert state["playing"] and state["position"] == 37 and state["updatedAt"] == clock
        state = await jam.claim_listener(sid, guest, "b" * 32, "Mac", activate=False)
        assert state["devices"][1]["state"] == "blocked"  # Presence doesn't erase errors.
        state = await jam.listener_state(sid, guest, "b" * 32, {**report, "state": "playing"})
        assert state["devices"][1]["state"] == "playing"
        state = await jam.select_output(sid, host, "a" * 32)
        state = await jam.listener_state(sid, guest, "b" * 32, report)
        assert state["devices"][1]["state"] == "connecting"  # Late handoff result ignored.
        assert state["playing"] and state["updatedAt"] == clock
    asyncio.run(exercise())


def test_stale_tab_output_recovers_to_prepared_connection_without_duplicate_devices(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    async def credentials(_claims): return "host", "private-password"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host, guest = ({"jellyfin_id": value, "name": value} for value in ("host-id", "guest-id"))
    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        await jam.claim_listener(sid, host, "a" * 32, "iPhone")
        await jam.claim_listener(sid, guest, "b" * 32, "Mac · Safari", activate=False)
        await jam.claim_listener(sid, guest, "c" * 32, "Mac · Safari", activate=False)
        state = await jam.select_output(sid, host, "b" * 32)
        assert state["activeOutputIds"] == ["b" * 32]
        # The preferred tab has closed but hasn't expired from presence yet.
        # A new connection's gesture-prepared audio must take the handoff now.
        report = {"state": "remote", "entryId": "", "outputRevision": state["outputRevision"], "audioReady": True, "clientVersion": "754"}
        state = await jam.listener_state(sid, guest, "c" * 32, report)
        assert state["activeOutputIds"] == ["c" * 32]
        assert len(state["devices"]) == 2
        assert state["devices"][1]["connectionIds"] == ["b" * 32, "c" * 32]
        state = await jam.listener_state(sid, guest, "c" * 32, {**report, "state": "playing"})
        # A background/older tab heartbeat may not steal acknowledged playback.
        state = await jam.claim_listener(sid, guest, "b" * 32, "Mac · Safari", activate=False)
        assert state["activeOutputIds"] == ["c" * 32]
    asyncio.run(exercise())


def test_empty_room_pauses_at_last_audio_position_recovers_then_expires(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    clock = [1000.0]
    monkeypatch.setattr(jam.time, "time", lambda: clock[0])
    async def credentials(_claims): return "host", "private-password"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host, stranger = ({"jellyfin_id": value, "name": value} for value in ("host-id", "stranger"))
    async def exercise():
        state, _ = await jam.create(host)
        sid = state["id"]
        state = await jam.claim_listener(sid, host, "a" * 32, "iPhone")
        raw = jam._read(sid)
        raw.update(queue=[{"id": "song", "title": "Current", "status": "ready", "duration": 240}], currentId="song", playing=True, position=50)
        jam._save(raw)
        await jam.listener_state(sid, host, "a" * 32, {"state": "playing", "entryId": "song", "outputRevision": state["outputRevision"], "position": 55})
        clock[0] += 91
        paused = await jam.get(sid, host)
        assert not paused["playing"] and paused["position"] == 55 and paused["currentId"] == "song"
        assert not await jam.discover(host)  # Empty rooms do not clutter the directory.
        recovered = await jam.resumable(host)
        assert recovered["id"] == sid and not await jam.resumable(stranger)
        # A newly opened app/tab returns to the existing queue/output and resumes.
        state = await jam.claim_listener(sid, host, "b" * 32, "iPhone", activate=False)
        assert state["playing"] and state["position"] == 55 and state["currentId"] == "song"
        assert state["activeOutputIds"] == ["b" * 32]
        clock[0] += 91
        assert not (await jam.get(sid, host))["playing"]
        clock[0] += 300
        with pytest.raises(HTTPException) as ended:
            await jam.get(sid, host)
        assert ended.value.status_code == 410
        assert await jam.resumable(host) is None
        assert jam._path(sid).read_text().find('"closed": true') >= 0
    asyncio.run(exercise())


def test_active_playback_presence_keeps_room_alive_and_explicit_leave_prevents_resume(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    clock = [1000.0]
    monkeypatch.setattr(jam.time, "time", lambda: clock[0])
    async def credentials(_claims): return "host", "private-password"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host, guest = ({"jellyfin_id": value, "name": value} for value in ("host-id", "guest-id"))
    async def exercise():
        state, invite = await jam.create(host)
        sid = state["id"]
        await jam.join(sid, guest, invite)
        state = await jam.claim_listener(sid, host, "a" * 32, "iPhone")
        for _ in range(25):
            clock[0] += 20
            state = await jam.listener_state(sid, host, "a" * 32, {"state": "paused", "entryId": "", "outputRevision": state["outputRevision"]})
        assert (await jam.resumable(host))["id"] == sid
        await jam.leave(sid, guest)
        assert await jam.resumable(guest) is None
        await jam.leave(sid, host)
        assert await jam.resumable(host) is None
    asyncio.run(exercise())


def test_autoplay_uses_solo_pipeline_and_falls_back_when_all_picks_are_already_queued(tmp_path, monkeypatch):
    from app.services.music import autoplay
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    async def credentials(_claims): return "host", "test-only"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    monkeypatch.setattr(navidrome_store, "get_credentials", lambda _: ("host", "test-only"))
    async def radio(song_id, **kwargs):
        assert kwargs["user"] == "host" and kwargs["exclude"] == {"one"}
        return {"items": [{"id": "one", "artist": "Artist", "title": "First"}]}
    async def random_songs(_size, **kwargs):
        assert kwargs["user"] == "host"
        return [{"id": "duplicate", "artist": "Artist", "title": "First"},
                {"id": "new", "artist": "Other", "title": "Fresh", "duration": 200}]
    monkeypatch.setattr(autoplay, "similar_songs", radio)
    monkeypatch.setattr(navidrome, "random_songs", random_songs)
    host = {"jellyfin_id": "host", "name": "Host"}
    async def exercise():
        state, _ = await jam.create(host)
        raw = jam._read(state["id"])
        raw.update(queue=[{"id": "entry", "trackId": "one", "title": "First", "artist": "Artist", "status": "ready"}], currentId="entry", playing=True, position=37)
        jam._save(raw)
        state = await jam.playback_option(raw["id"], host, "autoplay", True)
        picks = [row for row in state["queue"] if row.get("autoplay")]
        assert [row["trackId"] for row in picks] == ["new"]
        assert state["position"] == 37 and state["updatedAt"] == raw["updatedAt"] and state["currentId"] == "entry"
        assert not state["autoplayLoading"] and not state["autoplayEmpty"]
    asyncio.run(exercise())


def test_destination_clock_tracks_audio_and_rejects_position_from_before_seek(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    now = [1000.0]
    monkeypatch.setattr(jam.time, "time", lambda: now[0])
    async def credentials(_claims): return "host", "test-only"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host = {"jellyfin_id": "host", "name": "Host"}
    async def exercise():
        state, _ = await jam.create(host)
        sid = state["id"]
        state = await jam.claim_listener(sid, host, "a" * 32, "Mac")
        raw = jam._read(sid)
        raw.update(queue=[{"id": "one", "trackId": "track", "title": "Song", "artist": "Artist", "status": "ready", "duration": 200}], currentId="one", playing=True, position=45)
        jam._save(raw)
        report = {"state": "playing", "entryId": "one", "outputRevision": state["outputRevision"], "clockUpdatedAt": raw["updatedAt"], "position": 37, "transportDelay": .1}
        state = await jam.listener_state(sid, host, "a" * 32, report)
        assert state["playbackClock"]["position"] == 37.1 and state["position"] == 45
        now[0] += 2
        state = await jam.playback(sid, host, "one", True, 80)
        state = await jam.listener_state(sid, host, "a" * 32, report)
        assert state["playbackClock"] is None and state["position"] == 80
        report.update(clockUpdatedAt=state["updatedAt"], position=80, state="loading")
        state = await jam.listener_state(sid, host, "a" * 32, report)
        assert state["playbackClock"]["position"] == 80 and not state["playbackClock"]["playing"]
    asyncio.run(exercise())


def test_jam_lyrics_use_shared_source_account_for_the_recording(monkeypatch):
    claims = {"jellyfin_id": "guest"}
    monkeypatch.setattr(jam_router, "require_auth", lambda _req: claims)
    async def access(sid, who, entry):
        assert who == claims and (sid, entry) == ("room", "entry")
        return "owner-song", "owner", "test-only"
    async def track_lyrics(track, user, password):
        assert (track, user, password) == ("owner-song", "owner", "test-only")
        return {"lyricsList": {"structuredLyrics": [{"synced": True, "line": [{"start": 37000, "value": "Heard lyric"}]}]}}
    monkeypatch.setattr(jam, "stream_access", access)
    monkeypatch.setattr(jam, "_read", lambda _: {"queue": [{"id": "entry", "artist": "Artist", "title": "Song", "duration": 200}]})
    monkeypatch.setattr(navidrome, "track_lyrics", track_lyrics)
    result = asyncio.run(jam_router.lyrics(Request({"type": "http", "headers": []}), "room", "entry"))
    assert result == {"status": "synced", "lines": [{"time": 37.0, "text": "Heard lyric"}]}


def test_autoplay_refill_is_coalesced_and_does_not_hold_queue_lock(tmp_path, monkeypatch):
    monkeypatch.setattr(jam, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    async def credentials(_claims): return "host", "test-only"
    monkeypatch.setattr(navidrome, "viewer_credentials", credentials)
    host = {"jellyfin_id": "host", "name": "Host"}
    async def exercise():
        state, _ = await jam.create(host)
        sid = state["id"]
        raw = jam._read(sid)
        raw.update(queue=[{"id": "one", "trackId": "track", "title": "Song", "artist": "Artist", "status": "ready"}], currentId="one", playing=True, position=37)
        jam._save(raw)
        started, release = asyncio.Event(), asyncio.Event()
        calls = []
        async def picks(_session):
            calls.append(1); started.set(); await release.wait()
            return [{"id": "new", "title": "New", "artist": "Other"}]
        monkeypatch.setattr(jam, "_autoplay_picks", picks)
        request = asyncio.create_task(jam.playback_option(sid, host, "autoplay", True))
        await started.wait()
        pending = await asyncio.wait_for(jam.playback_option(sid, host, "autoplay", True), 1)
        assert pending["autoplayLoading"] and calls == [1]
        moved = await asyncio.wait_for(jam.edit_queue(sid, host, "move", "one", 0), 1)
        assert moved["currentId"] == "one" and moved["position"] == 37
        release.set()
        finished = await request
        assert len([row for row in finished["queue"] if row.get("autoplay")]) == 1
        assert not finished["autoplayLoading"]
    asyncio.run(exercise())
