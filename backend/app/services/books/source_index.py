"""Shared, durable public book metadata; never store users or signed CDN URLs."""
import json
import logging
import re
import sqlite3
import unicodedata
from contextlib import closing
from pathlib import Path
from time import time
from urllib.parse import urljoin, urlparse, urlunparse

from app.config import get_settings

logger = logging.getLogger(__name__)
_FIELDS = ('id', 'title', 'author', 'year', 'language', 'extension', 'pages', 'publisher', 'series')


def _path() -> Path:
    return Path(get_settings().app_user_data_dir) / '_system' / 'book-source-index.sqlite3'


def _words(value: str) -> list[str]:
    text = unicodedata.normalize('NFKD', str(value)).casefold()
    text = ''.join(char for char in text if not unicodedata.combining(char))
    return list(dict.fromkeys(word for word in re.findall(r'[^\W_]+', text) if word != 'by'))


def public_cover_url(value: str) -> str:
    try:
        url = urlparse(urljoin("https://oceanofpdf.com/", str(value or "").strip()))
    except ValueError:
        return ""
    if url.scheme != "https":
        return ""
    path = url.path
    if url.netloc in {"i0.wp.com", "i1.wp.com", "i2.wp.com"}:
        path = path.removeprefix("/oceanofpdf.com")
        if path == url.path:
            return ""
    elif url.netloc != "oceanofpdf.com":
        return ""
    if not path.startswith("/wp-content/uploads/") or not re.search(r"\.(?:jpe?g|png|webp)$", path, re.I):
        return ""
    return url._replace(query="", fragment="").geturl()


def _edition(row: dict) -> dict | None:
    url = urlparse(str(row.get('download_url') or ''))
    if (row.get('source') != 'oceanofpdf' or row.get('direct_download') is not True
            or url.scheme != 'https' or url.netloc != 'oceanofpdf.com'
            or not url.path.startswith('/authors/') or url.query or url.fragment):
        return None
    clean = {key: str(row.get(key) or '')[:4000] for key in _FIELDS}
    if not clean['title'] or clean['extension'] not in {'epub', 'pdf', 'mobi', 'azw', 'azw3'}:
        return None
    stable_url = urlunparse(url)
    clean.update(download_url=stable_url, source_url=stable_url,
                 size_bytes=0, source='oceanofpdf', direct_download=True,
                 cover_url=public_cover_url(row.get('cover_url') or ''))
    return clean


def remember(rows: list[dict]) -> None:
    editions = [edition for row in rows if (edition := _edition(row))]
    if not editions:
        return
    try:
        path = _path()
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path, timeout=3)) as db, db:
            db.execute('''CREATE TABLE IF NOT EXISTS editions (
                url TEXT NOT NULL, extension TEXT NOT NULL, metadata TEXT NOT NULL,
                terms TEXT NOT NULL, updated_at REAL NOT NULL,
                PRIMARY KEY (url, extension))''')
            db.executemany('''INSERT INTO editions VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(url, extension) DO UPDATE SET
                metadata=excluded.metadata, terms=excluded.terms, updated_at=excluded.updated_at''',
                [(row['download_url'], row['extension'], json.dumps(row, ensure_ascii=False),
                  ' ' + ' '.join(_words(row['title'] + ' ' + row['author'])) + ' ', time())
                 for row in editions])
    except (OSError, sqlite3.Error):
        logger.warning('Could not save public book source metadata')


def lookup(query: str, limit: int = 25) -> list[dict]:
    words = _words(query)
    if not words or len(query.strip()) < 2:
        return []
    try:
        path = _path()
        if not path.exists():
            return []
        # Bind every term; punctuation/SQL wildcard characters are removed by _words.
        where = ' AND '.join('terms LIKE ?' for _ in words[:40])
        with closing(sqlite3.connect(path, timeout=3)) as db:
            saved = db.execute(f'SELECT metadata FROM editions WHERE {where} ORDER BY updated_at DESC LIMIT 500',
                               [f'% {word} %' for word in words[:40]]).fetchall()
        rows = [row for value, in saved if (row := _edition(json.loads(value)))]
        def rank(row):
            title = _words(row['title'])
            author = _words(row['author'])
            hits = sum(word in title for word in words)
            exact = bool(title) and all(word in words for word in title)
            return (exact, hits / max(1, len(title)), sum(word in author for word in words),
                    row['extension'] == 'epub')
        return sorted(rows, key=rank, reverse=True)[:max(1, min(limit, 50))]
    except (OSError, sqlite3.Error, ValueError, TypeError):
        logger.warning('Could not read public book source metadata')
        return []
