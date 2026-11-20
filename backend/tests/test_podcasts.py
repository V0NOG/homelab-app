from contextlib import asynccontextmanager

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import music
from app.services.music import podcasts


@pytest.fixture
def client(monkeypatch):
    app = FastAPI()
    app.include_router(music.router, prefix="/api/v1/music")
    monkeypatch.setattr(music, "require_auth", lambda _: {"sub": "listener"})
    return TestClient(app)


def test_lists_only_audio_and_keeps_enclosure_urls_server_side(client, monkeypatch):
    episodes = podcasts.parse_feed(b"""<rss><channel>
      <item><guid>episode-one</guid><title>One &amp; two</title>
      <enclosure type="audio/mpeg" url="https://audio.example/one.mp3"/></item>
      <item><guid>episode-one</guid><title>Duplicate</title>
      <enclosure type="audio/mpeg" url="https://audio.example/duplicate.mp3"/></item>
      <item><title>Video</title><enclosure type="video/mp4" url="https://audio.example/video.mp4"/></item>
    </channel></rss>""")

    async def load(show_id):
        return {"id": show_id, "title": "Example"}, episodes

    monkeypatch.setattr(podcasts, "load_show", load)
    response = client.get("/api/v1/music/podcasts/123")
    assert response.status_code == 200
    assert response.json()["episodes"] == [
        {"id": next(iter(episodes)), "title": "One & two", "published": "", "duration": "", "artwork": ""}
    ]


def test_audio_range_and_upstream_cleanup(client, monkeypatch):
    recorded = []

    async def load(show_id):
        return {"id": show_id}, {"episode": {"url": "https://audio.example/test.mp3"}}

    @asynccontextmanager
    async def upstream(url, *, method, headers):
        recorded.append((url, method, headers))

        class Response:
            status_code = 206
            headers = {"content-range": "bytes 0-2/30", "content-length": "3", "content-type": "audio/mpeg"}

            async def aiter_raw(self):
                yield b"ID3"

        try:
            yield Response()
        finally:
            recorded.append("closed")

    monkeypatch.setattr(podcasts, "load_show", load)
    monkeypatch.setattr(podcasts, "public_stream", upstream)
    url = "/api/v1/music/podcasts/123/episodes/episode/stream"
    response = client.get(url, headers={"Range": "bytes=0-2"})
    assert response.status_code == 206
    assert response.content == b"ID3"
    assert response.headers["content-range"] == "bytes 0-2/30"
    assert recorded == [("https://audio.example/test.mp3", "GET", {"Range": "bytes=0-2"}), "closed"]


def test_library_keeps_follow_save_and_favorite_private(client, monkeypatch, tmp_path):
    from types import SimpleNamespace

    monkeypatch.setattr(podcasts, "get_settings", lambda: SimpleNamespace(app_user_data_dir=tmp_path))
    monkeypatch.setattr(music, "require_auth", lambda request: {"sub": request.headers.get("x-user", "listener")})
    episode_id = "b" * 32

    async def load(show_id):
        return {"id": show_id, "title": "Show"}, {episode_id: {"id": episode_id, "title": "Episode", "url": "https://public.example/audio.mp3"}}

    monkeypatch.setattr(podcasts, "load_show", load)
    path = "/api/v1/music/podcasts/library"
    client.put(f"{path}/following/123?enabled=true").raise_for_status()
    client.put(f"{path}/saved/123?enabled=true&episode_id={episode_id}").raise_for_status()
    client.put(f"{path}/favorites/123?enabled=true&episode_id={episode_id}").raise_for_status()
    library = client.get(path).json()
    assert "123" in library["following"]
    assert "url" not in library["saved"][f"123:{episode_id}"]["episode"]
    assert not any(client.get(path, headers={"x-user": "other"}).json().values())
    client.put(f"{path}/saved/123?enabled=false&episode_id={episode_id}").raise_for_status()
    library = client.get(path).json()
    assert not library["saved"] and library["favorites"] and library["following"]


def test_high_resolution_publisher_art_and_apple_fallback():
    show = podcasts._show({"id": 1, "name": "Show", "artworkUrl100": "https://is1-ssl.mzstatic.com/a/100x100bb.jpg"})
    assert show["artwork"].endswith("/1200x1200bb.jpg")
    show["artwork"] = ""
    podcasts.parse_feed(b"""<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
      <itunes:image href="https://publisher.example/cover.png"/>
    </channel></rss>""", show=show)
    assert show["artwork"] == "https://publisher.example/cover.png"


def test_episode_artwork_proxies_publisher_and_falls_back_to_show(client, monkeypatch):
    async def load(show_id):
        return {"id": show_id, "artwork": "https://apple.example/show.jpg"}, {
            "present": {"artwork": "https://publisher.example/episode.jpg"},
            "missing": {"artwork": "https://publisher.example/missing.jpg"},
        }

    @asynccontextmanager
    async def upstream(url):
        class Response:
            status_code = 200
            headers = {"content-type": "text/html" if "missing" in url else "image/jpeg"}

            async def aiter_bytes(self):
                yield b"show-image" if "show" in url else b"episode-image"

        yield Response()

    monkeypatch.setattr(podcasts, "load_show", load)
    monkeypatch.setattr(podcasts, "public_stream", upstream)
    base = "/api/v1/music/podcasts/123/episodes/"
    art = client.get(base + "present/artwork")
    assert art.status_code == 200
    assert art.headers["content-type"] == "image/jpeg"
    assert art.content == b"episode-image"
    fallback = client.get(base + "missing/artwork")
    assert fallback.history[0].status_code == 307
    assert fallback.content == b"show-image"
    assert client.get(base + "unknown/artwork").status_code == 404


def test_episode_detail_loads_safe_notes_without_bloating_lists(client, monkeypatch):
    episodes = podcasts.parse_feed(b'''<rss xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
      <item><guid>notes</guid><title>A long conversation</title>
      <description>Short summary</description>
      <content:encoded><![CDATA[<p>First &amp; second.</p><script>bad()</script><style>hidden</style><ul><li>One</li><li>Two</li></ul><img src="https://tracker.example/pixel"><p>Last paragraph.</p>]]></content:encoded>
      <enclosure type="audio/mpeg" url="https://audio.example/one.mp3"/></item>
      <item><guid>summary</guid><title>Summary only</title><itunes:summary>Fallback text</itunes:summary>
      <enclosure type="audio/mpeg" url="https://audio.example/two.mp3"/></item>
    </channel></rss>''')
    async def load(show_id):
        return {"id": show_id, "title": "Show"}, episodes
    monkeypatch.setattr(podcasts, "load_show", load)
    listing = client.get('/api/v1/music/podcasts/123').json()['episodes']
    assert all('description' not in row and 'url' not in row for row in listing)
    data = client.get('/api/v1/music/podcasts/123/episodes/' + listing[0]['id']).json()
    assert data['episode']['description'] == 'First & second.\n\n• One\n\n• Two\n\nLast paragraph.'
    assert 'url' not in data['episode']
    assert list(episodes.values())[1]['description'] == 'Fallback text'
    assert client.get('/api/v1/music/podcasts/123/episodes/' + 'f' * 32).status_code == 404
    assert client.get('/api/v1/music/podcasts/123/episodes/invalid').status_code == 404
    assert len(podcasts.episode_notes('x' * 100000)) == 12000
