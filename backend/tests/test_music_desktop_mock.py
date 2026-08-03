from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_music_desktop_mock_covers_the_complete_interactive_flow():
    mock = (ROOT / "mockups" / "pimedia-music-desktop-flow-redesign.html").read_text()

    for marker in (
        "function discover()",
        "function searchPage()",
        "function library()",
        "function playlistsPage()",
        "function queuePage()",
        "function repair()",
        "function openTrack(i)",
        "function openPlayer()",
        "function openApps()",
        "function togglePrivacy()",
    ):
        assert marker in mock
    for label in ("Discover", "Search", "Library", "Playlists", "Transfers", "Repair"):
        assert label in mock
    assert 'class="miniPlayer"' in mock
    assert 'class="nowPlaying"' in mock
    assert "Navidrome connected" in mock
    assert "first four covers" in mock


def test_music_desktop_mock_is_bound_to_live_music_features():
    html = (ROOT / "frontend" / "index.html").read_text()
    css = (ROOT / "frontend" / "css" / "app.css").read_text()
    js = (ROOT / "frontend" / "js" / "views" / "music-cinema.js").read_text()

    for marker in (
        'class="musicDesktopV2"',
        'class="musicDesktopV2SideFoot"',
        'class="musicDesktopV2Playlists"',
        'class="musicDesktopV2Player"',
        'class="musicDesktopV2Detail"',
        'class="musicDesktopV2SourcePicker"',
        "playlistCoverStyle(playlistSelected||{})",
        "togglePlaylistVisibility()",
        "$store.previewPlayer.beginScrub($event)",
        "mobilePlayerRecommendations().slice(0,8)",
    ):
        assert marker in html
    assert ".musicCinemaPage .musicDesktopV2" in css
    assert "margin-top:auto" in css
    assert "desktopPlayerOpen = true" in js
    assert "desktopAppSwitcherOpen = false" in js
    assert "'playlists'" in js
