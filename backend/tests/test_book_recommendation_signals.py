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
