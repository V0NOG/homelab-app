import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.services.music import duplicates
from app.services.music import recommendations as recs
from app.services.music.track_identity import clean_youtube_title
from app.routers import music as music_router
from app.services.music import worker as music_worker


def repo_root() -> Path:
    current = Path(__file__).resolve()
    for parent in current.parents:
        if (parent / "backend" / "app").is_dir() and (parent / "frontend").is_dir():
            return parent
        if (parent / "app").is_dir() and (parent / "frontend").is_dir():
            return parent
    raise RuntimeError("Could not locate project root")


def _settings(tmp_path: Path):
    return SimpleNamespace(
        app_user_data_dir=tmp_path / "userdata",
        music_recommendations_enabled=True,
        music_recommendations_ttl_seconds=1800,
        music_recommendation_provider="",
        music_preview_auto_search_enabled=True,
        music_preview_search_concurrency=1,
        music_preview_cache_ttl_seconds=3600,
        music_preview_negative_cache_ttl_seconds=60,
        lastfm_api_key="",
        listenbrainz_token="",
        navidrome_url="",
        navidrome_user="",
        navidrome_password="",
        musicreq_base_dir=tmp_path / "musicreq",
    )


@pytest.fixture(autouse=True)
def isolated_recommendations(tmp_path, monkeypatch):
    settings = _settings(tmp_path)
    for d in ("inbox", "done", "failed", "retry", "status", "staging", "uploads"):
        (settings.musicreq_base_dir / d).mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(recs, "get_settings", lambda: settings)
    recs._CACHE.clear()
    recs._SEED_CACHE.clear()
    recs._PLAYLIST_CACHE.clear()
    recs._ITEM_CACHE.clear()
    recs._PREVIEW_TASKS.clear()
    recs._PREVIEW_SEM = None
    yield settings
    recs._CACHE.clear()
    recs._SEED_CACHE.clear()
    recs._PLAYLIST_CACHE.clear()
    recs._ITEM_CACHE.clear()
    recs._PREVIEW_TASKS.clear()
    recs._PREVIEW_SEM = None


def test_normalized_library_matching_is_case_insensitive(monkeypatch):
    async def fake_search(query, song_count=25, user=None, password=None):
        return [{"id": "s1", "title": "Numb", "artist": "Linkin Park", "album": "Meteora", "duration": 185}]

    monkeypatch.setattr(recs.nav, "search_tracks", fake_search)
    item = {
        "type": "track",
        "artist": {"name": "linkin park"},
        "album": {"name": "meteora"},
        "track": {"name": "NUMB", "duration": 184},
    }
    result = asyncio.run(recs.library_match(item))
    assert result["status"] == "in_library"
    assert result["trackId"] == "s1"


def test_library_matching_rejects_provider_title_noise(monkeypatch):
    async def fake_search(query, song_count=25, user=None, password=None):
        return [{
            "id": "s2",
            "title": "Dreams",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
        }]

    monkeypatch.setattr(recs.nav, "search_tracks", fake_search)
    item = {
        "type": "track",
        "artist": {"name": "Fleetwood Mac"},
        "album": {"name": "Rumours (Deluxe)"},
        "track": {"name": "Dreams (2004 Remaster) [Official Audio]"},
    }

    result = asyncio.run(recs.library_match(item))

    assert result["status"] == "in_library"
    assert result["trackId"] == "s2"


def test_identity_match_text_removes_feature_and_edition_labels():
    assert recs.identity_match_text("Borderline (Album Version) ft. Guest", title=True) == "borderline"


def test_music_request_ids_accept_generated_soulseek_names():
    rid = "d82b9d363628_slskdmarx2kElvis_Presley_-_If_I_Can_Dream_-_01_-_Burning_Lovemp3"
    assert music_router._validate_rid(rid) == rid
    with pytest.raises(HTTPException):
        music_router._validate_rid("../bad")


def test_library_matching_handles_empty_album_object(monkeypatch):
    async def fake_search(query, song_count=25, user=None, password=None):
        assert query == "Nirvana Smells Like Teen Spirit"
        return []

    monkeypatch.setattr(recs.nav, "search_tracks", fake_search)
    item = {
        "type": "track",
        "artist": {"id": "", "name": "Nirvana"},
        "album": {"id": "", "name": ""},
        "track": {"id": "", "name": "Smells Like Teen Spirit", "duration": 0},
    }
    result = asyncio.run(recs.library_match(item))
    assert result["status"] == "missing"


def test_diversity_caps_artist_and_album():
    items = []
    for idx in range(6):
        items.append({
            "id": f"a{idx}",
            "artist": {"name": "Same Artist"},
            "album": {"name": "Same Album"},
            "track": {"name": f"Song {idx}"},
            "score": 100 - idx,
        })
    items.append({"id": "b", "artist": {"name": "Other"}, "album": {"name": "Other"}, "track": {"name": "Track"}, "score": 50})
    out = recs._diverse(items, limit=10)
    assert len([i for i in out if i["artist"]["name"] == "Same Artist"]) == 2
    assert any(i["artist"]["name"] == "Other" for i in out)


def test_playlist_recommendations_follow_dominant_theme(isolated_recommendations, monkeypatch):
    isolated_recommendations.music_preview_auto_search_enabled = False

    class FakeProvider(recs.NullRecommendationProvider):
        id = "fake"

        async def get_similar_tracks(self, artist, track, limit=8):
            if track == "Seed One":
                return [{"artist": "Related Artist", "track": "Consensus Song"}]
            return [
                {"artist": "Related Artist", "track": "Consensus Song"},
                {"artist": "Other Artist", "track": "Single Vote"},
            ]

        async def get_similar_artists(self, artist, limit=8):
            return [
                {"artist": "Bridge Artist", "reason": f"Similar to {artist}"},
                {"artist": f"Only {artist}", "reason": f"Similar to {artist}"},
            ]

        async def get_recommended_tracks(self, artist, limit=8):
            return [{"artist": artist, "track": "Artist Deep Cut"}]

    async def fake_random(count, user=None, password=None):
        return [
            {"id": "local-fit", "title": "Local Theme Match", "artist": "Local Artist", "album": "Local Album", "genre": "Trip Hop"},
            {"id": "local-wrong", "title": "Wrong Genre", "artist": "Elsewhere", "album": "Other", "genre": "Country"},
        ]

    async def fake_search(query, song_count=25, user=None, password=None):
        return []

    monkeypatch.setattr(recs, "provider", lambda: FakeProvider())
    monkeypatch.setattr(recs.nav, "random_songs", fake_random)
    monkeypatch.setattr(recs.nav, "search_tracks", fake_search)
    playlist = {
        "id": "playlist-1",
        "name": "Night Drive",
        "tracks": [
            {"id": "one", "title": "Seed One", "artist": "Massive Attack", "album": "A", "genre": "Trip Hop"},
            {"id": "two", "title": "Seed Two", "artist": "Portishead", "album": "B", "genre": "Trip Hop"},
        ],
    }

    payload = asyncio.run(recs.generate_from_playlist({"sub": "listener"}, playlist))
    items = payload["sections"][0]["items"]
    titles = [item["track"]["name"] for item in items]
    assert payload["playlist"]["theme"]["genres"] == ["Trip Hop"]
    assert "Consensus Song" in titles
    assert "Local Theme Match" in titles
    assert "Wrong Genre" not in titles
    consensus = next(item for item in items if item["track"]["name"] == "Consensus Song")
    assert "matched 2 playlist seeds" in consensus["reason"]
    bridge = next(item for item in items if item["artist"]["name"] == "Bridge Artist")
    assert "connects 2 playlist songs" in bridge["reason"]


def test_empty_playlist_discovers_external_songs_without_favourites(isolated_recommendations, monkeypatch):
    isolated_recommendations.music_preview_auto_search_enabled = False

    class Catalogue(recs.DeezerRecommendationProvider):
        async def get_trending_tracks(self, limit=20):
            return [{"artist": "New Artist", "track": "New Song"}]

    async def credentials(claims): return "listener", "password"
    async def no_songs(*args, **kwargs): return []
    async def missing(item, **kwargs): return {"status": "missing"}
    monkeypatch.setattr(recs, "provider", lambda: Catalogue())
    monkeypatch.setattr(recs.nav, "viewer_credentials", credentials)
    monkeypatch.setattr(recs.nav, "starred_tracks", no_songs)
    monkeypatch.setattr(recs.nav, "random_songs", no_songs)
    monkeypatch.setattr(recs, "library_match", missing)

    result = asyncio.run(recs.generate_from_playlist({"sub": "listener"}, {"id": "empty", "name": "New mix", "tracks": []}))
    assert result["playlist"]["trackCount"] == 0
    assert any(item["track"]["name"] == "New Song" and item["libraryStatus"] != "in_library"
               for section in result["sections"] for item in section["items"])


def test_csv_import_adds_to_owned_playlist_without_creating_or_duplicating(monkeypatch):
    async def resolve(tracks, user, password): return ["owned", "new"], []
    async def detail(pid, **kwargs): return {"id": pid, "owner": "alice", "tracks": [{"id": "owned"}]}
    async def add(pid, **kwargs):
        assert pid == "existing"
        assert kwargs["add_track_ids"] == ["new"]
        return True
    async def no_create(*args, **kwargs): raise AssertionError("must not create another playlist")
    monkeypatch.setattr(music_worker, "_resolve_navidrome_playlist_ids", resolve)
    monkeypatch.setattr(recs.nav, "playlist_detail", detail)
    monkeypatch.setattr(recs.nav, "update_playlist", add)
    monkeypatch.setattr(recs.nav, "create_playlist", no_create)
    result = asyncio.run(music_worker._create_csv_playlist("Mix", [{}, {}], "alice", "pass", scan=False, existing_playlist_id="existing"))
    assert result["playlistId"] == "existing"
    assert result["trackCount"] == 1


def test_csv_import_rechecks_playlist_ownership_before_writing(monkeypatch):
    async def resolve(tracks, user, password): return ["new"], []
    async def detail(pid, **kwargs): return {"id": pid, "owner": "someone-else", "tracks": []}
    async def no_write(*args, **kwargs): raise AssertionError("must not write to someone else's playlist")
    monkeypatch.setattr(music_worker, "_resolve_navidrome_playlist_ids", resolve)
    monkeypatch.setattr(recs.nav, "playlist_detail", detail)
    monkeypatch.setattr(recs.nav, "update_playlist", no_write)
    monkeypatch.setattr(recs.nav, "create_playlist", no_write)
    result = asyncio.run(music_worker._create_csv_playlist("Mix", [{}], "alice", "pass", scan=False, existing_playlist_id="existing"))
    assert result["created"] is False
    assert result["error"] == "Playlist ownership changed"


def test_feedback_and_hidden_recommendations_are_per_user():
    item = {"id": "rec1", "type": "track", "artist": {"name": "A"}, "album": {"name": "B"}, "track": {"name": "C"}}
    recs.record_feedback("user-a", item, "hidden")
    assert "rec1" in recs.hidden_ids("user-a")
    assert "rec1" not in recs.hidden_ids("user-b")


def test_missing_recommendation_library_checks_are_concurrent(monkeypatch):
    class FakeProvider(recs.NullRecommendationProvider):
        id = "fake"

        async def get_recommended_tracks(self, artist, limit=8):
            return [{"artist": artist, "track": f"Track {index}"} for index in range(5)]

        async def get_recommended_albums(self, artist, limit=6):
            return []

        async def get_similar_artists(self, artist, limit=8):
            return []

    active = 0
    peak = 0

    async def fake_match(item, user=None, password=None):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.01)
        active -= 1
        return {"status": "missing"}

    monkeypatch.setattr(recs, "provider", lambda: FakeProvider())
    monkeypatch.setattr(recs, "library_match", fake_match)

    groups = asyncio.run(recs._discover_missing("listener", ["Artist"], None, None))

    assert peak > 1
    assert len(groups[0]["items"]) == 5


def test_preview_ranking_prefers_official_audio_and_rejects_full_album():
    candidates = [
        {"title": "Linkin Park - Numb Full Album Compilation", "uploader": "random", "duration": 3600, "url": "https://www.youtube.com/watch?v=aaaaaaaaaaa"},
        {"title": "Numb (Official Audio) - Linkin Park", "uploader": "Linkin Park", "duration": 186, "url": "https://www.youtube.com/watch?v=bbbbbbbbbbb"},
    ]
    match = recs.rank_preview_candidates("Linkin Park", "Numb", "Meteora", 185, candidates)
    assert match.confidence == "high"
    assert match.result["url"].endswith("bbbbbbbbbbb")


def test_youtube_title_cleanup_removes_hq_suffix_noise():
    assert clean_youtube_title("Artist - Song - HQ!") == "Artist - Song"
    assert clean_youtube_title("Song | HQ!") == "Song"
    assert clean_youtube_title("Song (Official Audio Stream)") == "Song"


def test_duplicate_groups_and_quarantine(tmp_path, monkeypatch):
    settings = _settings(tmp_path)
    music = tmp_path / "Music"
    users = tmp_path / "Users"
    music.mkdir()
    users.mkdir()
    one = music / "Artist - Song.mp3"
    two = music / "Artist - Song HQ!.mp3"
    one.write_bytes(b"one")
    two.write_bytes(b"two")
    settings.final_music_dir = music
    settings.user_media_root = users
    monkeypatch.setattr(duplicates, "get_settings", lambda: settings)

    groups = duplicates.duplicate_groups()
    assert len(groups) == 1
    dup = next(item for item in groups[0]["items"] if not item["recommendedKeep"])
    result = duplicates.quarantine_duplicate(dup["id"])
    assert result["ok"] is True
    assert not two.exists() or not one.exists()


def test_library_repair_search_is_fuzzy(tmp_path, monkeypatch):
    settings = _settings(tmp_path)
    music = tmp_path / "Music"
    users = tmp_path / "Users"
    music.mkdir()
    users.mkdir()
    song = music / "Massive Attack - Teardrop.mp3"
    song.write_bytes(b"song")
    settings.final_music_dir = music
    settings.user_media_root = users
    monkeypatch.setattr(duplicates, "get_settings", lambda: settings)
    duplicates.invalidate_cache()

    results = duplicates.library_search("masive atack teardrp", refresh=True)
    assert results
    assert results[0]["filename"] == "Massive Attack - Teardrop.mp3"


def test_duplicate_groups_skip_missing_cached_files(tmp_path, monkeypatch):
    settings = _settings(tmp_path)
    music = tmp_path / "Music"
    users = tmp_path / "Users"
    music.mkdir()
    users.mkdir()
    one = music / "Artist - Song.mp3"
    two = music / "Artist - Song HQ!.mp3"
    one.write_bytes(b"one")
    two.write_bytes(b"two")
    settings.final_music_dir = music
    settings.user_media_root = users
    monkeypatch.setattr(duplicates, "get_settings", lambda: settings)
    duplicates.invalidate_cache()
    assert duplicates.duplicate_groups(refresh=True)

    two.unlink()
    assert duplicates.duplicate_groups(cached_only=True) == []


def test_duplicate_scan_dedupes_overlapping_roots_and_skips_appledouble(tmp_path, monkeypatch):
    settings = _settings(tmp_path)
    music = tmp_path / "Music"
    music.mkdir()
    one = music / "Artist - Song.mp3"
    two = music / "Artist - Song HQ!.mp3"
    sidecar = music / "._Artist - Song.mp3"
    one.write_bytes(b"one")
    two.write_bytes(b"two")
    sidecar.write_bytes(b"sidecar")
    settings.final_music_dir = music
    settings.user_media_root = music
    monkeypatch.setattr(duplicates, "get_settings", lambda: settings)
    duplicates.invalidate_cache()

    groups = duplicates.duplicate_groups(refresh=True)
    assert len(groups) == 1
    items = groups[0]["items"]
    ids = [item["id"] for item in items]
    assert len(items) == 2
    assert len(ids) == len(set(ids))
    assert not any(item["filename"].startswith("._") for item in items)


def test_medium_and_low_preview_confidence_boundaries():
    medium = recs.rank_preview_candidates(
        "Artist", "Song", "", 0,
        [{"title": "Artist Song lyrics", "uploader": "fan", "duration": 180, "url": "https://www.youtube.com/watch?v=ccccccccccc"}],
    )
    low = recs.rank_preview_candidates(
        "Artist", "Song", "", 180,
        [{"title": "Different Track live cover", "uploader": "fan", "duration": 900, "url": "https://www.youtube.com/watch?v=ddddddddddd"}],
    )
    assert medium.confidence == "medium"
    assert low.confidence == "low"


def test_preview_lookup_uses_youtube_search_but_never_downloads(monkeypatch):
    calls = {"search": 0, "download": 0}

    async def fake_search(query, limit=5):
        calls["search"] += 1
        assert "Linkin Park - Numb" in query
        return [{"title": "Linkin Park - Numb Official Audio", "uploader": "Linkin Park", "duration": 185, "url": "https://www.youtube.com/watch?v=eeeeeeeeeee"}]

    async def fake_download(*args, **kwargs):
        calls["download"] += 1
        raise AssertionError("preview lookup must not download")

    monkeypatch.setattr(recs.ytdlp, "search", fake_search)
    monkeypatch.setattr(recs.ytdlp, "download", fake_download)
    item = {"type": "track", "artist": {"name": "Linkin Park"}, "album": {"name": "Meteora"}, "track": {"name": "Numb", "duration": 185}}
    preview = asyncio.run(recs.lookup_preview(item, force=True))
    assert preview["status"] == "available"
    assert calls == {"search": 1, "download": 0}


def test_preview_lookup_tries_fallback_queries_until_high_confidence(monkeypatch):
    queries = []

    async def fake_search(query, limit=5):
        queries.append(query)
        if len(queries) == 1:
            return [{"title": "Different Track live cover", "uploader": "fan", "duration": 900, "url": "https://www.youtube.com/watch?v=ggggggggggg"}]
        return [{"title": "Linkin Park - Numb Official Audio", "uploader": "Linkin Park", "duration": 185, "url": "https://www.youtube.com/watch?v=hhhhhhhhhhh"}]

    async def fake_download(*args, **kwargs):
        raise AssertionError("preview fallback search must not download")

    monkeypatch.setattr(recs.ytdlp, "search", fake_search)
    monkeypatch.setattr(recs.ytdlp, "download", fake_download)
    item = {"type": "track", "artist": {"name": "Linkin Park"}, "album": {"name": "Meteora"}, "track": {"name": "Numb", "duration": 185}}
    preview = asyncio.run(recs.lookup_preview(item, force=True))
    assert preview["status"] == "available"
    assert len(queries) == 2
    assert "official audio" in queries[0]


def test_cached_preview_prevents_repeated_search(monkeypatch):
    calls = {"search": 0}

    async def fake_search(query, limit=5):
        calls["search"] += 1
        return [{"title": "Artist - Song Official Audio", "uploader": "Artist", "duration": 180, "url": "https://www.youtube.com/watch?v=ffffffffff0"}]

    monkeypatch.setattr(recs.ytdlp, "search", fake_search)
    item = {"type": "track", "artist": {"name": "Artist"}, "album": {"name": ""}, "track": {"name": "Song", "duration": 180}}
    asyncio.run(recs.lookup_preview(item, force=True))
    asyncio.run(recs.lookup_preview(item, force=False))
    assert calls["search"] == 1


def test_generate_survives_external_provider_absence_and_schedules_no_download(isolated_recommendations, monkeypatch):
    isolated_recommendations.music_recommendation_provider = "none"
    async def fake_random(*args, **kwargs):
        return [{"id": "s1", "title": "Numb", "artist": "Linkin Park", "album": "Meteora", "duration": 185, "playCount": 10}]

    async def fake_starred(*args, **kwargs):
        return []

    async def fake_recent(*args, **kwargs):
        return [{"id": "a1", "name": "Meteora", "artist": "Linkin Park"}]

    async def fake_download(*args, **kwargs):
        raise AssertionError("recommendation generation must not download")

    monkeypatch.setattr(recs.nav, "random_songs", fake_random)
    monkeypatch.setattr(recs.nav, "starred_tracks", fake_starred)
    monkeypatch.setattr(recs.nav, "recently_added", fake_recent)
    monkeypatch.setattr(recs.ytdlp, "download", fake_download)
    payload = asyncio.run(recs.generate({"sub": "tester", "jellyfin_id": "12345678"}))
    assert payload["sections"]
    assert payload["provider"]["available"] is False


def test_lastfm_provider_accepts_single_object_responses():
    provider = recs.LastFmRecommendationProvider("key")

    async def fake_get(method, params):
        if method == "artist.gettoptracks":
            return {"toptracks": {"track": {"name": "Numb", "artist": {"name": "Linkin Park"}}}}
        return {"topalbums": {"album": {"name": "Meteora", "artist": "Linkin Park"}}}

    provider._get = fake_get
    tracks = asyncio.run(provider.get_recommended_tracks("Linkin Park"))
    albums = asyncio.run(provider.get_recommended_albums("Linkin Park"))
    assert tracks == [{"artist": "Linkin Park", "track": "Numb", "reason": "Because you listen to Linkin Park"}]
    assert albums == [{"artist": "Linkin Park", "album": "Meteora", "reason": "You may have missed this album"}]


def test_seed_recommendations_from_track_return_missing_similar_songs(monkeypatch):
    class FakeProvider:
        id = "fake"

        async def get_similar_tracks(self, artist, track, limit=8):
            return [{"artist": "Deftones", "track": "Change", "reason": f"Similar to {track}"}]

        async def get_similar_artists(self, artist, limit=8):
            return [{"artist": "Chevelle", "reason": f"Similar to {artist}"}]

        async def get_recommended_tracks(self, artist, limit=8):
            return [{"artist": artist, "track": "The Red", "reason": f"Similar to {artist}"}]

        async def get_recommended_albums(self, artist, limit=6):
            return []

        async def get_related_releases(self, artist, album="", limit=6):
            return []

    async def fake_library_match(item, user=None, password=None):
        return {"status": "missing"}

    monkeypatch.setattr(recs, "provider", lambda: FakeProvider())
    monkeypatch.setattr(recs, "library_match", fake_library_match)
    payload = asyncio.run(recs.generate_from_seed(
        {"sub": "tester"},
        {"type": "track", "artist": "Linkin Park", "track": "Numb", "album": "Meteora"},
        refresh=True,
    ))
    items = payload["sections"][0]["items"]
    names = {item["track"]["name"] for item in items}
    assert "Change" in names
    assert "The Red" in names
    assert payload["seed"]["track"] == "Numb"


def test_seed_recommendation_ids_remain_resolvable_after_default_generation(monkeypatch):
    seed_item = {
        "id": recs.recommendation_id("tester", "track", "The xx", "Intro", ""),
        "type": "track",
        "artist": {"name": "The xx"},
        "album": {"name": ""},
        "track": {"name": "Intro", "duration": 0},
    }
    seed_payload = {"sections": [{"key": "seed_artist", "items": [seed_item]}]}
    recs.remember_payload("tester", seed_payload)
    default_payload = {"sections": []}
    assert recs.find_item_for_user("tester", default_payload, seed_item["id"]) == seed_item


def test_malformed_play_count_does_not_break_generation(monkeypatch):
    async def fake_random(*args, **kwargs):
        return [{"id": "s1", "title": "Numb", "artist": "Linkin Park", "album": "Meteora", "duration": 185, "playCount": "not-a-number"}]

    async def fake_starred(*args, **kwargs):
        return []

    async def fake_recent(*args, **kwargs):
        return []

    monkeypatch.setattr(recs.nav, "random_songs", fake_random)
    monkeypatch.setattr(recs.nav, "starred_tracks", fake_starred)
    monkeypatch.setattr(recs.nav, "recently_added", fake_recent)
    payload = asyncio.run(recs.generate({"sub": "tester", "jellyfin_id": "12345678"}, refresh=True))
    assert payload["sections"][0]["items"][0]["track"]["name"] == "Numb"


def test_frontend_music_recommendations_navigation_and_preview_reuse():
    root = repo_root()
    html = (root / "frontend" / "index.html").read_text()
    local_duplicates = root / "backend" / "app" / "services" / "music" / "duplicates.py"
    deployed_duplicates = root / "app" / "services" / "music" / "duplicates.py"
    duplicates_py = local_duplicates if local_duplicates.exists() else deployed_duplicates
    assert "Recommendations" in html
    assert "musicRecommendationsFromSeed" in (root / "frontend" / "js" / "api.js").read_text()
    assert "musicRecFeedbackBtn" not in html
    assert "musicSourceRow" in html
    assert "preload=\"metadata\"" in html
    assert "addCurrentToLibrary" in (root / "frontend" / "js" / "app.js").read_text()
    assert "openInApp()" in (root / "frontend" / "js" / "app.js").read_text()
    assert "musicRepairOpenId" in (root / "frontend" / "js" / "views" / "queue.js").read_text()
    assert "musicRepair:" in (root / "frontend" / "js" / "api.js").read_text()
    assert "Rerun beets" in (root / "frontend" / "js" / "views" / "queue.js").read_text()
    assert "Refresh metadata/artwork" in (root / "frontend" / "js" / "views" / "queue.js").read_text()
    assert "Duplicate Songs" in html
    assert "Repair Library Songs" in html
    assert "Duplicate Quarantine" in html
    assert "musicDuplicates" in (root / "frontend" / "js" / "api.js").read_text()
    assert "musicLibrarySearch" in (root / "frontend" / "js" / "api.js").read_text()
    assert "musicQuarantineEmpty" in (root / "frontend" / "js" / "api.js").read_text()
    assert "musicDuplicateRepair" in (root / "frontend" / "js" / "api.js").read_text()
    assert "duplicatePreviewState" in (root / "frontend" / "js" / "views" / "services.js").read_text()
    assert "searchNavLibrary" in (root / "frontend" / "js" / "views" / "services.js").read_text()
    assert "loadNavQuarantine" in (root / "frontend" / "js" / "views" / "services.js").read_text()
    assert "cached_only" in (root / "frontend" / "js" / "api.js").read_text()
    assert "dup in group.items" in html
    assert "storageCacheText()" in html
    assert "allow_scan=refresh" in duplicates_py.read_text()
    assert "start_background_scan" in duplicates_py.read_text()
    assert "queue_repair" in duplicates_py.read_text()
    assert "Repair queued in background" in (root / "frontend" / "js" / "views" / "services.js").read_text()
    assert "indexing in background" in (root / "frontend" / "js" / "views" / "services.js").read_text()
    assert "libraryRepairDropdown" in html
    assert "handleNavLibraryQueryInput" in html
    assert "selectLibrarySong" in (root / "frontend" / "js" / "views" / "services.js").read_text()
    assert "openConfirm" in (root / "frontend" / "js" / "views" / "services.js").read_text()
    assert "confirm(`Move" not in (root / "frontend" / "js" / "views" / "services.js").read_text()
    assert "Alpine.store('previewPlayer')" in (root / "frontend" / "js" / "views" / "services.js").read_text()
    assert "Refresh tags/artwork" in html
    assert "x-show=\"role === 'admin'\"" in html
    assert "previewPlayer" in (root / "frontend" / "js" / "app.js").read_text()


def test_cinematic_playlist_songs_precede_recommendations_in_scrollable_editor():
    root = repo_root()
    html = (root / "frontend" / "index.html").read_text()
    css = (root / "frontend" / "css" / "app.css").read_text()

    track_list = html.index('<div class="musicDesktopV2Tracks"><template x-for="row in playlistTrackRows(currentPlaylist)"')
    recommendations = html.index('<h3 id="desktop-playlist-recommendations">Recommended songs</h3>')
    assert track_list < recommendations
    assert "grid-row: 7;" not in css


def test_default_provider_is_keyless_deezer_when_lastfm_missing(isolated_recommendations):
    assert recs.provider().id == "deezer"
    assert recs._provider_status()["available"] is True
    isolated_recommendations.music_recommendation_provider = "lastfm"
    assert recs.provider().id == "deezer"  # Last.fm chosen without a key
    isolated_recommendations.lastfm_api_key = "key"
    assert recs.provider().id == "lastfm"


def test_deezer_provider_parses_top_tracks_albums_and_related():
    provider = recs.DeezerRecommendationProvider()
    recs.DeezerRecommendationProvider._ARTIST_IDS.clear()

    async def fake_get(path, params=None):
        if path == "/search/artist":
            return {"data": [{"id": 9, "name": "Linkin Park"}]}
        if path == "/artist/9/top":
            return {"data": [{"title": "Numb", "duration": 185, "artist": {"name": "Linkin Park"}, "album": {"title": "Meteora", "cover_xl": "https://cdn-images.dzcdn.net/x.jpg"}}]}
        if path == "/artist/9/albums":
            return {"data": [
                {"title": "Single", "record_type": "single", "fans": 900},
                {"title": "Hybrid Theory", "record_type": "album", "fans": 500, "cover_xl": "https://cdn-images.dzcdn.net/h.jpg"},
            ]}
        if path == "/artist/9/related":
            return {"data": [{"name": "Papa Roach"}]}
        return {}

    provider._get = fake_get
    tracks = asyncio.run(provider.get_recommended_tracks("Linkin Park"))
    albums = asyncio.run(provider.get_recommended_albums("Linkin Park"))
    similar = asyncio.run(provider.get_similar_artists("Linkin Park"))
    assert tracks[0]["track"] == "Numb" and tracks[0]["artwork"].endswith("x.jpg")
    assert albums[0]["album"] == "Hybrid Theory"
    assert similar[0]["artist"] == "Papa Roach"
    item = recs._external_item("u", "track", "Linkin Park", "Numb", "", "r", "deezer", row=tracks[0])
    assert item["artworkUrl"].endswith("x.jpg")
    assert item["album"]["name"] == "Meteora"
    assert item["id"] == recs.recommendation_id("u", "track", "Linkin Park", "Numb", "")


def test_generate_adds_discover_picks_without_lastfm(monkeypatch):
    async def fake_random(*args, **kwargs):
        return [{"id": "s1", "title": "Numb", "artist": "Linkin Park", "album": "Meteora", "playCount": 10}]

    async def fake_empty(*args, **kwargs):
        return []

    async def fake_match(item, user=None, password=None):
        return {"status": "missing"}

    class FakeDeezer(recs.NullRecommendationProvider):
        id = "deezer"

        async def get_recommended_tracks(self, artist, limit=8):
            return [{"artist": artist, "track": f"{artist} hit", "artwork": "https://cdn-images.dzcdn.net/a.jpg"}]

        async def get_similar_artists(self, artist, limit=8):
            return [{"artist": "Papa Roach", "reason": f"Similar to {artist}"}]

    monkeypatch.setattr(recs.nav, "random_songs", fake_random)
    monkeypatch.setattr(recs.nav, "starred_tracks", fake_empty)
    monkeypatch.setattr(recs.nav, "recently_added", fake_empty)
    monkeypatch.setattr(recs, "library_match", fake_match)
    monkeypatch.setattr(recs, "provider", lambda: FakeDeezer())
    recs.record_listening("tester", "Numb", "Linkin Park")
    payload = asyncio.run(recs.generate({"sub": "tester"}))
    discover = [s for s in payload["sections"] if s["group"] == "discover"]
    titles = {i["track"]["name"] for s in discover for i in s["items"]}
    assert {"Linkin Park hit", "Papa Roach hit"} <= titles
    assert all(i["libraryStatus"] == "missing" for s in discover for i in s["items"])


def test_stale_cache_from_older_build_is_regenerated(isolated_recommendations, monkeypatch):
    calls = {"n": 0}

    async def fake_random(*args, **kwargs):
        calls["n"] += 1
        return [{"id": "s1", "title": "Numb", "artist": "Linkin Park", "album": "Meteora"}]

    async def fake_empty(*args, **kwargs):
        return []

    async def fake_match(item, user=None, password=None):
        return {"status": "missing"}

    class FakeDeezer(recs.NullRecommendationProvider):
        id = "deezer"

        async def get_recommended_tracks(self, artist, limit=8):
            return [{"artist": artist, "track": "New hit"}]

    monkeypatch.setattr(recs.nav, "random_songs", fake_random)
    monkeypatch.setattr(recs.nav, "starred_tracks", fake_empty)
    monkeypatch.setattr(recs.nav, "recently_added", fake_empty)
    monkeypatch.setattr(recs, "library_match", fake_match)
    monkeypatch.setattr(recs, "provider", lambda: FakeDeezer())
    old = {"enabled": True, "generatedAt": __import__("time").time(), "provider": {"id": "none", "available": False},
           "sections": [{"title": "Recommended for You", "key": "recommended_for_you", "group": "library", "items": [{"id": "x"}]}]}
    recs.record_listening("tester", "Numb", "Linkin Park")
    recs._write_json(recs._user_recommendation_cache_path("tester"), old)
    payload = asyncio.run(recs.generate({"sub": "tester"}))
    assert calls["n"] == 1
    assert any(s["group"] == "discover" for s in payload["sections"])
    # The fresh payload is reused on the next load.
    asyncio.run(recs.generate({"sub": "tester"}))
    assert calls["n"] == 1


def test_personalized_music_ranks_the_signed_in_listeners_own_artists(monkeypatch):
    async def catalog(*args, **kwargs):
        return [
            {"id": "jazz", "title": "Jazz song", "artist": "Jazz Artist"},
            {"id": "rock", "title": "Rock song", "artist": "Rock Artist", "starred": True, "playCount": 30},
        ]

    async def albums(*args, **kwargs):
        return []

    async def shared_stars(*args, **kwargs):
        pytest.fail("Shared account favorites must not be read for an unlinked listener")

    monkeypatch.setattr(recs.nav, "random_songs", catalog)
    monkeypatch.setattr(recs.nav, "recently_added", albums)
    monkeypatch.setattr(recs.nav, "starred_tracks", shared_stars)
    monkeypatch.setattr(recs, "provider", recs.NullRecommendationProvider)
    recs.record_listening("viewer-a", "First jazz song", "Jazz Artist")
    recs.record_listening("viewer-b", "First rock song", "Rock Artist")

    def first_artist(user):
        result = asyncio.run(recs.generate({"sub": user}))
        section = next(row for row in result["sections"] if row["key"] == "recommended_for_you")
        return section["items"][0]["artist"]["name"]

    assert first_artist("viewer-a") == "Jazz Artist"
    assert first_artist("viewer-b") == "Rock Artist"
    assert recs.user_key_from_claims({"sub": "a.b"}) != recs.user_key_from_claims({"sub": "a_b"})


@pytest.fixture
def personal_discovery(monkeypatch, isolated_recommendations):
    settings = isolated_recommendations
    calls, owned = [], set()

    async def credentials(claims):
        return claims['sub'] + '-nav', 'fixture-password'

    async def catalog(*args, **kwargs):
        return [{'id': 'shared', 'artist': 'Shared Artist', 'title': 'Shared Song', 'playCount': 99}]

    async def empty(*args, **kwargs):
        return []

    async def match(item, user=None, password=None):
        assert user.endswith('-nav') and password == 'fixture-password'
        return {'status': 'in_library' if (user, item['track']['name']) in owned else 'missing'}

    class Provider(recs.NullRecommendationProvider):
        id = 'deezer'
        async def get_recommended_tracks(self, artist, limit=8):
            calls.append(artist)
            await asyncio.sleep(0)
            return [{'artist': artist, 'track': title, 'album': 'Album'} for title in ['Owned Song', 'New Song', 'Another Song']]

    monkeypatch.setattr(recs.nav, 'viewer_credentials', credentials)
    monkeypatch.setattr(recs.nav, 'random_songs', catalog)
    monkeypatch.setattr(recs.nav, 'starred_tracks', empty)
    monkeypatch.setattr(recs.nav, 'recently_added', empty)
    monkeypatch.setattr(recs, 'library_match', match)
    monkeypatch.setattr(recs, 'provider', Provider)
    monkeypatch.setattr(recs, 'schedule_preview_lookups', lambda payload: None)

    def download(user, artist, title='Owned Song', status='IMPORTED', rid=None):
        rid = rid or user + '-download'
        recs._write_json(settings.musicreq_base_dir / 'status' / (rid + '.json'), {
            'request_id': rid, 'nav_user': user, 'status': status,
            'requestIdentity': {'canonical_artist': artist, 'canonical_title': title},
        })
    return SimpleNamespace(settings=settings, calls=calls, owned=owned, download=download)


def personal_picks(payload):
    return next((s['items'] for s in payload['sections'] if s['key'] == 'personal_discovery'), [])


def test_discover_is_personal_and_excludes_only_the_viewers_downloads(personal_discovery):
    fixture = personal_discovery
    recs.record_listening('alice', 'Jazz recording', 'Jazz Artist')
    recs.record_listening('bob', 'Metal recording', 'Metal Artist')
    fixture.download('alice', 'Jazz Artist')
    fixture.download('someone-else', 'Metal Artist', 'New Song')

    async def both():
        return await asyncio.gather(recs.generate({'sub': 'alice'}), recs.generate({'sub': 'bob'}))
    alice, bob = asyncio.run(both())
    a, b = personal_picks(alice), personal_picks(bob)
    assert a and b
    assert {row['artist']['name'] for row in a} == {'Jazz Artist'}
    assert {row['artist']['name'] for row in b} == {'Metal Artist'}
    assert 'Owned Song' not in {row['track']['name'] for row in a}
    assert 'New Song' in {row['track']['name'] for row in b}
    assert all(row['queueStatus'] is None for row in b)
    assert 'Shared Artist' not in fixture.calls
    assert recs._VIEWER_REQUESTS.get() is None
    # Reloading each account's persisted cache cannot swap the recommendations.
    recs._CACHE.clear()
    assert {r['artist']['name'] for r in personal_picks(asyncio.run(recs.generate({'sub':'alice'})))} == {'Jazz Artist'}
    assert {r['artist']['name'] for r in personal_picks(asyncio.run(recs.generate({'sub':'bob'})))} == {'Metal Artist'}


def test_downloads_seed_discover_without_play_history_or_other_users_music(personal_discovery):
    fixture = personal_discovery
    fixture.download('alice', 'Folk Artist')
    fixture.download('bob', 'Metal Artist')
    picks = personal_picks(asyncio.run(recs.generate({'sub':'alice'})))
    assert picks and {row['artist']['name'] for row in picks} == {'Folk Artist'}
    assert all(row['track']['name'] != 'Owned Song' for row in picks)
    assert all(row['reason'] == 'Based on music you downloaded' for row in picks)
    assert not personal_picks(asyncio.run(recs.generate({'sub':'new-user'})))
    assert 'Shared Artist' not in fixture.calls


def test_import_and_external_library_changes_remove_cached_recommendations(personal_discovery):
    fixture = personal_discovery
    recs.record_listening('alice', 'Jazz recording', 'Jazz Artist')
    first = asyncio.run(recs.generate({'sub':'alice'}))
    assert 'New Song' in {r['track']['name'] for r in personal_picks(first)}
    fixture.download('alice', 'Jazz Artist', 'New Song')
    second = asyncio.run(recs.generate({'sub':'alice'}))
    assert 'New Song' not in {r['track']['name'] for r in personal_picks(second)}
    # A song added directly to Navidrome is also excluded on a cache hit.
    remaining = personal_picks(second)[0]['track']['name']
    fixture.owned.add(('alice-nav', remaining))
    count = len(fixture.calls)
    third = asyncio.run(recs.generate({'sub':'alice'}))
    assert remaining not in {r['track']['name'] for r in personal_picks(third)}
    assert len(fixture.calls) == count  # no external catalogue regeneration


def test_private_library_seeds_new_listener_but_shared_library_never_does(personal_discovery):
    fixture = personal_discovery
    fixture.settings.music_private_root = Path('/fixture/private')
    assert personal_picks(asyncio.run(recs.generate({'sub':'private-user'})))
    fixture.settings.music_private_root = None
    assert not personal_picks(asyncio.run(recs.generate({'sub':'shared-user'})))


def test_owned_album_does_not_hide_different_tracks_and_failed_downloads_are_not_taste(personal_discovery):
    fixture = personal_discovery
    fixture.download('alice', 'Ignored Artist', status='FAILED')
    assert not personal_picks(asyncio.run(recs.generate({'sub':'alice'})))
    row = {'nav_user':'alice','status':'IMPORTED','recommendation':{'artist':'Artist','track':'One','album':'Album'}}
    token = recs._VIEWER_REQUESTS.set([row])
    try:
        item = {'artist':{'name':'Artist'},'track':{'name':'Two'},'album':{'name':'Album'}}
        assert recs.queue_status_for_item(item) is None
    finally:
        recs._VIEWER_REQUESTS.reset(token)


def test_completed_import_wins_over_an_older_failed_request(personal_discovery):
    fixture = personal_discovery
    fixture.download('alice', 'Artist', 'Owned Song', 'FAILED', 'old-failed')
    fixture.download('alice', 'Artist', 'Owned Song', 'IMPORTED', 'new-import')
    picks = personal_picks(asyncio.run(recs.generate({'sub':'alice'})))
    assert picks and all(row['track']['name'] != 'Owned Song' for row in picks)
    assert recs._VIEWER_REQUEST_INDEX.get() is None


def test_radio_returns_only_missing_songs_interleaved_by_artist(monkeypatch):
    class FakeProvider:
        id = "fake"

        async def get_recommended_tracks(self, artist, limit=8):
            return [{"artist": artist, "track": f"{artist} song {i}"} for i in range(1, 4)]

        async def get_similar_artists(self, artist, limit=8):
            return [{"artist": "Chevelle"}, {"artist": "Deftones"}]

    async def fake_library_match(item, user=None, password=None):
        owned = item["track"]["name"] == "Deftones song 1"
        return {"status": "in_library" if owned else "missing"}

    async def fake_credentials(claims):
        return ("viewer", "secret")

    monkeypatch.setattr(recs, "provider", lambda: FakeProvider())
    monkeypatch.setattr(recs, "library_match", fake_library_match)
    monkeypatch.setattr(recs.nav, "viewer_credentials", fake_credentials)
    monkeypatch.setattr(recs, "schedule_preview_lookups", lambda payload: None)
    payload = asyncio.run(recs.generate_radio(
        {"sub": "radio-tester"}, {"title": "Linkin Park song 1", "artist": "Linkin Park"}, refresh=True))
    names = [item["track"]["name"] for item in payload["items"]]
    assert "Linkin Park song 1" not in names  # the seed itself
    assert "Deftones song 1" not in names  # already owned
    assert names[:4] == ["Chevelle song 1", "Linkin Park song 2", "Chevelle song 2", "Deftones song 2"]
    assert all(item["libraryStatus"] == "missing" for item in payload["items"])
    # Preview lookups resolve radio items by id like any seed recommendation.
    rec_id = payload["items"][0]["id"]
    assert recs.find_item_for_user("radio-tester", {"sections": []}, rec_id)["id"] == rec_id


def test_radio_route_mixes_library_songs_only_when_asked(monkeypatch):
    from app.services.music import autoplay

    async def fake_radio(claims, seed, *, limit=30, refresh=False):
        return {"items": [{"id": f"new-{i}", "libraryStatus": "missing"} for i in range(3)], "errors": []}

    async def fake_similar(song_id, **kwargs):
        return {"items": [{"id": f"own-{i}", "source": "navidrome"} for i in range(3)]}

    async def fake_credentials(claims):
        return ("viewer", "secret")

    class Req:
        headers = {}

    monkeypatch.setattr(music_router, "require_auth", lambda req: {"sub": "tester"})
    monkeypatch.setattr(music_router.recs, "generate_radio", fake_radio)
    monkeypatch.setattr(music_router.nav, "viewer_credentials", fake_credentials)
    monkeypatch.setattr(autoplay, "similar_songs", fake_similar)

    def call(library):
        resp = asyncio.run(music_router.music_radio(Req(), song_id="", title="Numb", artist="Linkin Park", library=library))
        import json
        return json.loads(resp.body)

    new_only = call(False)
    assert [row["id"] for row in new_only["items"]] == ["new-0", "new-1", "new-2"]
    assert new_only["libraryCount"] == 0
    mixed = call(True)
    assert [row["id"] for row in mixed["items"]][:4] == ["new-0", "own-0", "new-1", "own-1"]
    assert {row["radioKind"] for row in mixed["items"]} == {"new", "library"}


def test_library_match_is_unknown_when_navidrome_fails(monkeypatch):
    from app.services.media import navidrome

    async def failing_search(query, song_count=25, user=None, password=None):
        navidrome._note_failure("/rest/search3.view")
        return []

    async def empty_search(query, song_count=25, user=None, password=None):
        return []

    item = {"type": "track", "artist": {"name": "Eagles"}, "track": {"name": "Hotel California"}}
    monkeypatch.setattr(recs.nav, "search_tracks", failing_search)
    assert asyncio.run(recs.library_match(item))["status"] == "unknown"
    # An unknown song is never offered as "new".
    assert asyncio.run(recs._filter_missing_items([item], user="u", password="p")) == []
    monkeypatch.setattr(recs.nav, "search_tracks", empty_search)
    assert asyncio.run(recs.library_match(item))["status"] == "missing"
    # Failures outside a tracked lookup are ignored.
    navidrome._note_failure("/rest/ping.view")
