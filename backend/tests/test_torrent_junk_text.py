from pathlib import Path

from app.routers import torrents


def _actions(tmp_path: Path, names: list[str]) -> dict[str, str]:
    for name in names:
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")
    return {f["rel"]: f["default_action"] for f in torrents._collect_files(tmp_path)}


def test_text_beside_video_is_junk(tmp_path):
    actions = _actions(tmp_path, [
        "Movie.2024.1080p.mkv",
        "Movie.2024.1080p.en.srt",
        "Downloaded From XYZ.txt",
        "Visit Site.html",
        "RARBG.com.url",
        "setup.exe",
    ])
    assert actions["Movie.2024.1080p.mkv"] == "keep"
    assert actions["Movie.2024.1080p.en.srt"] == "keep"
    assert actions["Downloaded From XYZ.txt"] == "delete"
    assert actions["Visit Site.html"] == "delete"
    assert actions["RARBG.com.url"] == "delete"
    assert actions["setup.exe"] == "delete"


def test_text_beside_music_and_ebook_is_junk(tmp_path):
    actions = _actions(tmp_path, ["Album/01 Song.flac", "Album/info.txt", "Book.epub", "readme.txt"])
    assert actions["Album/01 Song.flac"] == "keep"
    assert actions["Book.epub"] == "keep"
    assert actions["Album/info.txt"] == "delete"
    assert actions["readme.txt"] == "delete"


def test_text_only_release_is_still_a_book(tmp_path):
    actions = _actions(tmp_path, ["Pride and Prejudice.txt", "cover.jpg"])
    assert actions["Pride and Prejudice.txt"] == "keep"


GB = 1024 * 1024 * 1024


def _prep(dest, title, files, candidates=(), suggested=None):
    return {
        "suggested_dest": dest,
        "title": title,
        "files": [
            {"rel": rel, "ext": Path(rel).suffix.lower(), "size": size, "default_action": "keep", "is_sample": False}
            for rel, size in files
        ],
        "candidates": list(candidates),
        "suggested": suggested or {},
    }


def test_auto_move_movie_with_tmdb_match_drops_extras():
    prep = _prep(
        "movies",
        "Dune.Part.Two.2024.1080p.WEB-DL",
        [("Dune.Part.Two.2024.1080p.mkv", 6 * GB), ("Featurettes/Making Of.mkv", GB // 2), ("Dune.Part.Two.2024.en.srt", 1000)],
        candidates=[{"title": "Dune: Part Two", "year": "2024"}],
        suggested={"year": "2024"},
    )
    body, reason = torrents._auto_move_plan({"id": "q1", "title": prep["title"]}, prep)
    assert body is not None, reason
    assert body["dest_type"] == "movies"
    assert body["title"] == "Dune Part Two"
    assert body["year"] == 2024
    assert body["keep_files"] == ["Dune.Part.Two.2024.1080p.mkv", "Dune.Part.Two.2024.en.srt"]


def test_auto_move_refuses_wrong_tmdb_match_or_year():
    files = [("Heat.1995.mkv", 4 * GB)]
    wrong_title = _prep("movies", "Heat.1995.1080p", files, candidates=[{"title": "The Heat", "year": "2013"}])
    assert torrents._auto_move_plan({"id": "q"}, wrong_title)[0] is None
    wrong_year = _prep("movies", "Heat.1995.1080p", files, candidates=[{"title": "Heat", "year": "1986"}])
    assert torrents._auto_move_plan({"id": "q"}, wrong_year)[0] is None
    no_match = _prep("movies", "Heat.1995.1080p", files)
    assert torrents._auto_move_plan({"id": "q"}, no_match)[0] is None
    searched = _prep("movies", "Heat.1995.1080p", files)
    assert torrents._auto_move_plan({"id": "q", "media_title": "Heat"}, searched)[0] is not None


def test_auto_move_refuses_two_feature_length_videos():
    prep = _prep(
        "movies", "Heat.1995.1080p", [("Heat.1995.cd1.mkv", 2 * GB), ("Heat.1995.cd2.mkv", 2 * GB)],
        candidates=[{"title": "Heat", "year": "1995"}],
    )
    assert torrents._auto_move_plan({"id": "q"}, prep)[0] is None


def test_auto_move_tv_season_pack_needs_every_episode_numbered():
    files = [(f"Severance.S02E0{n}.1080p.mkv", GB) for n in range(1, 4)]
    prep = _prep("tv", "Severance.S02.1080p.WEB", files, candidates=[{"title": "Severance"}], suggested={"season": 2})
    body, reason = torrents._auto_move_plan({"id": "q"}, prep)
    assert body is not None, reason
    assert body["dest_type"] == "tv" and body["season"] == 2 and body["tv_auto_split"] is True
    assert len(body["keep_files"]) == 3

    prep = _prep("tv", "Severance.S02.1080p.WEB", files + [("Severance.Bonus.mkv", GB)], candidates=[{"title": "Severance"}])
    assert torrents._auto_move_plan({"id": "q"}, prep)[0] is None


def test_auto_move_tv_requested_episode_must_match():
    prep = _prep("tv", "Severance.S02E03.1080p", [("Severance.S02E04.mkv", GB)], candidates=[{"title": "Severance"}])
    entry = {"id": "q", "requested_season": 2, "requested_episode": 3}
    assert torrents._auto_move_plan(entry, prep)[0] is None


def test_auto_move_never_touches_music():
    prep = _prep("music", "Artist - Album", [("01.flac", 30_000_000)], candidates=[{"title": "Album"}])
    assert torrents._auto_move_plan({"id": "q"}, prep)[0] is None


def test_auto_move_once_moves_confident_movie_without_a_browser(tmp_path, monkeypatch):
    import asyncio

    staging = tmp_path / "Heat.1995.1080p"
    staging.mkdir()
    film = staging / "Heat.1995.1080p.mkv"
    with film.open("wb") as fh:
        fh.truncate(400 * 1024 * 1024)
    (staging / "Visit Us.txt").write_text("spam")
    entry = {"id": "q1", "title": "Heat.1995.1080p", "status": "ready", "category": "movies", "staging_dir": str(staging)}
    monkeypatch.setattr(torrents.dl_queue, "all_items", lambda state="all": [entry])
    monkeypatch.setattr(torrents.dl_queue, "get_item", lambda qid: entry if qid == "q1" else None)

    async def fake_search_movie(query, year=None):
        return [{"id": 949, "title": "Heat", "release_date": "1995-12-15"}], ""

    async def noop(*args, **kwargs):
        return None

    calls = []

    async def fake_process(body, claims):
        calls.append(body)

    monkeypatch.setattr(torrents.tmdb, "search_movie", fake_search_movie)
    monkeypatch.setattr(torrents.tmdb, "movie_label", lambda m: m["title"])
    monkeypatch.setattr(torrents.dl_queue, "mark_reviewed", noop)
    monkeypatch.setattr(torrents, "_process_body", fake_process)
    torrents._AUTO_MOVE_SKIPPED.clear()

    assert asyncio.run(torrents.auto_move_once()) == 1
    assert calls[0]["dest_type"] == "movies"
    assert calls[0]["title"] == "Heat" and calls[0]["year"] == 1995
    assert calls[0]["keep_files"] == ["Heat.1995.1080p.mkv"]


def test_badges_skip_downloads_the_auto_mover_still_owns(monkeypatch):
    import time

    entry = {"id": "q2", "status": "ready", "category": "movies", "completed_at": int(time.time()), "staging_dir": "/s"}
    monkeypatch.setattr(torrents.dl_queue, "get_item", lambda qid: entry if qid == "q2" else None)
    torrents._AUTO_MOVE_SKIPPED.clear()
    assert torrents.awaiting_auto_move("q2") is True

    # Once the auto-mover leaves it for review, it counts again.
    torrents._AUTO_MOVE_SKIPPED["q2"] = (torrents._auto_move_signature(entry), "Title is not a confident match.")
    assert torrents.awaiting_auto_move("q2") is False

    # Legacy ebook auto-import jobs and stale items do not wait on this mover.
    torrents._AUTO_MOVE_SKIPPED.clear()
    entry.update(category="books", book_auto_import=True)
    assert torrents.awaiting_auto_move("q2") is False
    entry.update(category="tv", book_auto_import=False, completed_at=int(time.time()) - 3600)
    assert torrents.awaiting_auto_move("q2") is False


def test_auto_move_multi_season_pack_with_extras_folder():
    root = "Phineas and Ferb (2007) Season 1-4 (1080p WEB-DL x265 HEVC 10bit AAC 2.0 RCVR) [UTR]"
    files = [
        (f"{root}/Season 1/Phineas and Ferb - S01E01 - Rollercoaster (1080p WEB-DL) [UTR].mkv", GB // 4),
        (f"{root}/Season 2/Phineas and Ferb - S02E13-E14 - I Was a Middle Aged Robot (1080p WEB-DL) [UTR].mkv", GB // 4),
        (f"{root}/Season 4/Phineas and Ferb - S04E37 - The Klimpaloon Ultimatum (1080p WEB-DL) [UTR].mkv", GB // 4),
        (f"{root}/Extras/Phineas and Ferb - Across the 2nd Dimension (1080p WEB-DL) [UTR].mkv", GB),
        (f"{root}/Extras/Phineas and Ferb - The O.W.C.A Files - S04 Special (1080p WEB-DL) [UTR].mkv", GB // 2),
    ]
    prep = _prep("tv", "Phineas and Ferb Seasons 1-2-3-4", files, candidates=[{"title": "Phineas and Ferb"}], suggested={"season": 1})
    entry = {"id": "q", "media_title": "Phineas and Ferb", "requested_season": 1, "requested_episode": 0}
    body, reason = torrents._auto_move_plan(entry, prep)
    assert body is not None, reason
    assert body["title"] == "Phineas and Ferb" and body["tv_auto_split"] is True
    assert len(body["keep_files"]) == 3
    assert not any("/Extras/" in rel for rel in body["keep_files"])


def test_release_titles_with_plural_seasons_parse():
    assert torrents._guess_tv_show_season("Phineas and Ferb Seasons 1-2-3-4") == ("Phineas and Ferb", 1)
    assert torrents._guess_tv_show_season("The Office Complete Season 1-9") == ("The Office", 1)
    assert torrents._clean_title("Avatar The Last Airbender Complete Seasons 1-3 1080p") == "Avatar The Last Airbender"


def test_auto_move_records_why_it_left_an_item_for_review(monkeypatch):
    import asyncio

    entry = {"id": "q3", "title": "Mystery.Release.2024", "status": "ready", "category": "tv", "staging_dir": "/nope"}
    monkeypatch.setattr(torrents.dl_queue, "all_items", lambda state="all": [entry])
    monkeypatch.setattr(torrents.dl_queue, "get_item", lambda qid: entry if qid == "q3" else None)
    noted = []

    async def fake_prepare(qid, mark_reviewed=False):
        return _prep("tv", entry["title"], [("Mystery.Release.mkv", GB)])

    async def fake_note(qid, reason):
        noted.append((qid, reason))

    monkeypatch.setattr(torrents, "_prepare_payload", fake_prepare)
    monkeypatch.setattr(torrents.dl_queue, "note_needs_review", fake_note)
    torrents._AUTO_MOVE_SKIPPED.clear()
    assert asyncio.run(torrents.auto_move_once()) == 0
    assert noted and noted[0][0] == "q3"
    assert torrents.auto_move_review_reason("q3") == noted[0][1]
