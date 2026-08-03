from pathlib import Path

from app.services.books import activity as book_activity


def test_book_activity_tracks_initial_owner_and_unique_delivery_users(monkeypatch, tmp_path):
    settings = type("Settings", (), {"app_user_data_dir": tmp_path})()
    monkeypatch.setattr(book_activity, "get_settings", lambda: settings)

    book_activity.record("Frank Herbert/Dune.epub", "Dune", "library_download", "connor", "Connor")
    book_activity.record("Frank Herbert/Dune.epub", "Dune", "device_download", "connor", "Connor", target="Desktop browser")
    book_activity.record("Frank Herbert/Dune.epub", "Dune", "kindle", "alex", "Alex", target="Kindle")
    book_activity.record("Frank Herbert/Dune.epub", "Dune", "kindle", "alex", "Alex", target="Kindle", at=9999999999)
    book_activity.record("Frank Herbert/Dune.epub", "Dune", "kobo", "connor", "Connor", target="Kobo")

    summary = book_activity.summary("Frank Herbert/Dune.epub", "Dune")
    assert summary["initial_download"]["display_name"] == "Connor"
    assert [user["display_name"] for user in summary["device_users"]] == ["Connor"]
    assert [user["display_name"] for user in summary["kindle_users"]] == ["Alex"]
    assert [user["display_name"] for user in summary["kobo_users"]] == ["Connor"]
    assert len(summary["events"]) == 5
    assert (tmp_path / "books" / "activity.json").exists()


def test_book_activity_attach_is_honest_for_untracked_books(monkeypatch, tmp_path):
    settings = type("Settings", (), {"app_user_data_dir": tmp_path})()
    monkeypatch.setattr(book_activity, "get_settings", lambda: settings)
    rows = book_activity.attach([{"rel": "Old.epub", "name": "Old"}])
    assert rows[0]["book_activity"]["tracked"] is False
    assert rows[0]["book_activity"]["initial_download"] is None


def test_book_library_filter_is_per_user_and_includes_device_delivery(monkeypatch, tmp_path):
    settings = type("Settings", (), {"app_user_data_dir": tmp_path})()
    monkeypatch.setattr(book_activity, "get_settings", lambda: settings)
    book_activity.record("Dune.epub", "Dune", "library_download", "connor", "Connor")
    book_activity.record("Foundation.epub", "Foundation", "device_download", "alex", "Alex", target="Kobo")

    items = [{"rel": "Dune.epub", "name": "Dune"}, {"rel": "Foundation.epub", "name": "Foundation"}, {"rel": "Legacy.epub", "name": "Legacy"}]
    assert [row["name"] for row in book_activity.filter_for_user(items, ["Connor"])] == ["Dune"]
    assert [row["name"] for row in book_activity.filter_for_user(items, ["alex"])] == ["Foundation"]


def test_book_library_remove_is_private_reversible_and_keeps_other_users(monkeypatch, tmp_path):
    settings = type("Settings", (), {"app_user_data_dir": tmp_path})()
    monkeypatch.setattr(book_activity, "get_settings", lambda: settings)
    items = [{"rel": "Dune.epub", "name": "Dune"}]
    book_activity.record("Dune.epub", "Dune", "library_download", "connor", "Connor", at=100)
    book_activity.record("Dune.epub", "Dune", "kindle", "alex", "Alex", at=101)
    book_activity.record("Dune.epub", "Dune", "library_remove", "connor", "Connor", at=102)

    assert book_activity.filter_for_user(items, ["connor"]) == []
    assert [row["name"] for row in book_activity.filter_for_user(items, ["alex"])] == ["Dune"]

    book_activity.record("Dune.epub", "Dune", "device_download", "connor", "Connor", at=103)
    assert [row["name"] for row in book_activity.filter_for_user(items, ["connor"])] == ["Dune"]
