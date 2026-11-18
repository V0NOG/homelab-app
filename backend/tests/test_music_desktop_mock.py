from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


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
        "playlistCoverStyle(currentPlaylist||{})",
        "togglePlaylistVisibility()",
        "$store.nowPlaying.previewItem.beginScrub($event)",
        "mobilePlayerRecommendations().slice(0,8)",
    ):
        assert marker in html
    assert ".musicCinemaPage .musicDesktopV2" in css
    assert "margin-top:auto" in css
    assert "desktopPlayerOpen = true" in js
    assert "desktopAppSwitcherOpen = false" in js
    assert "'playlists'" in js
