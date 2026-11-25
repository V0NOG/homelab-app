import asyncio
import json
from pathlib import Path

from app.routers import torrents
from app.services.media import jellyfin, tmdb


ROOT = Path(__file__).resolve().parents[2]


def test_approved_torrents_mock_is_mobile_only_and_wired_to_real_flows():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()
    js = (ROOT / "frontend/js/views/torrents.js").read_text()

    assert "torrent-mobile-shell-active" in html
    assert 'class="torrentMobileV2"' in html
    assert ".torrentCinemaMobilePage .torrentMobileV2 { display: none; }" in css
    assert "@media (max-width: 760px)" in css
    assert ".torrentCinemaMobilePage .torrentCinemaFrame > .torrentCinemaShell { display: none !important; }" in css
    assert "grid-template-columns: repeat(5,minmax(0,1fr))" in css

    for label in ("Discover", "Search", "Review", "Queue", "Offline"):
        assert f"<span>{label}</span>" in html
    for marker in (
        "torrentMobileSubmitSearch",
        "torrentMobileOpenMedia",
        "torrentMobileEpisodeRows",
        "torrentRequestEpisode",
        "torrentConfirmEpisodeOverride",
        "torrentMobileMissingEpisodeNumbers",
        "torrentMobileBundleSeasons",
        "torrentMobileSeasonChoices",
        "torrentMobileShowQueue",
        "torrentMobilePrimaryAction",
        "torrentMobileOpenReview",
        "torrentMobileOpenQueue",
        "torrentMobileCancelQueueItem",
    ):
        assert marker in js
    assert "release calls this Part" in js
    assert "already in Jellyfin" in js
    assert "What do you want?" in html
    assert "Missing only" in html
    assert "Download again" in html
    assert "torrentEpisodeOverride" in css
    assert "this.mobileTorrentScope === 'missing';" in js
    assert "{ force: true }" in js
    assert "All '+torrentMobileBundleSeasons().length+' seasons" in html
    assert '>Release</span><select' not in html[html.index('class="torrentMobileV2"'):html.index('class="torrentDesktopV3"')]
    assert "Exact torrent search" in html
    assert "Every provider" in html
    assert "manualTorrentCandidateRows()" in html
    assert "manualTorrentSource: 'all'" in js
    assert "{ deep: true }" in js
    assert "Manual Pirate Bay search" in html
    assert "openDirectTorrentSearch(torrentSeedQuery,'piratebay')" in html
    assert "openSelectedManualTorrentSearch()" in html
    assert "this.directTorrentMode || source === 'piratebay'" in js
    assert "? 'all'" in js
    assert "source !== 'piratebay' && incoming.length >= 10" in js
    assert ".slice(0, 250)" in js
    assert "Only the visible mobile filter may narrow title suggestions" in js
    assert "this.torrentSeedOpen = true;" in js
    assert "selected.mediaTitle || selected.searchTitle || this.torrentSeedSelected?.title" in js
    assert 'class="torrentDesktopV3ManualWorkspace"' in html
    assert 'class="torrentDesktopV3ReleaseList"' in html
    assert ':aria-pressed="dlKey(candidate)===dlKey(selectedTorrent)"' in html
    detail_start = html.index('class="torrentDesktopV3Detail"')
    detail = html[detail_start:html.index("</main>", detail_start)]
    sidebar = detail[detail.index('class="torrentDesktopV3Plan"'):]
    assert "torrentDesktopV3ReleaseList" not in sidebar


def test_deep_all_search_includes_scraper_provider_for_niche_movies(monkeypatch):
    called = []

    class Result:
        def __init__(self, source):
            self.source = source

        def to_dict(self):
            return {"title": f"Drunken Master from {self.source}", "source": self.source, "seeders": 3}

    class Source:
        def __init__(self, name):
            self.name = name

        async def search(self, query, category, page):
            called.append((self.name, query, category, page))
            return [Result(self.name)]

    sources = {name: Source(name) for name in ("piratebay", "1337x", "nyaa")}
    monkeypatch.setattr(torrents, "all_sources", lambda: sources)

    fast = asyncio.run(torrents._perform_search("Drunken Master 1978", "all", "movies", 1))
    assert fast["mode"] == "fast"
    assert fast["sources"] == ["piratebay"]

    called.clear()
    deep = asyncio.run(torrents._perform_search("Drunken Master 1978", "all", "movies", 2, deep=True))
    assert deep["mode"] == "deep"
    assert deep["sources"] == ["piratebay", "1337x"]
    assert {row[0] for row in called} == {"piratebay", "1337x"}
    assert all(row[1:] == ("Drunken Master 1978", "movies", 2) for row in called)


def test_media_details_reports_exact_jellyfin_episode_coverage(monkeypatch):
    async def fake_details(kind, tmdb_id):
        assert kind == "tv"
        return {
            "name": "The Pitt",
            "number_of_seasons": 2,
            "status": "Returning Series",
            "last_episode_to_air": {"season_number": 2, "episode_number": 5},
            "seasons": [
                {"season_number": 1, "name": "Season 1", "episode_count": 15},
                {"season_number": 2, "name": "Season 2", "episode_count": 10},
            ],
        }, "ok"

    async def fake_episode_numbers(title):
        assert title == "The Pitt"
        return {1: list(range(1, 16)), 2: [1, 2, 3, 4]}

    monkeypatch.setattr(tmdb, "details", fake_details)
    monkeypatch.setattr(jellyfin, "series_episode_numbers", fake_episode_numbers)
    response = asyncio.run(torrents.media_details("tv", 999, None))
    payload = json.loads(response.body.decode("utf-8"))

    assert payload["seasonCount"] == 2
    assert payload["seasons"][1]["airedEpisodeCount"] == 5
    assert payload["libraryEpisodes"]["2"] == [1, 2, 3, 4]


def test_mobile_series_episode_metadata_comes_from_tmdb(monkeypatch):
    async def fake_season_details(tmdb_id, season_number):
        assert (tmdb_id, season_number) == (999, 2)
        return {"name": "Season 2", "episodes": [{
            "episode_number": 5,
            "name": "The Turning Point",
            "air_date": "2026-02-08",
            "overview": "An episode overview.",
            "runtime": 48,
        }]}, "ok"

    monkeypatch.setattr(tmdb, "season_details", fake_season_details)
    response = asyncio.run(torrents.media_season_details("tv", 999, 2, None))
    payload = json.loads(response.body.decode("utf-8"))

    assert payload["episodes"] == [{
        "number": 5,
        "name": "The Turning Point",
        "airDate": "2026-02-08",
        "overview": "An episode overview.",
        "runtime": 48,
    }]


def test_new_mobile_detail_retry_feedback_home_tabs_and_brand_assets_are_wired():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()
    js = (ROOT / "frontend/js/views/torrents.js").read_text()
    manifest = (ROOT / "frontend/manifest.webmanifest").read_text()

    assert "torrentMobileSeriesV3" in html
    assert "Seasons and episodes" in html
    assert "Let me choose the source" in html
    assert "torrentMobileV3Episodes" in css
    assert "torrentMediaSeasonDetails" in (ROOT / "frontend/js/api.js").read_text()
    assert "torrentAutomationNotices" in html
    assert "torrentCinemaFailedItems" in js
    assert "/icons/pwa-512.png?v=690" in manifest
    assert (ROOT / "docs/brand/atrium-icon-master.png").stat().st_size > 100_000


def test_jellyfin_episode_map_groups_exact_seasons(monkeypatch):
    async def fake_series_id(title):
        assert title == "The Pitt"
        return "series-1"

    async def fake_get(path, **params):
        assert path == "/Shows/series-1/Episodes"
        assert params["Limit"] == 2000
        return {"Items": [
            {"ParentIndexNumber": 2, "IndexNumber": 5},
            {"ParentIndexNumber": 1, "IndexNumber": 2},
            {"ParentIndexNumber": 2, "IndexNumber": 4},
            {"ParentIndexNumber": 2, "IndexNumber": 4},
            {"ParentIndexNumber": 0, "IndexNumber": 1},
        ]}

    monkeypatch.setattr(jellyfin, "_matching_series_id", fake_series_id)
    monkeypatch.setattr(jellyfin, "_get", fake_get)

    assert asyncio.run(jellyfin.series_episode_numbers("The Pitt")) == {1: [2], 2: [4, 5]}


def test_anime_seed_keeps_original_title_alias_and_frontend_rejects_movies():
    seed = torrents._public_seed({
        "id": 62104,
        "media_type": "tv",
        "category": "anime",
        "name": "The Seven Deadly Sins",
        "original_name": "Nanatsu no Taizai",
        "first_air_date": "2014-10-05",
        "popularity": 87.4,
    })
    assert seed["type"] == "anime"
    assert seed["originalName"] == "Nanatsu no Taizai"
    assert seed["popularity"] == 87.4

    js = (ROOT / "frontend" / "js" / "views" / "torrents.js").read_text()
    assert "torrentCandidateConflictsMediaKind" in js
    assert "Nanatsu no Taizai" in js
    assert "cursed by light" in js
    assert "prisoners of the sky" in js
    assert "requestedKind === 'movies' ? kind === 'movie' : kind === requestedKind" in js
    assert "Manual source selected. Automatic searches will not replace it." in js


def test_seed_search_ranks_exact_anime_series_ahead_of_movies(monkeypatch):
    exact = {
        "id": 62104,
        "name": "The Seven Deadly Sins",
        "original_name": "Nanatsu no Taizai",
        "original_language": "ja",
        "genre_ids": [16],
        "first_air_date": "2014-10-05",
        "popularity": 80,
    }
    movie = {
        "id": 843241,
        "title": "The Seven Deadly Sins: Cursed by Light",
        "release_date": "2021-07-02",
        "popularity": 120,
    }

    async def multi(*_args, **_kwargs): return [{**movie, "media_type": "movie"}], "ok"
    async def tv(*_args, **_kwargs): return [exact], "ok"
    async def movies(*_args, **_kwargs): return [movie], "ok"
    async def people(*_args, **_kwargs): return [], "ok"
    async def library(titles): return {title: title == "The Seven Deadly Sins" for title in titles}

    monkeypatch.setattr(tmdb, "search_multi", multi)
    monkeypatch.setattr(tmdb, "search_tv", tv)
    monkeypatch.setattr(tmdb, "search_movie", movies)
    monkeypatch.setattr(tmdb, "search_person_credits", people)
    monkeypatch.setattr(torrents.jellyfin, "check_titles", library)

    response = asyncio.run(torrents.recommendation_seeds("The Seven Deadly Sins", 8, None))
    payload = json.loads(response.body.decode("utf-8"))
    assert payload["items"][0]["tmdbId"] == 62104
    assert payload["items"][0]["type"] == "anime"
    assert payload["items"][0]["originalName"] == "Nanatsu no Taizai"
    assert payload["items"][0]["libraryStatus"] == "owned"


def test_actor_search_prioritises_the_exact_persons_credits(monkeypatch):
    named_movie = {"id": 1, "title": "Jackie Chan", "media_type": "movie", "release_date": "1997-01-01", "popularity": 100}
    credit = {"id": 2, "title": "Rush Hour", "media_type": "movie", "release_date": "1998-09-18", "popularity": 50, "_matched_person": "Jackie Chan", "_matched_job": "Inspector Lee"}

    async def multi(*_args, **_kwargs): return [named_movie], "ok"
    async def tv(*_args, **_kwargs): return [], "ok"
    async def movies(*_args, **_kwargs): return [named_movie], "ok"
    async def people(*_args, **_kwargs): return [credit], "ok"
    async def library(titles): return {title: False for title in titles}

    monkeypatch.setattr(tmdb, "search_multi", multi)
    monkeypatch.setattr(tmdb, "search_tv", tv)
    monkeypatch.setattr(tmdb, "search_movie", movies)
    monkeypatch.setattr(tmdb, "search_person_credits", people)
    monkeypatch.setattr(torrents.jellyfin, "check_titles", library)

    response = asyncio.run(torrents.recommendation_seeds("Jackie Chan", 30, None))
    payload = json.loads(response.body.decode("utf-8"))

    assert payload["items"][0]["title"] == "Rush Hour"
    assert payload["items"][0]["matchReason"] == "Jackie Chan · Inspector Lee"


def test_niche_title_search_ranks_exact_title_ahead_of_similarly_named_movie(monkeypatch):
    legend = {"id": 1, "title": "The Legend of Drunken Master", "media_type": "movie", "release_date": "1994-01-01", "popularity": 100}
    exact = {"id": 2, "title": "Drunken Master", "media_type": "movie", "release_date": "1980-01-01", "popularity": 10}

    async def multi(*_args, **_kwargs): return [], "ok"
    async def tv(*_args, **_kwargs): return [], "ok"
    async def movies(*_args, **_kwargs): return [legend, exact], "ok"
    async def people(*_args, **_kwargs): return [], "ok"
    async def library(titles): return {title: False for title in titles}

    monkeypatch.setattr(tmdb, "search_multi", multi)
    monkeypatch.setattr(tmdb, "search_tv", tv)
    monkeypatch.setattr(tmdb, "search_movie", movies)
    monkeypatch.setattr(tmdb, "search_person_credits", people)
    monkeypatch.setattr(torrents.jellyfin, "check_titles", library)

    response = asyncio.run(torrents.recommendation_seeds("Drunken Master 1980", 30, None))
    payload = json.loads(response.body.decode("utf-8"))

    assert payload["items"][0]["title"] == "Drunken Master"


def test_jellyfin_exact_import_map_uses_series_identity_and_episode_ranges(monkeypatch):
    import types

    monkeypatch.setattr(jellyfin, "get_settings", lambda: types.SimpleNamespace(
        jellyfin_url="http://jellyfin.test", jellyfin_api_key="test",
    ))

    async def reply(path, **params):
        if path == "/Items":
            return {"Items": [
                {"Id": "similar", "Name": "Example Anime: The Story", "ProductionYear": 2024},
                {"Id": "remake", "Name": "Example Anime", "ProductionYear": 2010, "ProviderIds": {"Tmdb": "41"}},
                {"Id": "correct", "Name": "Example Anime", "ProductionYear": 2024, "ProviderIds": {"Tmdb": "42"}},
            ]}
        assert path == "/Shows/correct/Episodes"
        return {"Items": [
            {"ParentIndexNumber": 0, "IndexNumber": 1},
            {"ParentIndexNumber": 2, "IndexNumber": 4, "IndexNumberEnd": 6},
        ]}
    monkeypatch.setattr(jellyfin, "_get", reply)

    assert asyncio.run(jellyfin.series_episode_numbers("Example Anime", exact=True, year="2024", tmdb_id="42")) == {
        0: [1], 2: [4, 5, 6],
    }
    assert asyncio.run(jellyfin.series_episode_numbers("Example", exact=True)) == {}
