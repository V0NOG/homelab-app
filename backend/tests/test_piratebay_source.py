import asyncio

from app.services.torrent.sources.piratebay import PirateBaySource


def test_tv_search_includes_hd_tv_category(monkeypatch):
    source = PirateBaySource()
    calls = []

    async def fake_search(query, category, timeout=8.0):
        calls.append((query, category))
        return []

    monkeypatch.setattr(source, "_search_category", fake_search)

    asyncio.run(source.search("Mr Inbetween S01", "tv"))

    assert calls == [("Mr Inbetween S01", "200")]


def test_anime_search_includes_hd_tv_category(monkeypatch):
    source = PirateBaySource()
    calls = []

    async def fake_search(query, category, timeout=8.0):
        calls.append((query, category))
        return []

    monkeypatch.setattr(source, "_search_category", fake_search)

    asyncio.run(source.search("Example S01", "anime"))

    assert calls == [("Example S01", "200")]
