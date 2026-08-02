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
    assert 'class="torrentCinemaShell torrentShell"' in html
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
    assert "All '+torrentMobileBundleSeasons().length+' seasons" in html
    assert '>Release</span><select' not in html[html.index('class="torrentMobileV2"'):html.index('class="torrentCinemaShell torrentShell"')]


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
