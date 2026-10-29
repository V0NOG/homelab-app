import asyncio

from app.services.manga.sources import comick, registry


def test_comick_reads_every_chapter_page(monkeypatch):
    calls = []

    def fake_get(path, params=None):
        calls.append(params["page"])
        start = (params["page"] - 1) * params["limit"]
        total = 650
        rows = [
            {"hid": f"h{n}", "chap": str(total - n)}
            for n in range(start, min(start + params["limit"], total))
        ]
        return {"chapters": rows}

    monkeypatch.setattr(comick, "_comick_get", fake_get)
    chapters = asyncio.run(comick.ComickSource().get_chapters("series", limit=2000))
    assert calls == [1, 2, 3]
    assert len(chapters) == 650
    assert chapters[-1].chapter == "1"


def test_merge_searches_other_sources_concurrently(monkeypatch):
    started = []

    class Slow:
        def __init__(self, key):
            self.key = key

        async def search(self, title, limit=4):
            started.append(self.key)
            await asyncio.sleep(0.2)
            return []

    sources = {key: Slow(key) for key in ("a", "b", "c", "d")}
    monkeypatch.setattr(registry, "SOURCES", sources)
    monkeypatch.setattr(registry, "enabled_source_keys", lambda explicit=None: list(sources))
    monkeypatch.setattr(registry.store, "get_source_mappings", lambda source, source_id: [])

    async def run():
        loop = asyncio.get_running_loop()
        began = loop.time()
        await registry._mapped_series_candidates({"source": "a", "source_id": "1", "title": "Berserk"}, refresh=False)
        return loop.time() - began

    elapsed = asyncio.run(run())
    assert sorted(started) == ["b", "c", "d"]
    assert elapsed < 0.5
