from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_mobile_settings_fill_the_installed_pwa_viewport():
    css = (ROOT / "frontend/css/app.css").read_text()
    html = (ROOT / "frontend/index.html").read_text()
    sw = (ROOT / "frontend/sw.js").read_text()

    assert "position: fixed; inset: 0" in css
    assert "height: auto; min-height: 0; max-height: none" in css
    assert "min-height: calc(100dvh - env(safe-area-inset-top,0px) - env(safe-area-inset-bottom,0px) - 104px)" in css
    assert 'app.css?v=366' in html
    assert "PIMEDIA_ASSET_VERSION = '366'" in html
    assert "pimedia-shell-v366" in sw


def test_music_mobile_mock_exposes_all_reviewable_screens_and_centered_icons():
    mock = (ROOT / "mockups/pimedia-music-mobile-flow-redesign.html").read_text()

    assert "['search','search','Search']" in mock
    assert "grid-template-columns:repeat(5,1fr)" in mock
    assert 'aria-label="Run music search"' in mock
    assert ".search button{display:grid;place-items:center" in mock
    assert ".topActions{display:flex;align-items:center;justify-content:center" in mock
    assert ".appIcon{width:32px;height:32px;display:grid;place-items:center" in mock
    assert ".rail{margin:0;padding-left:0;padding-right:0}" in mock
    for marker in (
        "function searchPage()",
        "function openCollection(kind,i)",
        "function openQueueDetail()",
        "function openTrack(i)",
        "function openNowPlaying()",
        "function openSources(i)",
        "function openApps()",
    ):
        assert marker in mock
