import asyncio
from pathlib import Path

import httpx

from app.routers import manga as manga_router
from app.services.manga.sources import registry

ROOT = Path(__file__).resolve().parents[2]


class _Fake:
    def __init__(self, label):
        self.label = label


def test_series_sources_lists_each_site_and_drops_empty_duplicates(monkeypatch):
    monkeypatch.setattr(registry, "SOURCES", {"mgeko": _Fake("MangaGeko"), "asurascans": _Fake("Asura Scans")})

    async def candidates(source, source_id, title="", refresh=False):
        return [
            {"source": "mgeko", "source_id": "lazy", "title": "Lazy Sovereign"},
            {"source": "asurascans", "source_id": "lazy-a", "title": "Lazy Sovereign"},
            {"source": "asurascans", "source_id": "lazy-dead", "title": "Lazy Sovereign"},
            {"source": "asurascans", "source_id": "lazy-a", "title": "Lazy Sovereign"},
        ]

    async def chapters(source, source_id, refresh=False, limit=200):
        rows = {"lazy": 73, "lazy-a": 72, "lazy-dead": 0}[source_id]
        return {"chapters": [{"chapter": str(n)} for n in range(rows, 0, -1)]}

    monkeypatch.setattr(registry, "equivalent_series_candidates", candidates)
    monkeypatch.setattr(registry, "get_chapters", chapters)

    rows = asyncio.run(registry.series_sources("mgeko", "lazy", title="Lazy Sovereign"))

    assert [(r["source"], r["source_id"], r["chapter_count"]) for r in rows] == [
        ("mgeko", "lazy", 73),
        ("asurascans", "lazy-a", 72),
    ]
    assert rows[0]["current"] is True and rows[0]["label"] == "MangaGeko"
    assert rows[1]["latest_chapter"] == "72"


def test_image_proxy_retries_a_timed_out_page(monkeypatch):
    calls = []

    async def once(url):
        calls.append(url)
        if len(calls) == 1:
            raise httpx.ReadTimeout("slow")
        return "ok"

    monkeypatch.setattr(manga_router, "_fetch_image_once", once)
    assert asyncio.run(manga_router._fetch_image("https://imgsrv5.com/a.jpg")) == "ok"
    assert len(calls) == 2
    assert manga_router._IMAGE_TIMEOUT.read >= 15


def test_reader_has_source_picker_and_no_white_loading_pages():
    html = (ROOT / "frontend/index.html").read_text()
    js = (ROOT / "frontend/js/views/manga-cinema.js").read_text()
    css = (ROOT / "frontend/css/polish.css").read_text()
    assert "readerOverlay === 'sources'" in html
    assert "switchReaderSource(row)" in html
    assert "Try another source" in html
    assert "mangaDetailSources" in html
    assert "'is-loading': !readerImageErrors[index] && !readerLoadedPages[index]" in html
    assert "hl_manga_source_pref:" in js
    assert "const pref = opts.keepSource ? null : this.mangaSourcePref();" in js
    assert ".mangaImmersivePageFrame.is-loading img" in css
    pm3 = (ROOT / "frontend/js/phone/pm3.js").read_text()
    assert "SH.msrc" in pm3 and "hl_manga_source_pref:" in pm3
