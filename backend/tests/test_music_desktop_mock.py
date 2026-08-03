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
