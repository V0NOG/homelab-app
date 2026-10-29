import importlib.util
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("pimedia_demo", ROOT / "demo" / "server.py")
DEMO = importlib.util.module_from_spec(SPEC)
assert SPEC.loader
SPEC.loader.exec_module(DEMO)


def test_demo_covers_primary_feature_surfaces():
    data = DEMO.DemoData()
    routes = [
        "/api/v1/activity/dashboard",
        "/api/v1/torrents/recommendations",
        "/api/v1/torrents/queue",
        "/api/v1/music/recommendations",
        "/api/v1/navidrome/songs?limit=160",
        "/api/v1/books/recently-added",
        "/api/v1/manga/library",
        "/api/v1/files/roots",
        "/api/services/health",
        "/api/services/storage",
        "/api/v1/admin/users",
    ]
    for route in routes:
        status, payload = data.response("GET", route)
        assert status == 200, route
        assert isinstance(payload, dict), route
        assert payload, route


def test_demo_actions_are_ephemeral_but_visible_in_queue():
    data = DEMO.DemoData()
    before = len(data.torrent_queue()["queue"])
    status, result = data.response("POST", "/api/v1/torrents/download", {"title": "Friend demo", "category": "movies"})
    assert status == 200
    assert result["success"] is True
    queue = data.torrent_queue()["queue"]
    assert len(queue) == before + 1
    assert any(item["title"] == "Friend demo" for item in queue)


def test_unknown_mutation_never_touches_real_services():
    data = DEMO.DemoData()
    status, payload = data.response("DELETE", "/api/v1/files/delete", {"path": "Movies/example.mkv"})
    assert status == 200
    assert payload["demo"] is True
    assert payload["success"] is True
