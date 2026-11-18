"""SQLite duplicate detection and master index management for music requests."""
import re
import sqlite3
import time
from pathlib import Path

from app.config import get_settings
from app.services.music.track_identity import canonicalize, clean_youtube_title

_AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".aiff"}


def _ensure_schema(db_path: Path) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=30)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS tracks (
                canonical_track_key TEXT PRIMARY KEY,
                canonical_artist TEXT,
                canonical_title TEXT,
                canonical_version TEXT,
                path TEXT NOT NULL,
                source TEXT,
                added_at REAL
            )
        """)
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_tracks_artist_title "
            "ON tracks(canonical_artist, canonical_title)"
        )
        conn.execute("CREATE TABLE IF NOT EXISTS recording_assets (identity TEXT PRIMARY KEY, path TEXT NOT NULL)")
        conn.execute("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)")
        conn.commit()
    finally:
        conn.close()


def duplicate_lookup(artist: str = '', title: str = '', raw: str = '') -> dict:
    """
    Returns dict with 'status' key:
      'exact_duplicate' — same canonical artist/title/version
      'possible_duplicate' — same base song, different version or title-only match
      'no_match'
    """
    settings = get_settings()
    db_path = settings.musicreq_base_dir / "master_index.sqlite"
    ident = canonicalize(artist=artist, title=title, raw=raw)

    if not db_path.exists():
        return {"status": "no_match", "identity": ident}

    try:
        conn = sqlite3.connect(str(db_path), timeout=5)
        try:
            row = conn.execute(
                "SELECT path, canonical_artist, canonical_title, canonical_version "
                "FROM tracks WHERE canonical_track_key=?",
                (ident["canonical_track_key"],)
            ).fetchone()
            if row:
                return {
                    "status": "exact_duplicate", "identity": ident,
                    "matched_path": row[0], "matched_artist": row[1],
                    "matched_title": row[2], "matched_version": row[3],
                    "reason": "Same canonical artist/title/version",
                }

            row = conn.execute(
                "SELECT path, canonical_artist, canonical_title, canonical_version "
                "FROM tracks WHERE canonical_artist=? AND canonical_title=? LIMIT 1",
                (ident["canonical_artist"], ident["canonical_title"])
            ).fetchone()
            if row:
                return {
                    "status": "possible_duplicate", "identity": ident,
                    "matched_path": row[0], "matched_artist": row[1],
                    "matched_title": row[2], "matched_version": row[3],
                    "reason": "Same base song, different version",
                }

            # Fuzzy: title-only match for tracks with no stored artist (e.g. "NA - Title" files)
            if ident["canonical_title"]:
                row = conn.execute(
                    "SELECT path, canonical_artist, canonical_title, canonical_version "
                    "FROM tracks WHERE canonical_title=? LIMIT 1",
                    (ident["canonical_title"],)
                ).fetchone()
                if row and not row[1]:
                    return {
                        "status": "possible_duplicate", "identity": ident,
                        "matched_path": row[0], "matched_artist": row[1],
                        "matched_title": row[2], "matched_version": row[3],
                        "reason": "Title match (no artist data)",
                    }
        finally:
            conn.close()
    except Exception:
        pass

    return {"status": "no_match", "identity": ident}


def _status_identity(status: dict) -> dict:
    stored = status.get("requestIdentity")
    if isinstance(stored, dict) and stored.get("canonical_track_key"):
        return stored
    recommendation = status.get("recommendation")
    recommendation = recommendation if isinstance(recommendation, dict) else {}
    artist = str(recommendation.get("artist") or status.get("artist") or "").strip()
    title = str(recommendation.get("track") or status.get("requested_name") or status.get("title") or "").strip()
    return canonicalize(artist=artist, title=title, raw=title)


def pending_identities(owner: str | None = None) -> list[dict]:
    """Return canonical identities reserved by queued or processing requests."""
    from app.services.music import queue as music_queue

    dirs = music_queue._dirs()
    request_ids: set[str] = set()
    for folder_name in ("inbox", "retry"):
        folder = dirs[folder_name]
        if folder.exists():
            request_ids.update(path.stem for path in folder.glob("*.txt"))
    current = music_queue.read_current_processing()
    if current.get("request_id"):
        request_ids.add(str(current["request_id"]))

    rows: list[dict] = []
    for request_id in request_ids:
        status = music_queue.read_status(request_id) or {}
        if owner is not None and (not owner or str(status.get("nav_user") or "").casefold() != owner.casefold()):
            continue
        pending_tracks = status.get("pendingTracks")
        if isinstance(pending_tracks, list):
            for track in pending_tracks:
                if not isinstance(track, dict):
                    continue
                identity = canonicalize(
                    artist=str(track.get("artist") or ""),
                    title=str(track.get("title") or track.get("track") or ""),
                )
                if identity.get("canonical_track_key"):
                    rows.append({
                        "identity": identity,
                        "request_id": request_id,
                        "title": str(track.get("title") or track.get("track") or ""),
                        "url": "",
                    })
            continue

        identity = _status_identity(status)
        if not identity.get("canonical_track_key"):
            continue
        rows.append({
            "identity": identity,
            "request_id": request_id,
            "title": str(status.get("requested_name") or status.get("title") or identity.get("clean_title") or ""),
            "url": str(status.get("sourceUrl") or status.get("url") or "").strip(),
        })
    return rows


def pending_duplicate_lookup(
    artist: str = '',
    title: str = '',
    raw: str = '',
    url: str = '',
    pending: list[dict] | None = None,
    owner: str | None = None,
) -> dict:
    """Find the same song in the active queue before another request is created."""
    identity = canonicalize(artist=artist, title=title, raw=raw)
    source_url = str(url or "").strip()
    for row in pending if pending is not None else pending_identities(owner):
        candidate = row.get("identity") if isinstance(row, dict) else None
        if not isinstance(candidate, dict):
            continue
        same_url = bool(source_url and source_url == str(row.get("url") or "").strip())
        same_key = bool(
            identity.get("canonical_track_key")
            and identity.get("canonical_track_key") == candidate.get("canonical_track_key")
        )
        same_song = bool(
            identity.get("canonical_title")
            and identity.get("canonical_title") == candidate.get("canonical_title")
            and identity.get("canonical_version") == candidate.get("canonical_version")
            and (
                identity.get("canonical_artist") == candidate.get("canonical_artist")
                or not identity.get("canonical_artist")
                or not candidate.get("canonical_artist")
            )
        )
        if not (same_url or same_key or same_song):
            continue
        return {
            "status": "exact_duplicate" if same_url or same_key else "possible_duplicate",
            "identity": identity,
            "matched_request_id": str(row.get("request_id") or ""),
            "matched_title": str(row.get("title") or candidate.get("clean_title") or ""),
            "reason": "This song is already queued or downloading",
        }
    return {"status": "no_match", "identity": identity}


def in_viewer_library(identity: dict, songs: list[dict]) -> bool:
    """Exact recording comparison using only this viewer's playable rows."""
    if not identity.get("canonical_artist") or not identity.get("canonical_title"):
        return False
    artist = identity["canonical_artist"]
    title = identity["canonical_title"]
    version = identity["canonical_version"]
    for song in songs:
        if not isinstance(song, dict):
            continue
        match = canonicalize(artist=song.get("artist") or "", title=song.get("title") or "")
        album_artist = canonicalize(artist=song.get("albumArtist") or "")["canonical_artist"]
        if (title, version) == (match["canonical_title"], match["canonical_version"]) and (
            artist == match["canonical_artist"] or (
                album_artist and artist == album_artist and match["canonical_artist"].startswith(artist + " ")
            )
        ):
            return True
    return False


def add_track(artist: str, title: str, path: str, source: str = "import") -> None:
    """Record a newly imported track in the master index."""
    settings = get_settings()
    db_path = settings.musicreq_base_dir / "master_index.sqlite"

    ident = canonicalize(artist=artist, title=title)

    if not ident["canonical_track_key"] or not path:
        return

    _ensure_schema(db_path)
    try:
        conn = sqlite3.connect(str(db_path), timeout=30)
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute(
                "INSERT OR REPLACE INTO tracks("
                "canonical_track_key, canonical_artist, canonical_title, "
                "canonical_version, path, source, added_at"
                ") VALUES (?,?,?,?,?,?,?)",
                (
                    ident["canonical_track_key"], ident["canonical_artist"],
                    ident["canonical_title"], ident["canonical_version"],
                    path, source, time.time()
                )
            )
            conn.commit()
        finally:
            conn.close()
    except Exception:
        pass


def recording_path(*identities: str) -> Path | None:
    db_path = get_settings().musicreq_base_dir / "master_index.sqlite"
    _ensure_schema(db_path)
    with sqlite3.connect(db_path, timeout=5) as conn:
        for identity in filter(None, identities):
            row = conn.execute("SELECT path FROM recording_assets WHERE identity=?", (identity,)).fetchone()
            if row and Path(row[0]).is_file():
                return Path(row[0])
    return None


def remember_recording(path: Path, *identities: str) -> None:
    db_path = get_settings().musicreq_base_dir / "master_index.sqlite"
    _ensure_schema(db_path)
    with sqlite3.connect(db_path, timeout=5) as conn:
        conn.executemany("INSERT OR REPLACE INTO recording_assets(identity, path) VALUES (?,?)",
                         [(identity, str(path)) for identity in identities if identity])


def _parse_from_filename(p: Path) -> tuple[str, str]:
    """Extract (artist, title) from file path using name then folder hierarchy."""
    name = p.stem
    name = re.sub(r"^\d+\s+", "", name).strip()
    name_clean = re.sub(r"^(?:NA|N/A|Unknown)\s*-\s*", "", name, flags=re.IGNORECASE).strip()

    parts_split = re.split(r"\s+-\s+", name, maxsplit=1)
    if len(parts_split) == 2:
        a, t = parts_split[0].strip(), parts_split[1].strip()
        if a.lower() not in ("na", "n/a", "unknown", ""):
            return a, t

    skip = {
        "liked songs", "library", "jimd", "users", "music", "playlists",
        "mnt", "media", "disc 1", "disc 2", "cd1", "cd2", "",
    }
    ancestors = list(reversed(list(p.parts[:-1])))
    artist = ""
    for i, folder in enumerate(ancestors):
        if folder.lower() in skip:
            continue
        if i + 1 < len(ancestors) and ancestors[i + 1].lower() not in skip:
            artist = ancestors[i + 1]
        else:
            artist = folder
        break

    return artist, name_clean


def _scan_root(conn, root: Path, source: str) -> None:
    if not root.exists():
        return
    for p in root.rglob("*"):
        try:
            if not p.is_file() or p.suffix.lower() not in _AUDIO_EXTS:
                continue
            artist, title = _parse_from_filename(p)
            # Migrated files often have only the title in their filename.
            # Embedded tags preserve artist and version identity across users.
            from app.services.music.tagger import _read_audio_metadata
            metadata = _read_audio_metadata(p)
            artist = metadata.get("artist") or artist
            title = metadata.get("title") or title
            ident = canonicalize(artist=artist, title=title)
            if not ident["canonical_track_key"]:
                continue
            conn.execute(
                "INSERT OR REPLACE INTO tracks("
                "canonical_track_key, canonical_artist, canonical_title, "
                "canonical_version, path, source, added_at"
                ") VALUES (?,?,?,?,?,?,?)",
                (
                    ident["canonical_track_key"], ident["canonical_artist"],
                    ident["canonical_title"], ident["canonical_version"],
                    str(p), source, time.time()
                )
            )
        except Exception:
            continue


def rebuild_index_if_needed(ttl_hours: float = 6.0) -> None:
    """Rescan music library directories into SQLite if TTL has expired."""
    settings = get_settings()
    db_path = settings.musicreq_base_dir / "master_index.sqlite"
    _ensure_schema(db_path)

    conn = sqlite3.connect(str(db_path), timeout=30)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        row = conn.execute("SELECT v FROM meta WHERE k='last_scan'").fetchone()
        if row:
            try:
                if (time.time() - float(row[0])) <= ttl_hours * 3600:
                    return
            except Exception:
                pass

        conn.execute("DELETE FROM tracks")
        conn.commit()

        _scan_root(conn, settings.final_music_dir, "library")
        if settings.user_media_root.exists():
            for user_dir in settings.user_media_root.iterdir():
                if user_dir.is_dir():
                    _scan_root(conn, user_dir, f"user:{user_dir.name}")
        private_root = getattr(settings, "music_private_root", None)
        if private_root and private_root.exists():
            for folder in private_root.iterdir():
                if folder.is_dir() and folder.name != "_recordings":
                    _scan_root(conn, folder, "personal")

        conn.execute(
            "INSERT OR REPLACE INTO meta(k,v) VALUES('last_scan',?)",
            (str(time.time()),)
        )
        conn.commit()
    except Exception:
        pass
    finally:
        conn.close()
