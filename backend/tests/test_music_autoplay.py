import asyncio
import random

from app.services.music import autoplay


def _song(i, artist, genre="Rock", title=None):
    return {"id": str(i), "title": title or f"Song {i}", "artist": artist, "genre": genre, "album": "A"}


CATALOG = (
    [_song(1, "Radiohead", "Alt")]
    + [_song(10 + i, "Radiohead", "Alt") for i in range(5)]
    + [_song(20 + i, "Portishead", "Trip-hop") for i in range(4)]
    + [_song(30 + i, "Muse", "Alt") for i in range(4)]
    + [_song(40 + i, "Abba", "Pop") for i in range(10)]
)


def test_radio_prefers_similar_artists_same_artist_and_genre():
    seed = CATALOG[0]
    out = autoplay.build_radio(seed, CATALOG, similar_artists=["Portishead"], exclude={"11"},
                               limit=8, rng=random.Random(1))
    ids = [s["id"] for s in out]
    assert "1" not in ids and "11" not in ids
    assert len(ids) == len(set(ids)) == 8
    artists = [s["artist"] for s in out]
    # Similar artist, same artist and same genre come before the library filler.
    assert {"Portishead", "Radiohead", "Muse"} <= set(artists[:6])
    assert artists.count("Radiohead") <= 3 and artists.count("Portishead") <= 2
    assert all(s["autoplay"] and s["reason"] for s in out)


def test_radio_fills_from_library_and_skips_duplicate_titles():
    seed = _song(1, "Nobody", "None")
    catalog = [seed, _song(2, "Nobody", "None", title="Song 1")] + [_song(100 + i, f"A{i}", "X") for i in range(6)]
    out = autoplay.build_radio(seed, catalog, limit=5, rng=random.Random(2))
    assert len(out) == 5
    assert "2" not in [s["id"] for s in out]  # same artist + title as the seed
    assert all(s["reason"] for s in out)


def test_similar_songs_uses_catalog(monkeypatch):
    async def fake_songs(limit=1000, **kw):
        return {"items": CATALOG}

    async def fake_get(path, params=None, **kw):
        if "getSimilarSongs2" in path:
            return {"similarSongs2": {"song": [{"id": "30", "title": "Song 30", "artist": "Muse"}]}}
        return {}

    async def fake_artists(artist):
        return ["Portishead"]

    monkeypatch.setattr(autoplay.nav, "songs", fake_songs)
    monkeypatch.setattr(autoplay.nav, "_get", fake_get)
    monkeypatch.setattr(autoplay, "_similar_artists", fake_artists)
    res = asyncio.run(autoplay.similar_songs("1", limit=6))
    assert res["seed"]["artist"] == "Radiohead"
    assert res["items"][0]["id"] == "30"
    assert len(res["items"]) == 6


def test_similar_songs_unknown_seed(monkeypatch):
    async def fake_songs(limit=1000, **kw):
        return {"items": []}

    async def fake_get(path, params=None, **kw):
        return {}

    monkeypatch.setattr(autoplay.nav, "songs", fake_songs)
    monkeypatch.setattr(autoplay.nav, "_get", fake_get)
    assert asyncio.run(autoplay.similar_songs("nope")) == {"seed": None, "items": []}


def test_find_seed_matches_library_song_by_title_and_artist():
    from app.services.music.autoplay import find_seed
    catalog = [{"id": "n1", "title": "Midnight City", "artist": "M83", "genre": "Synthpop"}]
    assert find_seed(catalog, "midnight city", "m83")["id"] == "n1"


def test_find_seed_makes_artist_seed_for_songs_outside_the_library():
    from app.services.music.autoplay import find_seed
    catalog = [{"id": "n1", "title": "Wait", "artist": "M83", "genre": "Synthpop"}]
    seed = find_seed(catalog, "Outro", "M83")
    assert seed["id"] == "" and seed["artist"] == "M83" and seed["genre"] == "Synthpop"
    assert find_seed(catalog, "", "") is None


def test_hires_art_picks_large_itunes_and_deezer_covers():
    from app.services.music import hires_art
    rows = [
        {"artistName": "Someone Else", "collectionName": "Hurry Up", "artworkUrl100": "https://x/a/100x100bb.jpg"},
        {"artistName": "M83", "trackName": "Midnight City", "collectionName": "Hurry Up, We're Dreaming",
         "artworkUrl100": "https://is1-ssl.mzstatic.com/image/thumb/a/100x100bb.jpg"},
    ]
    url = hires_art.pick_itunes(rows, "M83", "Midnight City (Official Video)", "Hurry Up, We're Dreaming")
    assert url.endswith("/1200x1200bb.jpg")
    deezer = [{"title": "Midnight City", "artist": {"name": "M83"}, "album": {"title": "Hurry Up", "cover_xl": "https://d/xl.jpg"}}]
    assert hires_art.pick_deezer(deezer, "M83", "Midnight City", "") == "https://d/xl.jpg"
    assert hires_art.pick_deezer(deezer, "Other", "Midnight City", "") == ""
