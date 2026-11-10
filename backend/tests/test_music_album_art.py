"""Album art lookup picks the song's own studio album, not a single or comp."""
import asyncio

from app.services.music import hires_art as art


def _it(artist, track, coll, date, art_id="x", coll_artist=None):
    row = {"artistName": artist, "trackName": track, "collectionName": coll, "releaseDate": date,
           "artworkUrl100": f"https://is1-ssl.mzstatic.com/image/thumb/{art_id}/100x100bb.jpg"}
    if coll_artist:
        row["collectionArtistName"] = coll_artist
    return row


def test_song_lookup_prefers_earliest_studio_album_over_single_and_best_of():
    rows = [
        _it("Radiohead", "Creep", "Creep - Single", "1992-09-21T07:00:00Z", "single"),
        _it("Radiohead", "Creep", "Radiohead: The Best Of", "2008-06-02T07:00:00Z", "best"),
        _it("Radiohead", "Creep", "Pablo Honey", "1993-02-22T08:00:00Z", "pablo"),
        _it("Radiohead", "Creep (Acoustic)", "My Iron Lung - EP", "1994-01-01T08:00:00Z", "ep"),
    ]
    hit = art.pick_itunes_song(rows, "Radiohead", "Creep")
    assert hit["album"] == "Pablo Honey"
    assert hit["large"].endswith("/pablo/1200x1200bb.jpg")
    assert hit["small"].endswith("/pablo/600x600bb.jpg")


def test_song_lookup_skips_various_artists_compilations():
    rows = [
        _it("Blur", "Coffee & TV", "Hit Collection 2000", "1999-01-01T00:00:00Z", "comp", "Various Artists"),
        _it("Blur", "Coffee & TV", "13", "1999-03-15T00:00:00Z", "thirteen"),
    ]
    assert art.pick_itunes_song(rows, "Blur", "Coffee & TV")["album"] == "13"


def test_main_artist_and_youtube_title_split():
    assert art.main_artist("Massive Attack; Horace Andy") == "Massive Attack"
    assert art.main_artist("Massive Attack, Hope Sandoval") == "Massive Attack"
    assert art.main_artist("DMA's") == "DMA's"
    pairs = art.candidates("Unofficial Remasters", "The Crystal Method - Busy Child (Unofficial remaster)")
    assert ("The Crystal Method", "Busy Child (Unofficial remaster)") in pairs


def test_compilation_album_names_are_not_trusted():
    for name in ["Hit Collection 2000", "Triple J's Hottest 100, Volume 28 (2020)", "Eleven Promos",
                 "Collected", "Greatest Hits"]:
        assert art.is_compilation(name), name
    for name in ["Mezzanine", "OK Computer", "The Fat of the Land - Expanded Edition", "Heligoland", "For Now"]:
        assert not art.is_compilation(name), name


def test_album_lookup_matches_name_and_artist():
    rows = [
        {"artistName": "Massive Attack", "collectionName": "Collected", "artworkUrl100": "https://a/c/100x100bb.jpg"},
        {"artistName": "Massive Attack", "collectionName": "Mezzanine (Remastered)", "artworkUrl100": "https://a/m/100x100bb.jpg"},
        {"artistName": "Someone", "collectionName": "Mezzanine", "artworkUrl100": "https://a/o/100x100bb.jpg"},
    ]
    hit = art.pick_itunes_album(rows, "Massive Attack", "Mezzanine")
    assert hit and "/m/" in hit["large"]
    rows = [{"artistName": "The Prodigy", "collectionName": "The Fat of the Land (Expanded Edition)",
             "artworkUrl100": "https://a/f/100x100bb.jpg"}]
    assert art.pick_itunes_album(rows, "The Prodigy", "The Fat of the Land - Expanded Edition")


def test_musicbrainz_picks_original_studio_album():
    recs = [{
        "title": "Angel",
        "artist-credit": [{"name": "Massive Attack"}],
        "releases": [
            {"status": "Official", "date": "2006-03-27",
             "release-group": {"id": "coll", "title": "Collected", "primary-type": "Album", "secondary-types": ["Compilation"]}},
            {"status": "Official", "date": "1998-04-20",
             "release-group": {"id": "mezz", "title": "Mezzanine", "primary-type": "Album"}},
            {"status": "Official", "date": "1998-07-13",
             "release-group": {"id": "single", "title": "Angel", "primary-type": "Single"}},
        ],
    }]
    hit = art.pick_mb_recording(recs, "Massive Attack", "Angel")
    assert hit["album"] == "Mezzanine"
    assert hit["large"] == "https://coverartarchive.org/release-group/mezz/front-1200"


def test_deezer_song_skips_compilations():
    rows = [
        {"title": "Criminals", "artist": {"name": "DMA'S"}, "album": {"title": "Triple J's Hottest 100, Vol. 28", "cover_xl": "https://d/comp.jpg"}},
        {"title": "Criminals", "artist": {"name": "DMA'S"}, "album": {"title": "The Glow", "cover_xl": "https://d/glow.jpg", "cover_big": "https://d/glow500.jpg"}},
    ]
    hit = art.pick_deezer_song(rows, "DMA’s", "Criminals")
    assert hit == {"large": "https://d/glow.jpg", "small": "https://d/glow500.jpg", "album": "The Glow"}


def test_album_art_uses_cache_and_sizes(tmp_path, monkeypatch):
    monkeypatch.setattr(art, "_cache_root", lambda: tmp_path)
    calls = []

    async def fake_lookup(client, artist, title, album):
        calls.append((artist, title, album))
        return [({"large": "L", "small": "S", "album": "Mezzanine"}, "itunes")]

    async def fake_download(client, url, min_bytes):
        return (url.encode() * 10, "image/jpeg")

    monkeypatch.setattr(art, "_lookup", fake_lookup)
    monkeypatch.setattr(art, "_download", fake_download)

    async def run():
        small = await art.album_art("Massive Attack; Horace Andy", "Angel", "Mezzanine", "small")
        large = await art.album_art("Massive Attack", "Dissolved Girl", "Mezzanine", "large")
        return small, large

    small, large = asyncio.run(run())
    assert small[0].startswith(b"S") and large[0].startswith(b"L")
    assert len(calls) == 1  # same album → one lookup


def test_cover_kind_and_id():
    from app.services.media import navidrome as nav
    assert nav._cover_kind_and_id("mf-abc123_6543f0") == ("mf", "abc123")
    assert nav._cover_kind_and_id("al-xyz_1") == ("al", "xyz")
    assert nav._cover_kind_and_id("xyz") == ("", "xyz")
    assert nav.cover_url("al-1_2").endswith("?r=" + nav.COVER_REV)


def test_search_text_keeps_ampersand():
    assert art.search_text("Coffee & TV") == "Coffee & TV"
    assert art.search_text("Busy Child (Unofficial remaster)") == "Busy Child"
    assert art.search_text("Angel - 2019 Remaster") == "Angel"
    assert art.search_text("Paradise Circus feat. Hope Sandoval") == "Paradise Circus"


def test_best_of_names_and_escaped_titles():
    assert art.is_compilation("Midlife: A Beginner's Guide to Blur (Deluxe Version)")
    assert art.search_text("Coffee &amp; TV") == "Coffee & TV"
    assert art._same("Coffee &amp; TV", "Coffee & TV")


def test_song_lookup_asks_musicbrainz_for_the_album_then_gets_sharp_art(monkeypatch):
    seen = {}

    async def fake_mb(client, path, query):
        return {"recordings": [{"title": "Coffee & TV", "artist-credit": [{"name": "Blur"}], "releases": [
            {"status": "Official", "date": "1999-03-15", "release-group": {"id": "rg13", "title": "13", "primary-type": "Album"}},
            {"status": "Official", "date": "2009-06-15", "release-group": {"id": "mid", "title": "Midlife", "primary-type": "Album", "secondary-types": ["Compilation"]}},
        ]}]}

    async def fake_find_album(client, artist, album, use_mb=True):
        seen["album"] = album
        return [({"large": "L13", "small": "S13", "album": album}, "itunes")]

    monkeypatch.setattr(art, "_mb", fake_mb)
    monkeypatch.setattr(art, "_find_album", fake_find_album)
    out = asyncio.run(art._find_song_album(None, "Blur", "Coffee & TV"))
    assert seen["album"] == "13"
    assert out[0][0]["large"] == "L13" and out[-1][1] == "caa"


def test_failed_lookup_is_only_a_short_miss(tmp_path, monkeypatch):
    import json
    monkeypatch.setattr(art, "_cache_root", lambda: tmp_path)

    async def rate_limited(client, artist, title, album):
        art._note_failure()  # e.g. iTunes 429
        return []

    async def no_match(client, artist, title, album):
        return []

    monkeypatch.setattr(art, "_lookup", rate_limited)
    assert asyncio.run(art.album_art("Massive Attack", "Angel", "Mezzanine")) is None
    info = json.loads((tmp_path / (art.cache_key("Massive Attack", "Angel", "Mezzanine") + ".json")).read_text())
    assert info["miss"] and info["ttl"] == art._SOFT_MISS_TTL

    monkeypatch.setattr(art, "_lookup", no_match)
    assert asyncio.run(art.album_art("Nobody", "Nothing", "")) is None
    info = json.loads((tmp_path / (art.cache_key("Nobody", "Nothing", "") + ".json")).read_text())
    assert info["ttl"] == art._MISS_TTL
