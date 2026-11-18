import asyncio
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import music as music_router
from app.services.music import dedup
from app.services.music import csv_import
from app.services.music import queue as music_queue
from app.services.music import worker as music_worker
from app.services.music.track_identity import canonicalize


@pytest.fixture
def queue_settings(tmp_path, monkeypatch):
    settings = SimpleNamespace(musicreq_base_dir=tmp_path / "musicreq")
    monkeypatch.setattr(dedup, "get_settings", lambda: settings)
    monkeypatch.setattr(music_queue, "get_settings", lambda: settings)
    music_queue.ensure_dirs()
    return settings


def test_pending_request_blocks_same_song_until_request_finishes(queue_settings):
    identity = canonicalize(artist="Massive Attack", title="Teardrop")
    request_id, request_file = music_queue.write_request_file(
        "https://www.youtube.com/watch?v=abcdefghijk",
        custom_title="Massive Attack - Teardrop",
        status_extra={"requestIdentity": identity},
    )

    duplicate = dedup.pending_duplicate_lookup(artist="massive attack", title="TEARDROP")
    assert duplicate["status"] == "exact_duplicate"
    assert duplicate["matched_request_id"] == request_id

    request_file.replace(music_queue._dirs()["done"] / request_file.name)
    assert dedup.pending_duplicate_lookup(artist="Massive Attack", title="Teardrop")["status"] == "no_match"


def test_private_search_only_checks_the_viewers_library_and_queue(queue_settings, monkeypatch):
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    monkeypatch.setattr(music_router, "require_auth", lambda req: {"sub": req.headers["X-Viewer"]})
    monkeypatch.setattr(music_router.personal_library, "enabled", lambda: True)

    async def provider(*_):
        return [{"title": "Massive Attack - Black Milk", "url": "https://www.youtube.com/watch?v=abcdefghijk"}]

    async def credentials(claims):
        return claims["sub"], "test-password"

    async def library(_query, *, user, password):
        assert password == "test-password"
        return [{"title": "Black Milk", "artist": "Massive Attack, Elizabeth Fraser", "albumArtist": "Massive Attack"}] if user == "alex" else []

    monkeypatch.setattr(music_router.ytdlp, "search", provider)
    monkeypatch.setattr(music_router.nav, "viewer_credentials", credentials)
    monkeypatch.setattr(music_router.nav, "search_tracks", library)
    request_id, _ = music_queue.write_request_file(
        "https://www.youtube.com/watch?v=abcdefghijk",
        custom_title="Massive Attack - Black Milk",
        nav_user="jenn",
    )

    with TestClient(app) as client:
        for viewer, state in [("alex", "in_library"), ("jenn", "requested"), ("sam", "")]:
            headers = {"X-Viewer": viewer}
            rows = client.get("/api/v1/music/search", params={"q": "Black Milk"}, headers=headers).json()["results"]
            assert rows[0]["request_state"] == state
            if state:
                response = client.post("/api/v1/music/request", json={
                    "url": rows[0]["url"], "custom_title": rows[0]["title"],
                }, headers=headers)
                assert response.status_code == 409
                assert response.json()["detail"]["request_state"] == state
        progress_url = f"/api/v1/music/queue/{request_id}/progress"
        assert client.get(progress_url, headers={"X-Viewer": "alex"}).status_code == 404
        assert client.get(progress_url, headers={"X-Viewer": "jenn"}).json() == {"state": "queued", "percent": 0}
        active = music_queue.read_status(request_id)
        music_queue.write_status(request_id, {**active, "status": "PROCESSING", "downloadPercent": 38.5})
        assert client.get(progress_url, headers={"X-Viewer": "jenn"}).json() == {"state": "active", "percent": 38.5}


def test_pending_csv_reserves_every_track(queue_settings):
    request_id = "csv_pending"
    request_file = music_queue._dirs()["inbox"] / f"{request_id}.txt"
    request_file.write_text("CSV:/tmp/list.csv:Import\n", encoding="utf-8")
    music_queue.write_initial_status(
        request_id,
        "CSV:/tmp/list.csv:Import",
        extra={"pendingTracks": [
            {"artist": "Portishead", "title": "Roads"},
            {"artist": "Massive Attack", "title": "Angel"},
        ]},
    )

    duplicate = dedup.pending_duplicate_lookup(artist="Portishead", title="Roads")
    assert duplicate["status"] == "exact_duplicate"
    assert duplicate["matched_request_id"] == request_id
    assert dedup.pending_duplicate_lookup(artist="Portishead", title="Glory Box")["status"] == "no_match"


@pytest.mark.parametrize("force", [False, True])
def test_library_duplicate_cannot_be_forced(force, monkeypatch):
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    monkeypatch.setattr(music_router, "require_auth", lambda _request: {"sub": "tester"})
    monkeypatch.setattr(music_router.music_dedup, "rebuild_index_if_needed", lambda: None)
    monkeypatch.setattr(music_router.music_dedup, "duplicate_lookup", lambda **_kwargs: {
        "status": "exact_duplicate",
        "identity": canonicalize(artist="Massive Attack", title="Teardrop"),
        "matched_path": "",
        "reason": "Same canonical artist/title/version",
    })

    response = TestClient(app).post("/api/v1/music/request", json={
        "url": "https://www.youtube.com/watch?v=abcdefghijk",
        "custom_title": "Massive Attack - Teardrop",
        "artist": "Massive Attack",
        "track": "Teardrop",
        "force": force,
    })

    assert response.status_code == 409
    assert response.json()["detail"]["message"] == "This song is already in your music library"


def test_pending_duplicate_is_rejected_before_queue_write(monkeypatch):
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    monkeypatch.setattr(music_router, "require_auth", lambda _request: {"sub": "tester"})
    monkeypatch.setattr(music_router.music_dedup, "rebuild_index_if_needed", lambda: None)
    monkeypatch.setattr(music_router.music_dedup, "duplicate_lookup", lambda **_kwargs: {
        "status": "no_match",
        "identity": canonicalize(artist="Massive Attack", title="Teardrop"),
    })
    monkeypatch.setattr(music_router.music_dedup, "pending_duplicate_lookup", lambda **_kwargs: {
        "status": "exact_duplicate",
        "matched_request_id": "queued-track",
        "matched_title": "Teardrop",
        "reason": "This song is already queued or downloading",
    })
    monkeypatch.setattr(
        music_router.mq,
        "write_request_file",
        lambda *_args, **_kwargs: pytest.fail("duplicate request reached queue write"),
    )

    response = TestClient(app).post("/api/v1/music/request", json={
        "url": "https://www.youtube.com/watch?v=abcdefghijk",
        "custom_title": "Massive Attack - Teardrop",
        "artist": "Massive Attack",
        "track": "Teardrop",
    })

    assert response.status_code == 409
    assert response.json()["detail"]["matched_request_id"] == "queued-track"


def test_csv_skips_library_and_in_file_duplicates(queue_settings, monkeypatch):
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    monkeypatch.setattr(music_router, "require_auth", lambda _request: {"sub": "tester"})
    monkeypatch.setattr(music_router.music_dedup, "rebuild_index_if_needed", lambda: None)
    monkeypatch.setattr(music_router.music_dedup, "pending_identities", lambda: [])
    monkeypatch.setattr(
        music_router.music_dedup,
        "pending_duplicate_lookup",
        lambda artist="", title="", **_kwargs: {
            "status": "no_match",
            "identity": canonicalize(artist=artist, title=title),
        },
    )

    def library_lookup(artist="", title="", **_kwargs):
        identity = canonicalize(artist=artist, title=title)
        if title == "Teardrop":
            return {"status": "exact_duplicate", "identity": identity, "matched_path": ""}
        return {"status": "no_match", "identity": identity}

    async def search(_query, _limit):
        return [{"title": _query.replace(" explicit", "")}]

    monkeypatch.setattr(music_router.music_dedup, "duplicate_lookup", library_lookup)
    monkeypatch.setattr(music_router.ytdlp, "search", search)

    response = TestClient(app).post(
        "/api/v1/music/requests/csv",
        files={"file": ("playlist.csv", b"artist,title\nPortishead,Roads\nPortishead,Roads\nMassive Attack,Teardrop\n", "text/csv")},
        data={"playlist_name": "Trip Hop"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["queued"] == 1
    assert {row["reason"] for row in payload["skipped"]} == {
        "Duplicate entry in this playlist",
        "Already in your music library",
    }
    status = music_queue.read_status(payload["request_id"])
    assert status["pendingTracks"] == [{"artist": "Portishead", "title": "Roads"}]


def test_spotify_analyzer_csv_preserves_identity_and_audio_features():
    content = (
        "\ufeff#,Song,Artist,BPM,Energy,Duration,Genres,Album,"
        "Spotify Track Id,ISRC,Dance,Acoustic,Instrumental,Valence\n"
        "1,Cold Out There,Jon Hopkins,160,9,03:54,\"idm, ambient\","
        "Opalescent,4z8MKWVvELtOmGNQuaTGQM,GBDDN9900067,39,93,92,3\n"
    ).encode("utf-8")

    tracks = csv_import.parse_tracks(content)

    assert tracks == [{
        "artist": "Jon Hopkins",
        "title": "Cold Out There",
        "album": "Opalescent",
        "duration": 234,
        "spotify_track_id": "4z8MKWVvELtOmGNQuaTGQM",
        "isrc": "GBDDN9900067",
        "genres": "idm, ambient",
        "bpm": "160",
        "energy": "9",
        "dance": "39",
        "acoustic": "93",
        "instrumental": "92",
        "valence": "3",
        "download": "1",
    }]


def test_song_column_csv_upload_queues_without_parallel_youtube_preflight(queue_settings, monkeypatch):
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    monkeypatch.setattr(music_router, "require_auth", lambda _request: {"sub": "tester"})
    monkeypatch.setattr(music_router.music_dedup, "rebuild_index_if_needed", lambda: None)
    monkeypatch.setattr(music_router.music_dedup, "pending_identities", lambda: [])
    monkeypatch.setattr(
        music_router.music_dedup,
        "duplicate_lookup",
        lambda artist="", title="", **_kwargs: {
            "status": "no_match",
            "identity": canonicalize(artist=artist, title=title),
        },
    )
    monkeypatch.setattr(
        music_router.music_dedup,
        "pending_duplicate_lookup",
        lambda artist="", title="", **_kwargs: {
            "status": "no_match",
            "identity": canonicalize(artist=artist, title=title),
        },
    )

    async def unexpected_search(*_args, **_kwargs):
        pytest.fail("CSV upload should not perform YouTube preflight searches")

    monkeypatch.setattr(music_router.ytdlp, "search", unexpected_search)
    response = TestClient(app).post(
        "/api/v1/music/requests/csv",
        files={
            "file": (
                "spotify.csv",
                b"Song,Artist,Duration,Album,Spotify Track Id,ISRC\nCold Out There,Jon Hopkins,03:54,Opalescent,spotify-id,isrc-id\n",
                "text/csv",
            )
        },
        data={"playlist_name": "Crab"},
    )

    assert response.status_code == 200
    assert response.json()["queued"] == 1
    queued_csv = music_queue._dirs()["uploads"] / f"{response.json()['request_id']}.csv"
    parsed = csv_import.parse_tracks(queued_csv.read_bytes())
    assert parsed[0]["title"] == "Cold Out There"
    assert parsed[0]["duration"] == 234
    assert parsed[0]["spotify_track_id"] == "spotify-id"


def test_csv_source_match_ranks_official_duration_match_over_first_result(monkeypatch):
    async def search(_query, limit=8):
        assert "Jon Hopkins Cold Out There Opalescent" == _query
        assert limit == 8
        return [
            {
                "title": "Cold Out There live cover",
                "uploader": "Someone",
                "duration": 410,
                "url": "https://www.youtube.com/watch?v=wrong",
            },
            {
                "title": "Jon Hopkins - Cold Out There (Official Audio)",
                "uploader": "Jon Hopkins - Topic",
                "duration": 234,
                "url": "https://www.youtube.com/watch?v=right",
            },
        ]

    monkeypatch.setattr(music_worker.ytdlp, "search", search)
    match = asyncio.run(music_worker._csv_source_match({
        "artist": "Jon Hopkins",
        "title": "Cold Out There",
        "album": "Opalescent",
        "duration": 234,
    }))

    assert match.confidence == "high"
    assert match.result["url"].endswith("right")


def test_csv_playlist_keeps_spotify_order_when_new_track_needs_scan_retry(monkeypatch):
    from app.services.media import navidrome as nav

    searches: dict[str, int] = {}
    updates: list[list[str]] = []

    async def no_wait(_seconds):
        return None

    async def start_scan():
        return True

    async def search(query, song_count=12, user=None, password=None):
        searches[query] = searches.get(query, 0) + 1
        if query == "Artist Two Song Two" and searches[query] == 1:
            return []
        track_id = {
            "Artist One Song One": "one",
            "Artist Two Song Two": "two",
            "Artist Three Song Three": "three",
        }[query]
        title = query.rsplit(" ", 2)[-2:]
        return [{
            "id": track_id,
            "artist": query.split(" Song ", 1)[0],
            "title": " ".join(title),
            "duration": 200,
        }]

    async def create(name, user=None, password=None):
        assert name == "Ordered"
        return "playlist-id"

    async def update(playlist_id, **kwargs):
        assert playlist_id == "playlist-id"
        updates.append(kwargs["add_track_ids"])
        return True

    monkeypatch.setattr(music_worker.asyncio, "sleep", no_wait)
    monkeypatch.setattr(nav, "start_scan", start_scan)
    monkeypatch.setattr(nav, "search_tracks", search)
    monkeypatch.setattr(nav, "create_playlist", create)
    monkeypatch.setattr(nav, "update_playlist", update)
    tracks = [
        {"artist": "Artist One", "title": "Song One", "duration": 200},
        {"artist": "Artist Two", "title": "Song Two", "duration": 200},
        {"artist": "Artist Three", "title": "Song Three", "duration": 200},
    ]

    result = asyncio.run(music_worker._create_csv_playlist("Ordered", tracks, "user", "pass", scan=True))

    assert result["created"] is True
    assert result["trackCount"] == 3
    assert updates == [["one", "two", "three"]]


@pytest.mark.asyncio
async def test_exportify_csv_import_reuses_verified_recording_across_private_libraries(queue_settings, monkeypatch, tmp_path):
    from mutagen.id3 import ID3
    from app.services.media import navidrome as nav
    from app.services.music import personal_library, tagger

    queue_settings.final_music_dir = tmp_path / "Music"
    queue_settings.user_media_root = queue_settings.final_music_dir / "Users"
    queue_settings.music_private_root = tmp_path / "PrivateMusic"
    monkeypatch.setattr(music_worker, "get_settings", lambda: queue_settings)
    monkeypatch.setattr(personal_library, "get_settings", lambda: queue_settings)
    monkeypatch.setattr(music_router, "require_auth", lambda req: {"sub": req.headers["x-test-user"]})
    monkeypatch.setattr(dedup, "rebuild_index_if_needed", lambda: None)
    jobs, downloaded, scans = [], [], []

    async def viewer(claims):
        return claims["sub"], "test-password"

    async def search(*args, **kwargs):
        return [
            {"title": "New Order - Blue Monday (Karaoke Remix)", "channel": "New Order", "duration": 449,
             "url": "https://www.youtube.com/watch?v=aaaaaaaaaaa"},
            {"title": "New Order - Blue Monday (Official Audio)", "channel": "New Order - Topic", "duration": 449,
             "url": "https://www.youtube.com/watch?v=bbbbbbbbbbb"},
        ]

    async def download(url, folder, **kwargs):
        downloaded.append(url)
        folder.mkdir(parents=True)
        # Four silent MPEG frames let mutagen write and read the embedded cover.
        (folder / "Wrong YouTube title.mp3").write_bytes((bytes.fromhex("fffb9064") + bytes(413)) * 4)
        return True, ""

    async def catalog(artist, title, *, album, duration, isrc, prefer_original):
        assert prefer_original is True
        assert (artist, title, album, isrc) == ("New Order", "Blue Monday", "Power, Corruption & Lies", "GB1234567890")
        return {"artist": artist, "recording_title": title, "album": album, "recording_mbid": "recording-id", "release_mbid": "release-id"}

    async def art(release_id):
        return b"\xff\xd8\xff\xd9"

    async def playlist(name, tracks, user, password, *, scan, existing_playlist_id=""):
        assert existing_playlist_id == ""
        assert name == "Spotify Import" and scan and len(tracks) == 1
        audio, = personal_library.folder_for(user).glob("*.mp3")
        tags = ID3(audio)
        assert (str(tags["TPE1"]), str(tags["TIT2"]), str(tags["TALB"])) == ("New Order", "Blue Monday", "Power, Corruption & Lies")
        assert tags.getall("APIC")
        scans.append(audio)
        return {"created": True, "trackCount": 1, "missing": []}

    monkeypatch.setattr(nav, "viewer_credentials", viewer)
    monkeypatch.setattr(music_worker.ytdlp, "search", search)
    monkeypatch.setattr(music_worker.ytdlp, "download", download)
    monkeypatch.setattr(tagger, "_mb_lookup", catalog)
    monkeypatch.setattr(tagger, "_fetch_art", art)
    monkeypatch.setattr(music_worker, "_create_csv_playlist", playlist)
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    csv = ('Track URI,Track Name,Artist Name(s),Album Name,Track Duration (ms),ISRC\n'
           'spotify:track:123456,Blue Monday,New Order,"Power, Corruption & Lies",449000,GB1234567890\n')
    for user in ("alice", "bob"):
        response = TestClient(app).post("/api/v1/music/requests/csv", headers={"x-test-user": user}, data={"playlist_name": "Spotify Import"},
                                        files={"file": ("spotify.csv", csv.encode(), "text/csv")})
        assert response.status_code == 200, response.text
        rid = response.json()["request_id"]
        jobs.append(rid)
        assert await music_worker._process_csv_request(rid, music_queue._dirs()["inbox"] / f"{rid}.txt")
    assert len(jobs) == 2 and downloaded == ["https://www.youtube.com/watch?v=bbbbbbbbbbb"]
    assert scans[0].samefile(scans[1])
    assert scans[0].parent != scans[1].parent


def test_metadata_selects_original_studio_release_and_rejects_the_wrong_recording():
    from app.services.music.tagger import select_recording

    def recording(ident, title, artist, length, releases):
        return {"id": ident, "title": title, "length": length,
                "artist-credit": [{"name": artist}], "releases": releases}

    def release(title, kind, date, secondary=()):
        return {"id": title, "title": title, "date": date, "status": "Official",
                "release-group": {"title": title, "primary-type": kind, "secondary-types": secondary}}

    rows = [
        recording("wrong-artist", "Blue Monday", "Cover Artist", 449_000, [release("Covers", "Album", "1980")]),
        recording("wrong-length", "Blue Monday", "New Order", 245_000, [release("Short Version", "Album", "1980")]),
        recording("original", "Blue Monday", "New Order", 449_000, [
            release("Compilation", "Album", "1990", ["Compilation"]),
            release("Studio Edition", "Album", "1983"),
        ]),
    ]
    match = select_recording(rows, "New Order", "Blue Monday", duration=448)
    assert (match["recording_mbid"], match["album"]) == ("original", "Studio Edition")
    assert select_recording(rows[:2], "New Order", "Blue Monday", duration=448) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("existing_album", ["", "[unknown album]"])
async def test_existing_music_backfill_previews_and_keeps_original_on_apply(tmp_path, monkeypatch, existing_album):
    import os

    from mutagen.id3 import ID3, TALB, TIT2, TPE1

    from app.services.music import backfill, tagger

    root = tmp_path / "Music"
    root.mkdir()
    track = root / "Artist - Song (Official Video).mp3"
    track.write_bytes((bytes.fromhex("fffb9064") + bytes(413)) * 4)
    tags = ID3()
    tags.add(TIT2(encoding=3, text="Song (Official Video)"))
    tags.add(TPE1(encoding=3, text="Artist"))
    if existing_album:
        tags.add(TALB(encoding=3, text=existing_album))
    tags.save(track)
    original = track.read_bytes()

    async def catalog(artist, title, *, album, duration, report_unavailable):
        assert album in {"", "Studio Record"} and report_unavailable
        assert (artist, title) == ("Artist", "Song")
        assert duration > 0
        return {"artist": artist, "recording_title": "Song", "album": "Studio Record", "release_mbid": "test"}

    async def artwork(_release):
        return b"\xff\xd8\xff\xd9"

    monkeypatch.setattr(tagger, "_mb_lookup", catalog)
    monkeypatch.setattr(tagger, "_fetch_art", artwork)
    backup = tmp_path / "backups"
    preview = await backfill.repair_track(track, root, None)
    assert preview["status"] == "preview" and preview["after"]["album"] == "Studio Record"
    assert preview["before"]["album"] == existing_album
    assert track.read_bytes() == original and not backup.exists()

    updated = await backfill.repair_track(track, root, backup)
    assert updated["status"] == "updated"
    assert (backup / track.name).read_bytes() == original
    assert str(ID3(track)["TALB"]) == "Studio Record"
    assert ID3(track).getall("APIC")
    assert (await backfill.repair_track(track, root, backup))["status"] == "review"

    tags = ID3(track)
    tags.add(TALB(encoding=3, text="Existing Compilation"))
    tags.save(track)
    edited = track.read_bytes()

    async def different_release(*args, **kwargs):
        return {"artist": "Artist", "recording_title": "Song", "album": "Studio Record", "release_mbid": "test"}

    monkeypatch.setattr(tagger, "_mb_lookup", different_release)
    album_review = await backfill.repair_track(track, root, tmp_path / "other-backups")
    assert album_review["status"] == "review"
    assert album_review["reason"] == "catalog match is on a different release"
    assert album_review["after"]["album"] == "Studio Record"
    assert track.read_bytes() == edited and not (tmp_path / "other-backups").exists()

    os.link(track, root / "Other user's track.mp3")
    assert (await backfill.repair_track(track, root, None))["reason"] == "file has hard links"


def _catalog_recording(id, artist, title, duration, album, *, secondary=(), comment=""):
    return {
        "id": id, "artist-credit": [{"name": artist}], "title": title, "length": duration * 1000,
        "disambiguation": comment, "releases": [{
            "id": id + "-release", "title": album, "status": "Official",
            "release-group": {"title": album, "primary-type": "Album", "secondary-types": secondary},
        }],
    }


@pytest.mark.asyncio
async def test_verified_artist_prefix_can_be_removed_without_catalog(tmp_path, monkeypatch):
    from mutagen.id3 import ID3, TIT2, TPE1

    from app.services.media import navidrome
    from app.services.music import backfill, tagger

    root = tmp_path / "Music"
    root.mkdir()
    track = root / "demo.mp3"
    track.write_bytes((bytes.fromhex("fffb9064") + bytes(413)) * 4)
    tags = ID3()
    tags.add(TIT2(encoding=3, text="DMA's - In the Air (Live)"))
    tags.add(TPE1(encoding=3, text="DMA’s"))
    tags.save(track)

    async def unavailable(*args, **kwargs):
        raise tagger.CatalogUnavailable("HTTP 503")

    monkeypatch.setattr(tagger, "_mb_lookup", unavailable)
    preview = await backfill.repair_track(track, root, None)
    assert preview["status"] == "preview"
    assert preview["changes"] == ["title"]
    assert preview["after"]["title"] == "In the Air (Live)"
    assert navidrome._song_public(preview["before"])["title"] == "In the Air (Live)"
    mismatched = {"title": "The Crystal Method - Busy Child", "artist": "Unofficial Remasters"}
    assert navidrome._song_public(mismatched)["title"] == mismatched["title"]
    applied = await backfill.repair_track(track, root, tmp_path / "backup")
    assert applied["status"] == "updated"
    assert str(ID3(track)["TIT2"]) == "In the Air (Live)"
    assert str(ID3(track)["TPE1"]) == "DMA’s"


def test_catalog_preserves_studio_album_and_guest_credit_can_match():
    from app.services.music.tagger import select_recording

    live = _catalog_recording("live", "Radiohead", "Creep", 239, "Alive In The 90's Vol. 3", secondary=["Live"])
    studio = _catalog_recording("studio", "Radiohead", "Creep", 238, "Pablo Honey")
    assert select_recording([live], "Radiohead", "Creep", "Pablo Honey", 239) is None
    assert select_recording([live, studio], "Radiohead", "Creep", "Pablo Honey", 239)["album"] == "Pablo Honey"

    mezzanine = _catalog_recording("angel", "Massive Attack", "Angel", 383, "Mezzanine")
    assert select_recording([mezzanine], "Massive Attack; Horace Andy", "Angel", "Mezzanine", 380)["recording_mbid"] == "angel"
    prodigy = _catalog_recording("breathe", "The Prodigy", "Breathe", 335, "The Fat of the Land")
    assert select_recording([prodigy], "The Prodigy", "Breathe", "The Fat of the Land - Expanded Edition", 335)["album"].endswith("Expanded Edition")


def test_fuzzy_music_match_requires_album_duration_and_unambiguous_recording():
    from app.services.music.tagger import select_recording

    original = _catalog_recording("original", "Radiohead", "No Surprises", 229, "OK Computer")
    alternate = _catalog_recording("alternate", "Radiohead", "No Surprises", 230, "OK Computer")
    result = select_recording([original], "Radiohead", "No Suprises", "OK Computer", 229)
    assert result["match_kind"] == "fuzzy"
    assert select_recording([original], "Radiohead", "No Suprises", "Unknown album", 229) is None
    assert select_recording([original], "Radiohead", "No Suprises", "OK Computer", 250) is None
    assert select_recording([original, alternate], "Radiohead", "No Suprises", "OK Computer", 229) is None

    dare = _catalog_recording("dare", "Gorillaz", "DARE", 244, "Demon Days")
    assert select_recording([dare], "Gorillaz", "DARE (Dare refix)", "DARE", 214) is None
    dm_as = _catalog_recording("in-the-air", "DMAs", "In the Air", 243, "For Now")
    assert select_recording([dm_as], "DMA’s", "In the Air", "For Now", 243)["recording_mbid"] == "in-the-air"


@pytest.mark.asyncio
async def test_catalog_search_falls_back_to_fuzzy_query_and_reports_unavailable(monkeypatch):
    import httpx
    from app.services.music import tagger

    queries = []
    original = _catalog_recording("original", "Radiohead", "No Surprises", 229, "OK Computer")

    async def search(_client, query):
        queries.append(query)
        return [original] if "~1" in query else []

    monkeypatch.setattr(tagger, "_search_musicbrainz", search)
    result = await tagger._mb_lookup("Radiohead", "No Suprises", album="OK Computer", duration=229)
    assert len(queries) == 3
    assert 'release:"OK Computer"' in queries[0]
    assert result["match_kind"] == "fuzzy"

    async def unavailable(*args):
        raise httpx.ConnectError("test catalog outage")

    monkeypatch.setattr(tagger, "_search_musicbrainz", unavailable)
    with pytest.raises(tagger.CatalogUnavailable, match="ConnectError"):
        await tagger._mb_lookup("Radiohead", "No Surprises", report_unavailable=True)


@pytest.mark.asyncio
async def test_musicbrainz_retries_temporary_failure(monkeypatch):
    import httpx
    from app.services.music import tagger

    delays = []
    statuses = iter([503, 200])

    async def sleep(delay):
        delays.append(delay)

    def send(request):
        return httpx.Response(next(statuses), headers={"Retry-After": "3"}, json={"recordings": [{"id": "track"}]})

    monkeypatch.setattr(tagger, "_MB_LAST_REQUEST", 0.0)
    monkeypatch.setattr(tagger.asyncio, "sleep", sleep)
    async with httpx.AsyncClient(transport=httpx.MockTransport(send)) as client:
        assert await tagger._search_musicbrainz(client, "recording:track") == [{"id": "track"}]
    assert delays == [3.0]


@pytest.mark.asyncio
async def test_backfill_reuses_existing_album_tags_without_rewriting_track_artist(tmp_path, monkeypatch):
    from mutagen.id3 import ID3, TIT2, TPE1

    from app.services.music import album_groups, backfill, tagger

    root = tmp_path / "Music"
    root.mkdir()

    def track(filename, group, artist="Massive Attack"):
        path = root / filename
        path.write_bytes((bytes.fromhex("fffb9064") + bytes(413)) * 4)
        tags = ID3()
        tags.add(TIT2(encoding=3, text=path.stem))
        tags.add(TPE1(encoding=3, text=artist))
        tags.save(path)
        album_groups.write(path, group)
        return path

    canonical = album_groups.AlbumTags("Mezzanine", "Massive Attack", release_date="1998")
    track("Angel.mp3", canonical)
    track("Teardrop.mp3", canonical)
    stray = track("Dissolved Girl.mp3", album_groups.AlbumTags("MEZZANINE"),
                  artist="Massive Attack; Sarah Jay Hawley")
    deluxe = album_groups.AlbumTags("Mezzanine (Deluxe Edition)", "Massive Attack", release_date="2019")
    track("Exchange.mp3", deluxe)
    candidates = album_groups.AlbumIndex(root)

    async def unavailable(*args, **kwargs):
        pytest.fail("a local album repair should not call MusicBrainz")

    monkeypatch.setattr(tagger, "_mb_lookup", unavailable)
    original = stray.read_bytes()
    preview = await backfill.repair_track(stray, root, None, candidates, local_albums_only=True)
    assert preview["match"] == "existing album"
    assert set(preview["changes"]) == {"album", "album_artist", "release_date"}
    assert stray.read_bytes() == original
    album_backup = tmp_path / "Originals"
    result = await backfill.repair_track(stray, root, album_backup, candidates, local_albums_only=True)
    assert result["status"] == "updated"
    assert (album_backup / stray.name).read_bytes() == original
    assert album_groups.read(stray) == canonical
    assert str(ID3(stray)["TPE1"]) == "Massive Attack; Sarah Jay Hawley"
    unchanged = await backfill.repair_track(stray, root, None, album_groups.AlbumIndex(root), local_albums_only=True)
    assert unchanged["status"] == "unchanged"

    source = root / "incoming.mp3"
    choose = album_groups.choose
    assert choose(album_groups.AlbumTags("Mezzanin"), "Massive Attack", {"album": "Mezzanine"},
                  candidates, source=source) == canonical
    assert choose(deluxe, "Massive Attack", {"album": "Mezzanine"}, candidates, source=source) is None
    assert choose(album_groups.AlbumTags("Eleven Promos"), "Massive Attack", {"album": "Mezzanine"},
                  candidates, source=source) is None
    assert choose(album_groups.AlbumTags("Mezzanine"), "Other artist", None, candidates, source=source) is None

    tagged_release = album_groups.AlbumTags("OK Computer", "Radiohead",
                                           "59211ea4-ffd2-4ad9-9a4a-f58f351d7042")
    track("No Surprises.mp3", tagged_release, artist="Radiohead")
    candidates = album_groups.AlbumIndex(root)
    assert choose(album_groups.AlbumTags("Mislabeled", release_mbid=tagged_release.release_mbid),
                  "Radiohead", None, candidates, source=source) == tagged_release
    assert choose(album_groups.AlbumTags("OK Computer", release_mbid="different-edition"),
                  "Radiohead", None, candidates, source=source) is None

    async def catalog(*args, **kwargs):
        return {"artist": "Radiohead", "recording_title": "Karma Police", "album": "OK Computer",
                "release_mbid": tagged_release.release_mbid, "recording_mbid": "karma-police"}

    async def art(_release):
        return b"\xff\xd8\xff\xd9"

    monkeypatch.setattr(tagger, "_mb_lookup", catalog)
    monkeypatch.setattr(tagger, "_fetch_art", art)
    staged = track("Karma Police.mp3", album_groups.AlbumTags(), artist="Radiohead")
    prepared = await tagger.prepare_youtube_audio(staged, album_library=candidates)
    assert prepared["album"] == "OK Computer"
    assert album_groups.read(staged) == tagged_release


@pytest.mark.asyncio
async def test_migration_repairs_corroborated_youtube_credit_without_catalog(tmp_path, monkeypatch):
    from mutagen.id3 import ID3, TALB, TIT2, TPE1, TPE2

    from app.services.music import backfill, tagger

    root = tmp_path / "Music"
    root.mkdir()
    track = root / "The Crystal Method - Busy Child (Unofficial remaster).mp3"
    track.write_bytes((bytes.fromhex("fffb9064") + bytes(413)) * 4)
    tags = ID3()
    tags.add(TIT2(encoding=3, text=track.stem))
    tags.add(TPE1(encoding=3, text="Unofficial Remasters"))
    tags.add(TPE2(encoding=3, text="Unofficial Remasters"))
    tags.add(TALB(encoding=3, text="Vegas"))
    tags.save(track)
    original = track.read_bytes()

    async def unexpected_lookup(*args, **kwargs):
        pytest.fail("the corroborated identity and established album need no catalog lookup")

    monkeypatch.setattr(tagger, "_mb_lookup", unexpected_lookup)
    preview = await backfill.repair_track(track, root, None, migration=True)
    assert preview["status"] == "preview"
    assert set(preview["changes"]) == {"artist", "title", "album_artist"}
    assert track.read_bytes() == original

    backup = tmp_path / "originals"
    result = await backfill.repair_track(track, root, backup, migration=True)
    assert result["status"] == "updated"
    assert (backup / track.name).read_bytes() == original
    repaired = ID3(track)
    assert str(repaired["TPE1"]) == str(repaired["TPE2"]) == "The Crystal Method"
    assert str(repaired["TIT2"]) == "Busy Child"
    assert str(repaired["TALB"]) == "Vegas"
    assert (await backfill.repair_track(track, root, backup, migration=True))["status"] == "unchanged"
    assert backfill.legacy_identity(track, "Unofficial Remasters", "Unrelated title") is None


def test_identical_legacy_migration_copies_share_storage_without_merging_libraries(queue_settings, monkeypatch, tmp_path):
    from app.services.music import personal_library
    queue_settings.music_private_root = tmp_path / 'PrivateMusic'
    monkeypatch.setattr(personal_library, 'get_settings', lambda: queue_settings)
    paths = []
    for name in ['alice/Breathe.flac', 'bob/Artist - Breathe.flac', '_recordings/source.flac', 'charlie/Other.flac']:
        path = queue_settings.music_private_root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b'recording' if 'charlie' not in name else b'different')
        paths.append(path)
    legacy = tmp_path / 'legacy.flac'
    legacy.write_bytes(b'recording')
    source = personal_library.share_identical_audio(legacy)
    assert all(path.samefile(source) for path in paths[:3])
    assert not legacy.samefile(source)
    assert paths[3].read_bytes() == b'different'
    paths[1].unlink()
    assert paths[0].read_bytes() == paths[2].read_bytes() == b'recording'


@pytest.mark.asyncio
async def test_url_request_reuses_other_user_audio_before_downloading_and_preserves_versions(queue_settings, monkeypatch, tmp_path):
    from app.services.music import personal_library
    queue_settings.final_music_dir = tmp_path / 'Music'
    queue_settings.user_media_root = tmp_path / 'Music/Users'
    queue_settings.music_private_root = tmp_path / 'PrivateMusic'
    monkeypatch.setattr(music_worker, 'get_settings', lambda: queue_settings)
    monkeypatch.setattr(personal_library, 'get_settings', lambda: queue_settings)
    monkeypatch.setattr(dedup, 'rebuild_index_if_needed', lambda: None)
    existing = queue_settings.music_private_root / 'alice/Breathe.flac'
    existing.parent.mkdir(parents=True)
    existing.write_bytes(b'existing recording')
    dedup.add_track('The Prodigy', 'Breathe', str(existing), 'personal')
    scans, downloads = [], []
    async def scan(rid): scans.append(rid)
    async def download(*args, **kwargs):
        downloads.append(args)
        return False, 'test stops before network'
    monkeypatch.setattr(music_worker, '_trigger_navidrome_scan', scan)
    monkeypatch.setattr(music_worker.ytdlp, 'download', download)
    for title in ['Breathe', 'Breathe (Live)']:
        rid, request = music_queue.write_request_file('https://www.youtube.com/watch?v=abcdefghijk',
            custom_title=title, nav_user='bob', status_extra={'libraryUser': 'bob',
            'requestIdentity': canonicalize(artist='The Prodigy', title=title)})
        # Separate source IDs: same audio URL intentionally reuses its cache.
        status = music_queue.read_status(rid)
        status['youtube_id'] = 'abcdefghijk' if title == 'Breathe' else 'bbbbbbbbbbb'
        music_queue.write_status(rid, status)
        ok = await music_worker._process_url_request(rid, request)
        if title == 'Breathe':
            assert ok and not downloads and scans == [rid]
            saved = music_queue.read_status(rid)
            assert saved['message'] == 'Added existing recording to your library'
            from pathlib import Path
            assert Path(saved['imported_paths'][0]).samefile(existing)
        else:
            assert not ok and len(downloads) == 1


def test_index_uses_embedded_artist_for_title_only_migrated_filenames(queue_settings, tmp_path):
    from mutagen.id3 import ID3, TIT2, TPE1
    queue_settings.final_music_dir = tmp_path / 'Music'
    queue_settings.user_media_root = tmp_path / 'Music/Users'
    queue_settings.music_private_root = tmp_path / 'PrivateMusic'
    path = queue_settings.music_private_root / 'alice/Breathe.mp3'
    path.parent.mkdir(parents=True)
    path.write_bytes((bytes.fromhex('fffb9064') + bytes(413)) * 4)
    tags = ID3(); tags.add(TIT2(encoding=3, text='Breathe')); tags.add(TPE1(encoding=3, text='The Prodigy')); tags.save(path)
    dedup.rebuild_index_if_needed(ttl_hours=0)
    assert dedup.duplicate_lookup(artist='The Prodigy', title='Breathe')['matched_path'] == str(path)


def test_csv_progress_tracks_whole_import(queue_settings):
    rid = "csv_progress"
    music_queue.write_status(rid, {"status": "PROCESSING"})
    report = music_worker._progress_writer(rid, 1, 4)
    report(50)
    assert music_queue.read_status(rid)["downloadPercent"] == 36.8
    report(100)
    assert music_queue.read_status(rid)["downloadPercent"] == 49


def test_older_csv_review_is_private_and_can_add_a_match_once(queue_settings, monkeypatch):
    rid = "csv_review"
    track_file = music_queue._dirs()["uploads"] / f"{rid}.csv"
    track_file.write_bytes(csv_import.serialize_tracks([{"artist": "One", "title": "Missing song"}]))
    music_queue.write_status(rid, {
        "status": "DONE", "title": "Older playlist", "nav_user": "alice",
        "csvPlaylist": {"playlistId": "playlist-1", "missing": ["One - Missing song"]},
    })
    additions = []

    async def credentials(claims):
        return claims["sub"], "test"

    async def get_song(path, args, *, user, password):
        assert user == "alice"
        return {"song": {"id": args["id"]}}

    async def playlist(playlist_id, **kwargs):
        assert playlist_id == "playlist-1"
        return {"owner": "alice", "tracks": []}

    async def add(playlist_id, *, add_track_ids, **kwargs):
        additions.extend(add_track_ids)
        return True

    monkeypatch.setattr(music_router, "require_auth", lambda req: {"sub": req.headers["x-viewer"]})
    monkeypatch.setattr(music_router.nav, "viewer_credentials", credentials)
    monkeypatch.setattr(music_router.nav, "_get", get_song)
    monkeypatch.setattr(music_router.nav, "playlist_detail", playlist)
    monkeypatch.setattr(music_router.nav, "update_playlist", add)
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    client = TestClient(app)
    base = f"/api/v1/music/queue/{rid}/csv-review"
    alice, bob = {"x-viewer": "alice"}, {"x-viewer": "bob"}
    assert client.get(base, headers=bob).status_code == 404
    assert client.post(base + "/0", headers=bob, json={"track_id": "mine"}).status_code == 404
    assert client.get(base, headers=alice).json()["items"][0]["title"] == "Missing song"
    for _ in range(2):
        assert client.post(base + "/0", headers=alice, json={"track_id": "mine"}).status_code == 200
    assert additions == ["mine"]
    assert client.get(base, headers=alice).json()["items"][0]["resolved"] is True
