import asyncio
import time

import pytest

from app.services.books import recommendations


def test_book_recommendation_signals_are_private_weighted_and_deduplicated(monkeypatch, tmp_path):
    settings = type("Settings", (), {"app_user_data_dir": tmp_path})()
    monkeypatch.setattr(recommendations, "get_settings", lambda: settings)
    monkeypatch.setattr(recommendations.time, "time", lambda: 1000.0)

    assert recommendations.record_signal("user-a", "search", query="Dune") is True
    assert recommendations.record_signal("user-a", "search", query="Dune") is False
    assert recommendations.record_signal("user-a", "kindle", title="Dune") is True
    assert recommendations.record_signal("user-a", "read", title="Children of Dune") is True
    assert recommendations.record_signal("user-b", "download", title="Foundation") is True

    mine = recommendations.recommendation_signals("user-a")
    theirs = recommendations.recommendation_signals("user-b")
    assert [row["action"] for row in mine] == ["read", "kindle", "search"]
    assert [row["title"] for row in theirs] == ["Foundation"]
    assert all(row.get("title") != "Foundation" for row in mine)


@pytest.mark.asyncio
async def test_book_recommendation_rails_load_concurrently_and_persist(monkeypatch, tmp_path):
    settings = type("Settings", (), {"app_user_data_dir": tmp_path, "google_books_api_key": ""})()
    monkeypatch.setattr(recommendations, "get_settings", lambda: settings)
    monkeypatch.setattr(recommendations.user_lists, "list_items", lambda *_args, **_kwargs: [])
    monkeypatch.setattr(recommendations, "recommendation_signals", lambda *_args, **_kwargs: [])
    monkeypatch.setattr(recommendations.activity_service, "recommendation_preferences", lambda _owner: {"mode": "balanced", "hide_seen": True})
    recommendations._CACHE.clear()

    async def tailored(*_args, **_kwargs):
        await asyncio.sleep(0.05)
        return None

    async def subject(_kind, subject, title, _reason, limit=8):
        await asyncio.sleep(0.05)
        return {"id": subject, "title": title, "items": [{"title": f"{title} Book", "coverUrl": "/cover.jpg"}]}

    monkeypatch.setattr(recommendations, "_tailored_from_activity", tailored)
    monkeypatch.setattr(recommendations, "_tailored_from_lists", tailored)
    monkeypatch.setattr(recommendations, "_subject_items", subject)

    started = time.perf_counter()
    payload = await recommendations.default_recommendations("books", owner="speed-user")
    elapsed = time.perf_counter() - started
    assert elapsed < 0.14
    assert len(payload["sections"]) == 4

    recommendations._CACHE.clear()
    cached = recommendations._cache_get("default:books:speed-user")
    assert cached == payload


def test_audiobook_listening_and_book_reading_do_not_share_signals(monkeypatch, tmp_path):
    settings = type("Settings", (), {"app_user_data_dir": tmp_path})()
    monkeypatch.setattr(recommendations, "get_settings", lambda: settings)
    recommendations.record_signal("reader-a", "read", title="Print title")
    recommendations.record_signal("reader-a", "listen", title="Audio title", kind="audiobooks")
    recommendations.record_signal("reader-b", "listen", title="Other audio", kind="audiobooks")

    assert [row["title"] for row in recommendations.recommendation_signals("reader-a")] == ["Print title"]
    assert [row["title"] for row in recommendations.recommendation_signals("reader-a", kind="audiobooks")] == ["Audio title"]
    assert [row["title"] for row in recommendations.recommendation_signals("reader-b", kind="audiobooks")] == ["Other audio"]
