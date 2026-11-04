from __future__ import annotations

import json
import re
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from app.config import get_settings


def _db_path() -> Path:
    root = get_settings().app_user_data_dir / "manga"
    root.mkdir(parents=True, exist_ok=True)
    return root / "manga.sqlite3"


@contextmanager
def _conn() -> Iterator[sqlite3.Connection]:
    db = _db_path()
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        _migrate(conn)
        yield conn
        conn.commit()
    finally:
        conn.close()


def _migrate(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS manga_source_settings (
            source TEXT PRIMARY KEY,
            enabled INTEGER NOT NULL DEFAULT 1,
            priority INTEGER NOT NULL DEFAULT 50,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS manga_series (
            source TEXT NOT NULL,
            source_id TEXT NOT NULL,
            title TEXT NOT NULL,
            cover_url TEXT,
            description TEXT,
            authors_json TEXT NOT NULL DEFAULT '[]',
            artists_json TEXT NOT NULL DEFAULT '[]',
            aliases_json TEXT NOT NULL DEFAULT '[]',
            tags_json TEXT NOT NULL DEFAULT '[]',
            status TEXT,
            latest_chapter TEXT,
            chapter_count INTEGER NOT NULL DEFAULT 0,
            original_language TEXT,
            content_rating TEXT,
            year INTEGER,
            url TEXT,
            raw_json TEXT NOT NULL DEFAULT '{}',
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (source, source_id)
        );

        CREATE TABLE IF NOT EXISTS manga_chapters (
            source TEXT NOT NULL,
            series_source_id TEXT NOT NULL,
            source_id TEXT NOT NULL,
            title TEXT,
            chapter TEXT,
            chapter_number REAL,
            volume TEXT,
            language TEXT,
            groups_json TEXT NOT NULL DEFAULT '[]',
            readable_at TEXT,
            external_url TEXT,
            published_at TEXT,
            pages INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (source, source_id)
        );

        CREATE INDEX IF NOT EXISTS idx_manga_chapters_series
            ON manga_chapters(source, series_source_id, chapter_number DESC, published_at DESC);

        CREATE TABLE IF NOT EXISTS manga_source_mappings (
            canonical_source TEXT NOT NULL,
            canonical_source_id TEXT NOT NULL,
            source TEXT NOT NULL,
            source_id TEXT NOT NULL,
            confidence REAL NOT NULL DEFAULT 0.5,
            title TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (canonical_source, canonical_source_id, source, source_id)
        );

        CREATE TABLE IF NOT EXISTS manga_library (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner TEXT NOT NULL,
            source TEXT NOT NULL,
            source_id TEXT NOT NULL,
            title TEXT NOT NULL,
            cover_url TEXT,
            status TEXT NOT NULL DEFAULT 'following',
            current_chapter TEXT NOT NULL DEFAULT '',
            latest_chapter TEXT NOT NULL DEFAULT '',
            latest_source TEXT NOT NULL DEFAULT '',
            latest_source_id TEXT NOT NULL DEFAULT '',
            latest_chapter_id TEXT NOT NULL DEFAULT '',
            last_checked_at INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(owner, source, source_id)
        );

        CREATE TABLE IF NOT EXISTS manga_update_checks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner TEXT NOT NULL,
            library_id INTEGER NOT NULL,
            source TEXT NOT NULL,
            source_id TEXT NOT NULL,
            ok INTEGER NOT NULL DEFAULT 0,
            latest_chapter TEXT NOT NULL DEFAULT '',
            latest_chapter_id TEXT NOT NULL DEFAULT '',
            message TEXT NOT NULL DEFAULT '',
            checked_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS manga_read_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner TEXT NOT NULL,
            source TEXT NOT NULL,
            series_source_id TEXT NOT NULL,
            chapter_source_id TEXT NOT NULL,
            series_title TEXT NOT NULL DEFAULT '',
            cover_url TEXT NOT NULL DEFAULT '',
            chapter TEXT NOT NULL DEFAULT '',
            chapter_title TEXT NOT NULL DEFAULT '',
            page_index INTEGER NOT NULL DEFAULT 0,
            read_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_manga_update_checks_library
            ON manga_update_checks(library_id, latest_chapter, checked_at);

        CREATE INDEX IF NOT EXISTS idx_manga_read_history_owner
            ON manga_read_history(owner, read_at DESC);

        CREATE INDEX IF NOT EXISTS idx_manga_read_history_series
            ON manga_read_history(owner, source, series_source_id, read_at DESC);

        CREATE TABLE IF NOT EXISTS manga_reader_reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT '',
            series_source_id TEXT NOT NULL DEFAULT '',
            chapter_source_id TEXT NOT NULL DEFAULT '',
            series_title TEXT NOT NULL DEFAULT '',
            chapter TEXT NOT NULL DEFAULT '',
            page_index INTEGER NOT NULL DEFAULT 0,
            issue_type TEXT NOT NULL DEFAULT 'other',
            detail TEXT NOT NULL DEFAULT '',
            diagnostics_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'open',
            created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_manga_reader_reports_owner
            ON manga_reader_reports(owner, status, created_at DESC);
        """
    )
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(manga_library)").fetchall()}
    if "latest_source_id" not in columns:
        conn.execute("ALTER TABLE manga_library ADD COLUMN latest_source_id TEXT NOT NULL DEFAULT ''")
    now = int(time.time())
    conn.execute(
        "INSERT OR IGNORE INTO manga_source_settings(source, enabled, priority, updated_at) VALUES('mgeko', 1, 5, ?)",
        (now,),
    )
    conn.execute(
        "INSERT OR IGNORE INTO manga_source_settings(source, enabled, priority, updated_at) VALUES('mangakatana', 1, 10, ?)",
        (now,),
    )
    conn.execute(
        "INSERT OR IGNORE INTO manga_source_settings(source, enabled, priority, updated_at) VALUES('comick', 1, 20, ?)",
        (now,),
    )
    conn.execute(
        "INSERT OR IGNORE INTO manga_source_settings(source, enabled, priority, updated_at) VALUES('hivetoons', 1, 30, ?)",
        (now,),
    )


def _json(value: Any) -> str:
    return json.dumps(value if value is not None else [], ensure_ascii=False, sort_keys=True)


def _loads(value: Any, fallback: Any) -> Any:
    try:
        return json.loads(value or "")
    except Exception:
        return fallback


def _title_key(value: str) -> str:
    text = re.sub(r"[^a-z0-9]+", " ", str(value or "").lower())
    return " ".join(part for part in text.split() if part not in {"the", "a", "an"})


def _row_series(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "source": row["source"],
        "source_id": row["source_id"],
        "id": f"{row['source']}:{row['source_id']}",
        "title": row["title"],
        "cover_url": row["cover_url"] or "",
        "coverUrl": row["cover_url"] or "",
        "description": row["description"] or "",
        "authors": _loads(row["authors_json"], []),
        "artists": _loads(row["artists_json"], []),
        "aliases": _loads(row["aliases_json"], []),
        "tags": _loads(row["tags_json"], []),
        "status": row["status"] or "",
        "latest_chapter": row["latest_chapter"] or "",
        "chapter_count": row["chapter_count"] or 0,
        "original_language": row["original_language"] or "",
        "content_rating": row["content_rating"] or "",
        "year": row["year"],
        "url": row["url"] or "",
        "updated_at": row["updated_at"],
    }


def _row_chapter(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "source": row["source"],
        "source_id": row["source_id"],
        "id": f"{row['source']}:{row['source_id']}",
        "series_source_id": row["series_source_id"],
        "title": row["title"] or "",
        "chapter": row["chapter"] or "",
        "chapter_number": row["chapter_number"],
        "volume": row["volume"] or "",
        "language": row["language"] or "",
        "groups": _loads(row["groups_json"], []),
        "readable_at": row["readable_at"] or "",
        "external_url": row["external_url"] or "",
        "published_at": row["published_at"] or "",
        "pages": row["pages"] or 0,
    }


def get_source_settings() -> dict[str, dict[str, Any]]:
    with _conn() as conn:
        rows = conn.execute("SELECT source, enabled, priority FROM manga_source_settings").fetchall()
    return {row["source"]: {"enabled": bool(row["enabled"]), "priority": row["priority"]} for row in rows}


def set_source_settings(settings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    now = int(time.time())
    with _conn() as conn:
        for row in settings:
            source = str(row.get("source") or row.get("key") or "").strip().lower()
            if not source:
                continue
            conn.execute(
                """
                INSERT INTO manga_source_settings(source, enabled, priority, updated_at)
                VALUES(?, ?, ?, ?)
                ON CONFLICT(source) DO UPDATE SET enabled=excluded.enabled, priority=excluded.priority, updated_at=excluded.updated_at
                """,
                (source, 1 if row.get("enabled", True) else 0, int(row.get("priority") or 50), now),
            )
    return [{"source": k, **v} for k, v in get_source_settings().items()]


def upsert_series(series: dict[str, Any]) -> None:
    now = int(time.time())
    with _conn() as conn:
        conn.execute(
            """
            INSERT INTO manga_series(
                source, source_id, title, cover_url, description, authors_json, artists_json,
                aliases_json, tags_json, status, latest_chapter, chapter_count,
                original_language, content_rating, year, url, raw_json, updated_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(source, source_id) DO UPDATE SET
                title=excluded.title, cover_url=excluded.cover_url, description=excluded.description,
                authors_json=excluded.authors_json, artists_json=excluded.artists_json,
                aliases_json=excluded.aliases_json, tags_json=excluded.tags_json, status=excluded.status,
                latest_chapter=excluded.latest_chapter, chapter_count=excluded.chapter_count,
                original_language=excluded.original_language, content_rating=excluded.content_rating,
                year=excluded.year, url=excluded.url, raw_json=excluded.raw_json, updated_at=excluded.updated_at
            """,
            (
                series.get("source"),
                series.get("source_id"),
                series.get("title") or "Untitled",
                series.get("cover_url") or series.get("coverUrl") or "",
                series.get("description") or "",
                _json(series.get("authors") or []),
                _json(series.get("artists") or []),
                _json(series.get("aliases") or []),
                _json(series.get("tags") or []),
                series.get("status") or "",
                series.get("latest_chapter") or "",
                int(series.get("chapter_count") or 0),
                series.get("original_language") or "",
                series.get("content_rating") or "",
                series.get("year"),
                series.get("url") or "",
                _json(series.get("raw") or {}),
                now,
            ),
        )


def get_series(source: str, source_id: str) -> dict[str, Any] | None:
    with _conn() as conn:
        row = conn.execute(
            "SELECT * FROM manga_series WHERE source=? AND source_id=?",
            (source, source_id),
        ).fetchone()
    return _row_series(row) if row else None


def replace_chapters(source: str, source_id: str, chapters: list[dict[str, Any]]) -> None:
    now = int(time.time())
    with _conn() as conn:
        conn.execute("DELETE FROM manga_chapters WHERE source=? AND series_source_id=?", (source, source_id))
        for chapter in chapters:
            conn.execute(
                """
                INSERT OR REPLACE INTO manga_chapters(
                    source, series_source_id, source_id, title, chapter, chapter_number,
                    volume, language, groups_json, readable_at, external_url, published_at, pages, updated_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    source,
                    source_id,
                    chapter.get("source_id"),
                    chapter.get("title") or "",
                    chapter.get("chapter") or "",
                    chapter.get("chapter_number"),
                    chapter.get("volume") or "",
                    chapter.get("language") or "",
                    _json(chapter.get("groups") or []),
                    chapter.get("readable_at") or "",
                    chapter.get("external_url") or "",
                    chapter.get("published_at") or "",
                    int(chapter.get("pages") or 0),
                    now,
                ),
            )


def get_chapters(source: str, source_id: str) -> list[dict[str, Any]]:
    with _conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM manga_chapters
            WHERE source=? AND series_source_id=?
            ORDER BY chapter_number DESC, published_at DESC
            LIMIT 2000
            """,
            (source, source_id),
        ).fetchall()
    return [_row_chapter(row) for row in rows]


def get_chapter(source: str, chapter_id: str) -> dict[str, Any] | None:
    with _conn() as conn:
        row = conn.execute(
            "SELECT * FROM manga_chapters WHERE source=? AND source_id=?",
            (source, chapter_id),
        ).fetchone()
    return _row_chapter(row) if row else None


def get_source_mappings(canonical_source: str, canonical_source_id: str) -> list[dict[str, Any]]:
    with _conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM manga_source_mappings
            WHERE canonical_source=? AND canonical_source_id=?
            ORDER BY confidence DESC, updated_at DESC
            """,
            (canonical_source, canonical_source_id),
        ).fetchall()
    return [dict(row) for row in rows]


def get_related_source_mappings(source: str, source_id: str) -> list[dict[str, Any]]:
    """Return cached sibling series whether this series is canonical or mapped."""
    with _conn() as conn:
        direct = conn.execute(
            """
            SELECT source, source_id, title, confidence, updated_at
            FROM manga_source_mappings
            WHERE canonical_source=? AND canonical_source_id=?
            ORDER BY confidence DESC, updated_at DESC
            """,
            (source, source_id),
        ).fetchall()
        roots = conn.execute(
            """
            SELECT canonical_source, canonical_source_id, title, confidence, updated_at
            FROM manga_source_mappings
            WHERE source=? AND source_id=?
            ORDER BY confidence DESC, updated_at DESC
            """,
            (source, source_id),
        ).fetchall()
        siblings: list[sqlite3.Row] = []
        for root in roots:
            siblings.extend(conn.execute(
                """
                SELECT source, source_id, title, confidence, updated_at
                FROM manga_source_mappings
                WHERE canonical_source=? AND canonical_source_id=?
                ORDER BY confidence DESC, updated_at DESC
                """,
                (root["canonical_source"], root["canonical_source_id"]),
            ).fetchall())

    rows: list[dict[str, Any]] = [dict(row) for row in direct]
    rows.extend({
        "source": row["canonical_source"],
        "source_id": row["canonical_source_id"],
        "title": row["title"],
        "confidence": row["confidence"],
        "updated_at": row["updated_at"],
    } for row in roots)
    rows.extend(dict(row) for row in siblings)
    unique: list[dict[str, Any]] = []
    seen = {(source, source_id)}
    for row in rows:
        key = (str(row.get("source") or ""), str(row.get("source_id") or ""))
        if not all(key) or key in seen:
            continue
        seen.add(key)
        unique.append(row)
    return unique


def upsert_source_mapping(
    canonical_source: str,
    canonical_source_id: str,
    source: str,
    source_id: str,
    title: str = "",
    confidence: float = 0.5,
) -> None:
    now = int(time.time())
    with _conn() as conn:
        conn.execute(
            """
            INSERT INTO manga_source_mappings(canonical_source, canonical_source_id, source, source_id, confidence, title, updated_at)
            VALUES(?,?,?,?,?,?,?)
            ON CONFLICT(canonical_source, canonical_source_id, source, source_id) DO UPDATE SET
                confidence=excluded.confidence, title=excluded.title, updated_at=excluded.updated_at
            """,
            (canonical_source, canonical_source_id, source, source_id, float(confidence), title[:300], now),
        )


def add_library_item(owner: str, series: dict[str, Any]) -> dict[str, Any]:
    now = int(time.time())
    upsert_series(series)
    with _conn() as conn:
        conn.execute(
            """
            INSERT INTO manga_library(owner, source, source_id, title, cover_url, status, latest_chapter, latest_source, latest_source_id, created_at, updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(owner, source, source_id) DO UPDATE SET
                title=excluded.title, cover_url=excluded.cover_url, updated_at=excluded.updated_at
            """,
            (
                owner,
                series.get("source"),
                series.get("source_id"),
                series.get("title") or "Untitled",
                series.get("cover_url") or series.get("coverUrl") or "",
                "following",
                series.get("latest_chapter") or "",
                series.get("source") or "",
                series.get("source_id") or "",
                now,
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM manga_library WHERE owner=? AND source=? AND source_id=?",
            (owner, series.get("source"), series.get("source_id")),
        ).fetchone()
    return dict(row) if row else {}


def list_library(owner: str) -> list[dict[str, Any]]:
    with _conn() as conn:
        rows = conn.execute(
            """
            SELECT lib.*,
                   series.cover_url AS series_cover_url,
                   (
                       SELECT mapped_series.cover_url
                       FROM manga_source_mappings map
                       INNER JOIN manga_series mapped_series
                         ON mapped_series.source=map.source
                        AND mapped_series.source_id=map.source_id
                       WHERE map.canonical_source=lib.source
                         AND map.canonical_source_id=lib.source_id
                         AND LOWER(map.title) NOT IN ('[cover]', 'cover', 'first chapter', 'last chapter')
                         AND mapped_series.cover_url IS NOT NULL
                         AND mapped_series.cover_url != ''
                       ORDER BY map.confidence DESC, map.updated_at DESC
                       LIMIT 1
                   ) AS mapped_cover_url,
                   (
                       -- When the current latest chapter was first seen, so
                       -- the Fresh chapters shelf can tell "today" apart from
                       -- "checked today but unchanged for weeks".
                       SELECT MIN(chk.checked_at)
                       FROM manga_update_checks chk
                       WHERE chk.library_id=lib.id
                         AND chk.ok=1
                         AND chk.latest_chapter=lib.latest_chapter
                   ) AS latest_found_at,
                   hist.chapter_source_id AS last_read_chapter_id,
                   hist.chapter AS last_read_chapter,
                   hist.chapter_title AS last_read_chapter_title,
                   hist.page_index AS last_read_page_index,
                   hist.read_at AS last_read_at
            FROM manga_library lib
            LEFT JOIN manga_series series
              ON series.source=lib.source
             AND series.source_id=lib.source_id
            LEFT JOIN manga_read_history hist ON hist.id = (
                SELECT id FROM manga_read_history
                WHERE owner=lib.owner AND source=lib.source AND series_source_id=lib.source_id
                ORDER BY read_at DESC, id DESC
                LIMIT 1
            )
            WHERE lib.owner=?
            ORDER BY COALESCE(hist.read_at, lib.updated_at) DESC, lib.created_at DESC
            """,
            (owner,),
        ).fetchall()
    items = []
    for row in rows:
        item = dict(row)
        if not item.get("cover_url"):
            item["cover_url"] = item.get("series_cover_url") or item.get("mapped_cover_url") or ""
        item.pop("series_cover_url", None)
        item.pop("mapped_cover_url", None)
        items.append(item)
    return items


def list_owners() -> list[str]:
    with _conn() as conn:
        rows = conn.execute("SELECT DISTINCT owner FROM manga_library ORDER BY owner").fetchall()
    return [str(row["owner"]) for row in rows if row["owner"]]


def get_library_item(owner: str, library_id: int) -> dict[str, Any] | None:
    with _conn() as conn:
        row = conn.execute("SELECT * FROM manga_library WHERE owner=? AND id=?", (owner, library_id)).fetchone()
    return dict(row) if row else None


def remove_library_item(owner: str, library_id: int) -> bool:
    with _conn() as conn:
        cur = conn.execute("DELETE FROM manga_library WHERE owner=? AND id=?", (owner, library_id))
    return cur.rowcount > 0


def update_progress(owner: str, library_id: int, current_chapter: str, status: str | None = None) -> dict[str, Any] | None:
    now = int(time.time())
    with _conn() as conn:
        if status:
            conn.execute(
                "UPDATE manga_library SET current_chapter=?, status=?, updated_at=? WHERE owner=? AND id=?",
                (current_chapter, status, now, owner, library_id),
            )
        else:
            conn.execute(
                "UPDATE manga_library SET current_chapter=?, updated_at=? WHERE owner=? AND id=?",
                (current_chapter, now, owner, library_id),
            )
        row = conn.execute("SELECT * FROM manga_library WHERE owner=? AND id=?", (owner, library_id)).fetchone()
    return dict(row) if row else None


def record_check(owner: str, library_id: int, source: str, source_id: str, result: dict[str, Any], ok: bool, message: str = "") -> None:
    now = int(time.time())
    latest = str(result.get("latest_chapter") or "")
    latest_id = str(result.get("latest_chapter_id") or "")
    with _conn() as conn:
        conn.execute(
            """
            INSERT INTO manga_update_checks(owner, library_id, source, source_id, ok, latest_chapter, latest_chapter_id, message, checked_at)
            VALUES(?,?,?,?,?,?,?,?,?)
            """,
            (owner, library_id, source, source_id, 1 if ok else 0, latest, latest_id, message[:500], now),
        )


def update_library_latest(owner: str, library_id: int, latest: dict[str, Any]) -> dict[str, Any] | None:
    now = int(time.time())
    with _conn() as conn:
        conn.execute(
            """
            UPDATE manga_library
            SET latest_chapter=?, latest_source=?, latest_source_id=?, latest_chapter_id=?, last_checked_at=?, updated_at=?
            WHERE owner=? AND id=?
            """,
            (
                latest.get("latest_chapter") or "",
                latest.get("source") or "",
                latest.get("source_id") or "",
                latest.get("latest_chapter_id") or "",
                now,
                now,
                owner,
                library_id,
            ),
        )
        row = conn.execute("SELECT * FROM manga_library WHERE owner=? AND id=?", (owner, library_id)).fetchone()
    return dict(row) if row else None


def recent_updates(owner: str, limit: int = 20) -> list[dict[str, Any]]:
    rows = [
        item for item in list_library(owner)
        if item.get("latest_chapter")
    ]
    rows.sort(key=lambda item: (int(item.get("last_checked_at") or 0), int(item.get("updated_at") or 0)), reverse=True)
    return rows[:limit]


def record_read(
    owner: str,
    series: dict[str, Any],
    chapter: dict[str, Any],
    page_index: int = 0,
) -> dict[str, Any]:
    now = int(time.time())
    source = str(series.get("source") or chapter.get("source") or "").strip().lower()
    series_source_id = str(series.get("source_id") or chapter.get("series_source_id") or "").strip()
    chapter_source_id = str(chapter.get("source_id") or "").strip()
    chapter_number = str(chapter.get("chapter") or "")
    with _conn() as conn:
        existing = conn.execute(
            """
            SELECT id FROM manga_read_history
            WHERE owner=? AND source=? AND series_source_id=? AND chapter_source_id=?
            ORDER BY read_at DESC, id DESC
            LIMIT 1
            """,
            (owner, source, series_source_id, chapter_source_id),
        ).fetchone()
        history_values = (
            str(series.get("title") or ""),
            str(series.get("cover_url") or series.get("coverUrl") or ""),
            chapter_number,
            str(chapter.get("title") or ""),
            max(0, int(page_index or 0)),
            now,
        )
        if existing:
            conn.execute(
                """
                UPDATE manga_read_history
                SET series_title=?, cover_url=?, chapter=?, chapter_title=?, page_index=?, read_at=?
                WHERE id=?
                """,
                (*history_values, int(existing["id"])),
            )
        else:
            conn.execute(
                """
                INSERT INTO manga_read_history(
                    owner, source, series_source_id, chapter_source_id, series_title,
                    cover_url, chapter, chapter_title, page_index, read_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?)
                """,
                (owner, source, series_source_id, chapter_source_id, *history_values),
            )
        conn.execute(
            """
            UPDATE manga_library
            SET current_chapter=?, status=CASE WHEN status='' THEN 'reading' ELSE status END, updated_at=?
            WHERE owner=? AND source=? AND source_id=?
            """,
            (chapter_number, now, owner, source, series_source_id),
        )
        row = conn.execute(
            """
            SELECT * FROM manga_read_history
            WHERE owner=? AND source=? AND series_source_id=? AND chapter_source_id=?
            ORDER BY read_at DESC, id DESC
            LIMIT 1
            """,
            (owner, source, series_source_id, chapter_source_id),
        ).fetchone()
    return dict(row) if row else {}


def read_history(owner: str, limit: int = 30) -> list[dict[str, Any]]:
    with _conn() as conn:
        rows = conn.execute(
            """
            SELECT h.* FROM manga_read_history h
            WHERE h.owner=?
              AND h.id=(
                  SELECT latest.id FROM manga_read_history latest
                  WHERE latest.owner=h.owner
                    AND latest.source=h.source
                    AND latest.series_source_id=h.series_source_id
                  ORDER BY latest.read_at DESC, latest.id DESC
                  LIMIT 1
              )
            ORDER BY h.read_at DESC
            LIMIT ?
            """,
            (owner, limit),
        ).fetchall()
    library = list_library(owner)
    by_exact = {(item.get("source"), item.get("source_id")): item for item in library}
    by_title = {_title_key(item.get("title") or ""): item for item in library if _title_key(item.get("title") or "")}
    seen_titles: set[str] = set()
    out: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        title_key = _title_key(item.get("series_title") or "")
        if title_key and title_key in seen_titles:
            continue
        library_item = by_exact.get((item.get("source"), item.get("series_source_id"))) or by_title.get(title_key)
        if library_item:
            item["cover_url"] = library_item.get("cover_url") or item.get("cover_url") or ""
            item["series_title"] = library_item.get("title") or item.get("series_title") or ""
        if title_key:
            seen_titles.add(title_key)
        out.append(item)
        if len(out) >= limit:
            break
    return out


def create_reader_report(owner: str, payload: dict[str, Any]) -> dict[str, Any]:
    now = int(time.time())
    diagnostics = payload.get("diagnostics") if isinstance(payload.get("diagnostics"), dict) else {}
    values = (
        owner,
        str(payload.get("source") or "").strip().lower(),
        str(payload.get("series_source_id") or "").strip(),
        str(payload.get("chapter_source_id") or "").strip(),
        str(payload.get("series_title") or "").strip()[:300],
        str(payload.get("chapter") or "").strip()[:80],
        max(0, int(payload.get("page_index") or 0)),
        str(payload.get("issue_type") or "other").strip().lower()[:40],
        str(payload.get("detail") or "").strip()[:1000],
        json.dumps(diagnostics, ensure_ascii=True, separators=(",", ":"))[:8000],
        now,
    )
    with _conn() as conn:
        cursor = conn.execute(
            """
            INSERT INTO manga_reader_reports(
                owner, source, series_source_id, chapter_source_id, series_title,
                chapter, page_index, issue_type, detail, diagnostics_json, created_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
            """,
            values,
        )
        row = conn.execute("SELECT * FROM manga_reader_reports WHERE id=?", (int(cursor.lastrowid),)).fetchone()
    return dict(row) if row else {}


def list_reader_reports(owner: str, limit: int = 50) -> list[dict[str, Any]]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT * FROM manga_reader_reports WHERE owner=? ORDER BY created_at DESC, id DESC LIMIT ?",
            (owner, max(1, min(200, int(limit)))),
        ).fetchall()
    return [dict(row) for row in rows]


def read_history_duplicate_groups(owner: str, limit: int = 20) -> list[dict[str, Any]]:
    with _conn() as conn:
        rows = conn.execute(
            """
            SELECT *
            FROM manga_read_history
            WHERE owner=?
            ORDER BY read_at DESC
            """,
            (owner,),
        ).fetchall()
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        item = dict(row)
        key = _title_key(item.get("series_title") or "")
        if not key:
            key = f"{item.get('source')}:{item.get('series_source_id')}"
        groups.setdefault(key, []).append(item)
    out: list[dict[str, Any]] = []
    for key, items in groups.items():
        if len(items) < 2:
            continue
        items.sort(key=lambda item: int(item.get("read_at") or 0), reverse=True)
        out.append({
            "key": key,
            "title": items[0].get("series_title") or "Untitled manga",
            "count": len(items),
            "keep": items[0],
            "duplicates": items[1:],
        })
    out.sort(key=lambda group: int((group.get("keep") or {}).get("read_at") or 0), reverse=True)
    return out[:limit]


def compact_read_history_duplicates(owner: str) -> dict[str, Any]:
    groups = read_history_duplicate_groups(owner, limit=500)
    delete_ids: list[int] = []
    for group in groups:
        delete_ids.extend(int(item["id"]) for item in group.get("duplicates") or [] if item.get("id"))
    if delete_ids:
        placeholders = ",".join("?" for _ in delete_ids)
        with _conn() as conn:
            conn.execute(
                f"DELETE FROM manga_read_history WHERE owner=? AND id IN ({placeholders})",
                (owner, *delete_ids),
            )
    return {
        "success": True,
        "groups": len(groups),
        "removed": len(delete_ids),
    }
