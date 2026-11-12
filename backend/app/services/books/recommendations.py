from __future__ import annotations

import hashlib
import asyncio
import json
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus

import re

import httpx

from app.config import get_settings
from app.services import activity as activity_service
from app.services import user_lists


OPEN_LIBRARY = "https://openlibrary.org"
GOOGLE_BOOKS = "https://www.googleapis.com/books/v1/volumes"
COVER_BASE = "https://covers.openlibrary.org/b/id"
CACHE_TTL_SECONDS = 30 * 60
COVER_ENRICH_LIMIT = 4

DEFAULT_SUBJECTS = {
    "books": [
        ("fiction", "Popular Fiction", "Popular with readers"),
        ("fantasy", "Fantasy", "Reader favourites in fantasy"),
        ("science_fiction", "Science Fiction", "Reader favourites in science fiction"),
        ("mystery", "Mystery", "Reader favourites in mystery"),
    ],
    "audiobooks": [
        ("fantasy", "Fantasy Audiobooks", "Good candidates for audiobook listening"),
        ("science_fiction", "Sci-Fi Audiobooks", "Good candidates for audiobook listening"),
        ("mystery", "Mystery Audiobooks", "Good candidates for audiobook listening"),
        ("biography", "Biography Audiobooks", "Good candidates for audiobook listening"),
    ],
}

_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_SIGNAL_LOCK = threading.RLock()
_SIGNAL_ACTION_WEIGHTS = {
    "search": 1,
    "listen": 5,
    "read": 8,
    "download": 5,
    "device_download": 6,
    "kindle": 7,
    "kobo": 7,
}


@dataclass
class RecommendationSeed:
    id: str
    title: str
    label: str
    author: str = ""
    year: int | None = None
    isbn: str = ""
    coverUrl: str = ""
    overview: str = ""
    subjects: list[str] | None = None
    searchQuery: str = ""


def _kind(value: str) -> str:
    return "audiobooks" if (value or "").lower() == "audiobooks" else "books"


def _cache_get(key: str) -> dict[str, Any] | None:
    hit = _CACHE.get(key)
    if not hit:
        try:
            path = _persistent_cache_path(key)
            row = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
            if isinstance(row.get("value"), dict) and time.time() - float(row.get("ts") or 0) <= CACHE_TTL_SECONDS:
                hit = (float(row["ts"]), row["value"])
                _CACHE[key] = hit
        except Exception:
            hit = None
    if not hit:
        return None
    ts, payload = hit
    if time.time() - ts > CACHE_TTL_SECONDS:
        _CACHE.pop(key, None)
        return None
    return payload


def _cache_set(key: str, payload: dict[str, Any]) -> dict[str, Any]:
    saved_at = time.time()
    _CACHE[key] = (saved_at, payload)
    try:
        path = _persistent_cache_path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"ts": saved_at, "value": payload}, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass
    return payload


def _persistent_cache_path(key: str) -> Path:
    digest = hashlib.sha256(key.encode("utf-8", errors="ignore")).hexdigest()
    return get_settings().app_user_data_dir / "cache" / "book-catalog-v1" / f"{digest}.json"


def _cache_delete(key: str) -> None:
    _CACHE.pop(key, None)
    try:
        _persistent_cache_path(key).unlink(missing_ok=True)
    except Exception:
        pass


def _stable_id(*parts: Any) -> str:
    raw = "|".join(str(p or "") for p in parts)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:18]


def _signal_path(owner: str):
    safe = hashlib.sha256(str(owner or "anonymous").encode("utf-8")).hexdigest()[:24]
    return get_settings().app_user_data_dir / "books" / "recommendation-signals" / f"{safe}.json"


def record_signal(
    owner: str,
    action: str,
    *,
    title: str = "",
    author: str = "",
    query: str = "",
    kind: str = "books",
) -> bool:
    """Record a private, per-user recommendation signal without storing account secrets."""
    kind = _kind(kind)
    owner = str(owner or "").strip()
    action = str(action or "").strip().lower()
    title = " ".join(str(title or "").split())[:240]
    author = " ".join(str(author or "").split())[:180]
    query = " ".join(str(query or "").split())[:240]
    if not owner or action not in _SIGNAL_ACTION_WEIGHTS or not (title or author or query):
        return False
    now = time.time()
    fp = _signal_path(owner)
    with _SIGNAL_LOCK:
        try:
            data = json.loads(fp.read_text(encoding="utf-8")) if fp.exists() else {}
        except Exception:
            data = {}
        rows = data.get("signals") if isinstance(data, dict) else []
        rows = [row for row in (rows or []) if isinstance(row, dict)]
        identity = f"{action}|{title.casefold()}|{author.casefold()}|{query.casefold()}"
        recent = rows[-1] if rows else {}
        recent_identity = f"{recent.get('action')}|{str(recent.get('title') or '').casefold()}|{str(recent.get('author') or '').casefold()}|{str(recent.get('query') or '').casefold()}"
        # Search UIs can submit twice (keyboard + click); keep those duplicates out.
        if recent.get("kind", "books") == kind and recent_identity == identity and now - float(recent.get("at") or 0) < (300 if action == "search" else 30):
            return False
        rows = rows[-239:] + [{"kind": kind, "action": action, "title": title, "author": author, "query": query, "at": now}]
        try:
            fp.parent.mkdir(parents=True, exist_ok=True)
            tmp = fp.with_suffix(".tmp")
            tmp.write_text(json.dumps({"signals": rows}, indent=2), encoding="utf-8")
            tmp.replace(fp)
            try:
                fp.chmod(0o600)
            except Exception:
                pass
        except Exception:
            return False
    _cache_delete(f"default:{kind}:{owner}" + (":v2" if kind == "audiobooks" else ""))
    return True


def recommendation_signals(owner: str, limit: int = 24, *, kind: str = "books") -> list[dict[str, Any]]:
    if not owner:
        return []
    with _SIGNAL_LOCK:
        try:
            data = json.loads(_signal_path(owner).read_text(encoding="utf-8"))
        except Exception:
            return []
    rows = [row for row in (data.get("signals") or []) if isinstance(row, dict)]
    cutoff = time.time() - 180 * 24 * 60 * 60
    rows = [row for row in rows if row.get("kind", "books") == kind and float(row.get("at") or 0) >= cutoff]
    rows.sort(key=lambda row: (float(row.get("at") or 0), _SIGNAL_ACTION_WEIGHTS.get(str(row.get("action")), 0)), reverse=True)
    return rows[: max(1, min(limit, 100))]


def _cover_url(doc: dict[str, Any]) -> str:
    cover = doc.get("cover_i") or doc.get("cover_id")
    if cover:
        return f"{COVER_BASE}/{cover}-M.jpg?default=false"
    olid = doc.get("cover_edition_key") or doc.get("edition_key")
    if isinstance(olid, list):
        olid = next((v for v in olid if v), "")
    if olid:
        return f"https://covers.openlibrary.org/b/olid/{quote_plus(str(olid))}-M.jpg?default=false"
    isbn = doc.get("isbn")
    if isinstance(isbn, list):
        isbn = next((v for v in isbn if v), "")
    if isbn:
        return f"https://covers.openlibrary.org/b/isbn/{quote_plus(str(isbn))}-M.jpg?default=false"
    return ""


def _authors(doc: dict[str, Any]) -> str:
    names = doc.get("author_name") or doc.get("authors") or []
    if isinstance(names, list):
        clean = []
        for value in names:
            if isinstance(value, dict):
                text = str(value.get("name") or value.get("author", {}).get("name") or "").strip()
            else:
                text = str(value or "").strip()
            if text:
                clean.append(text)
        return ", ".join(clean[:2])
    return str(names or "").strip()


def _subjects(doc: dict[str, Any]) -> list[str]:
    values = doc.get("subject") or doc.get("subjects") or []
    if not isinstance(values, list):
        return []
    out: list[str] = []
    for value in values:
        text = str(value or "").strip()
        if not text:
            continue
        low = text.lower()
        if any(skip in low for skip in ("accessible book", "protected daisy", "juvenile")):
            continue
        out.append(text)
        if len(out) >= 6:
            break
    return out


def _doc_isbn(doc: dict[str, Any]) -> str:
    isbn = doc.get("isbn")
    if isinstance(isbn, list):
        isbn = next((v for v in isbn if v), "")
    return _clean_isbn(isbn)


def _item_from_doc(doc: dict[str, Any], *, kind: str, reason: str) -> dict[str, Any] | None:
    title = str(doc.get("title") or doc.get("name") or "").strip()
    if not title:
        return None
    author = _authors(doc)
    year = doc.get("first_publish_year") or doc.get("first_publish_date")
    if isinstance(year, str):
        try:
            year = int(year[:4])
        except Exception:
            year = None
    search_query = " ".join(part for part in [title, author] if part).strip() or title
    return {
        "id": _stable_id(kind, doc.get("key"), title, author, year),
        "title": title,
        "author": author,
        "year": year if isinstance(year, int) else None,
        "isbn": _doc_isbn(doc),
        "posterUrl": _cover_url(doc),
        "coverUrl": _cover_url(doc),
        "overview": doc.get("first_sentence") if isinstance(doc.get("first_sentence"), str) else "",
        "reason": reason,
        "type": kind[:-1] if kind.endswith("s") else kind,
        "searchQuery": search_query,
        "source": "openlibrary",
    }


def _seed_from_doc(doc: dict[str, Any]) -> RecommendationSeed | None:
    title = str(doc.get("title") or "").strip()
    if not title:
        return None
    author = _authors(doc)
    year = doc.get("first_publish_year")
    if not isinstance(year, int):
        year = None
    label = title if not author else f"{title} · {author}"
    if year:
        label = f"{label} ({year})"
    return RecommendationSeed(
        id=_stable_id("seed", doc.get("key"), title, author, year),
        title=title,
        label=label,
        author=author,
        year=year,
        isbn=_doc_isbn(doc),
        coverUrl=_cover_url(doc),
        overview=", ".join(_subjects(doc)[:2]),
        subjects=_subjects(doc),
        searchQuery=" ".join(part for part in [title, author] if part).strip() or title,
    )


def _seed_from_google_item(item: dict[str, Any]) -> RecommendationSeed | None:
    info = item.get("volumeInfo") if isinstance(item, dict) else {}
    if not isinstance(info, dict):
        return None
    title = str(info.get("title") or "").strip()
    if not title:
        return None
    authors = info.get("authors") if isinstance(info.get("authors"), list) else []
    author = ", ".join(str(value).strip() for value in authors[:2] if str(value).strip())
    published = str(info.get("publishedDate") or "")
    try:
        year = int(published[:4]) if len(published) >= 4 else None
    except Exception:
        year = None
    identifiers = info.get("industryIdentifiers") if isinstance(info.get("industryIdentifiers"), list) else []
    isbn = next((
        _clean_isbn(row.get("identifier"))
        for row in identifiers
        if isinstance(row, dict) and row.get("identifier")
    ), "")
    images = info.get("imageLinks") if isinstance(info.get("imageLinks"), dict) else {}
    cover = str(images.get("thumbnail") or images.get("smallThumbnail") or "").replace("http://", "https://")
    subjects = [str(value).strip() for value in (info.get("categories") or []) if str(value).strip()][:6]
    label = title if not author else f"{title} · {author}"
    if year:
        label = f"{label} ({year})"
    return RecommendationSeed(
        id=_stable_id("google-seed", item.get("id"), title, author, year),
        title=title,
        label=label,
        author=author,
        year=year,
        isbn=isbn,
        coverUrl=cover,
        overview=str(info.get("description") or "")[:500],
        subjects=subjects,
        searchQuery=" ".join(part for part in [title, author] if part).strip() or title,
    )


async def _google_seed_search(query: str, limit: int) -> list[dict[str, Any]]:
    params: dict[str, Any] = {
        "q": query,
        "maxResults": max(1, min(limit, 12)),
        "printType": "books",
        "projection": "lite",
    }
    key = (get_settings().google_books_api_key or "").strip()
    if key:
        params["key"] = key
    try:
        async with httpx.AsyncClient(timeout=3.2, trust_env=False) as client:
            response = await client.get(GOOGLE_BOOKS, params=params)
            response.raise_for_status()
            payload = response.json()
    except Exception:
        return []
    rows: list[dict[str, Any]] = []
    for item in payload.get("items") or [] if isinstance(payload, dict) else []:
        seed = _seed_from_google_item(item)
        if seed:
            rows.append(seed.__dict__)
    return rows


async def _get_json(path: str, params: dict[str, Any] | None = None, timeout: float = 8.0) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
        res = await client.get(f"{OPEN_LIBRARY}{path}", params=params)
        res.raise_for_status()
        data = res.json()
        return data if isinstance(data, dict) else {}


def _clean_isbn(value: Any) -> str:
    text = "".join(ch for ch in str(value or "") if ch.isdigit() or ch.upper() == "X")
    return text[:13]


async def find_cover(title: str, author: str = "", isbn: str = "") -> str:
    query = " ".join(part for part in [title, author] if part).strip()
    isbn = _clean_isbn(isbn)
    if not query and not isbn:
        return ""
    cache_key = f"cover:{isbn or query.lower()}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return str(cached.get("coverUrl") or "")
    # Google Books is preferred because OpenLibrary often returns placeholder
    # cover URLs that resolve but do not have usable art.
    cover = await _find_google_books_cover(title, author, isbn)
    if cover:
        _cache_set(cache_key, {"coverUrl": cover})
        return cover
    try:
        data = await _get_json(
            "/search.json",
            {"q": query or isbn, "limit": 3, "fields": "key,title,author_name,cover_i,cover_edition_key,isbn"},
            timeout=2.5,
        )
    except Exception:
        data = {}
    for doc in data.get("docs") or []:
        if not isinstance(doc, dict):
            continue
        cover = _cover_url(doc)
        if cover:
            _cache_set(cache_key, {"coverUrl": cover})
            return cover
    # Google Books rate-limits keyless servers (HTTP 429) and Open Library has
    # gaps for new releases. Apple Books needs no key and covers most
    # commercial ebooks, so it is the last catalogue tried.
    cover = await _find_apple_books_cover(title, author)
    if cover:
        _cache_set(cache_key, {"coverUrl": cover})
        return cover
    _cache_set(cache_key, {"coverUrl": ""})
    return ""


APPLE_BOOKS_SEARCH = "https://itunes.apple.com/search"


async def _find_apple_books_cover(title: str, author: str = "") -> str:
    title = " ".join((title or "").split())
    author = " ".join((author or "").split())
    if not title:
        return ""
    try:
        async with httpx.AsyncClient(timeout=3.0, trust_env=False) as client:
            res = await client.get(APPLE_BOOKS_SEARCH, params={
                "term": f"{title} {author}".strip(),
                "media": "ebook",
                "entity": "ebook",
                "limit": 8,
            })
            res.raise_for_status()
            data = res.json()
    except Exception:
        return ""
    want_title = re.sub(r"[^a-z0-9]+", " ", title.casefold()).strip()
    want_author = re.sub(r"[^a-z0-9]+", " ", author.casefold()).strip()
    for row in (data.get("results") or []) if isinstance(data, dict) else []:
        if not isinstance(row, dict):
            continue
        got_title = re.sub(r"[^a-z0-9]+", " ", str(row.get("trackName") or "").casefold()).strip()
        got_author = re.sub(r"[^a-z0-9]+", " ", str(row.get("artistName") or "").casefold()).strip()
        if not got_title or (want_title not in got_title and got_title not in want_title):
            continue
        if want_author and got_author and want_author not in got_author and got_author not in want_author:
            continue
        art = str(row.get("artworkUrl100") or row.get("artworkUrl60") or "")
        if art:
            return re.sub(r"/\d+x\d+bb\.", "/600x600bb.", art)
    return ""


async def _find_google_books_cover(title: str, author: str = "", isbn: str = "") -> str:
    title = " ".join((title or "").split())
    author = " ".join((author or "").split())
    isbn = _clean_isbn(isbn)
    if not title and not isbn:
        return ""
    if isbn:
        query = f"isbn:{isbn}"
    else:
        query = f'intitle:"{title}"'
        if author:
            query += f' inauthor:"{author}"'
    params: dict[str, Any] = {
        "q": query,
        "maxResults": 5,
        "printType": "books",
        "projection": "lite",
    }
    key = (get_settings().google_books_api_key or "").strip()
    if key:
        params["key"] = key
    try:
        async with httpx.AsyncClient(timeout=3.0, trust_env=False) as client:
            res = await client.get(GOOGLE_BOOKS, params=params)
            res.raise_for_status()
            data = res.json()
    except Exception:
        return ""
    items = data.get("items") if isinstance(data, dict) else []
    if not isinstance(items, list):
        return ""
    norm_title = title.casefold()
    norm_author = author.casefold()
    for item in items:
        info = item.get("volumeInfo") if isinstance(item, dict) else {}
        if not isinstance(info, dict):
            continue
        item_title = str(info.get("title") or "").casefold()
        authors = " ".join(str(a) for a in (info.get("authors") or [])).casefold()
        if not isbn and norm_title and norm_title not in item_title and item_title not in norm_title:
            continue
        if not isbn and norm_author and norm_author not in authors:
            continue
        links = info.get("imageLinks") or {}
        if not isinstance(links, dict):
            continue
        cover = links.get("thumbnail") or links.get("smallThumbnail")
        if cover:
            return str(cover).replace("http://", "https://")
    for item in items:
        info = item.get("volumeInfo") if isinstance(item, dict) else {}
        links = info.get("imageLinks") if isinstance(info, dict) else {}
        if isinstance(links, dict):
            cover = links.get("thumbnail") or links.get("smallThumbnail")
            if cover:
                return str(cover).replace("http://", "https://")
    return ""


async def book_metadata(title: str, author: str = "", isbn: str = "") -> dict[str, Any]:
    """Resolve cover and description for ebooks/audiobooks using public catalogues."""
    title = " ".join((title or "").split())[:240]
    author = " ".join((author or "").split())[:180]
    isbn = _clean_isbn(isbn)
    if not title and not isbn:
        return {}
    cache_key = f"metadata:{isbn or (title + '|' + author).casefold()}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached
    query = f"isbn:{isbn}" if isbn else f'intitle:"{title}"' + (f' inauthor:"{author}"' if author else "")
    params: dict[str, Any] = {"q": query, "maxResults": 5, "printType": "books", "projection": "full"}
    key = (get_settings().google_books_api_key or "").strip()
    if key:
        params["key"] = key
    try:
        async with httpx.AsyncClient(timeout=2.8, trust_env=False) as client:
            response = await client.get(GOOGLE_BOOKS, params=params)
            response.raise_for_status()
            data = response.json()
    except Exception:
        data = {}
    norm_title = title.casefold()
    norm_author = author.casefold()
    choices = data.get("items") if isinstance(data, dict) else []
    best: dict[str, Any] = {}
    for candidate in choices or []:
        info = candidate.get("volumeInfo") if isinstance(candidate, dict) else {}
        if not isinstance(info, dict):
            continue
        candidate_title = str(info.get("title") or "").casefold()
        candidate_authors = " ".join(str(value) for value in (info.get("authors") or [])).casefold()
        if not isbn and norm_title and norm_title not in candidate_title and candidate_title not in norm_title:
            continue
        if not isbn and norm_author and candidate_authors and norm_author not in candidate_authors:
            continue
        best = info
        break
    if not best and choices:
        first = choices[0] if isinstance(choices[0], dict) else {}
        best = first.get("volumeInfo") if isinstance(first.get("volumeInfo"), dict) else {}
    links = best.get("imageLinks") if isinstance(best.get("imageLinks"), dict) else {}
    cover = str(links.get("large") or links.get("medium") or links.get("thumbnail") or links.get("smallThumbnail") or "").replace("http://", "https://")
    payload = {
        "title": best.get("title") or title,
        "author": ", ".join(str(value) for value in (best.get("authors") or [])) or author,
        "description": str(best.get("description") or "").strip(),
        "coverUrl": cover,
        "posterUrl": cover,
        "publisher": best.get("publisher") or "",
        "publishedDate": best.get("publishedDate") or "",
        "pageCount": best.get("pageCount") or None,
        "categories": best.get("categories") or [],
        "isbn": isbn,
        "source": "google-books" if best else "",
    }
    if not payload["coverUrl"] or not payload["description"]:
        try:
            ol = await _get_json("/search.json", {"q": " ".join(filter(None, [title, author])), "limit": 3, "fields": "title,author_name,first_sentence,cover_i,cover_edition_key,isbn"}, timeout=2.0)
        except Exception:
            ol = {}
        for doc in ol.get("docs") or []:
            if not isinstance(doc, dict):
                continue
            if not payload["coverUrl"]:
                ol_cover = _cover_url(doc)
                if ol_cover:
                    payload["coverUrl"] = payload["posterUrl"] = ol_cover
            sentence = doc.get("first_sentence") if isinstance(doc, dict) else ""
            if isinstance(sentence, list):
                sentence = next((str(value) for value in sentence if value), "")
            if sentence and not payload["description"]:
                payload["description"] = str(sentence)
            if payload["coverUrl"] and payload["description"]:
                break
    return _cache_set(cache_key, payload)


async def _enrich_covers(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    # Recommendation feeds usually already contain OpenLibrary artwork. Only
    # call Google Books for genuinely missing covers; enriching every card
    # turned one feed into dozens of upstream requests.
    targets = [item for item in items if item.get("title") and not item.get("coverUrl")][:COVER_ENRICH_LIMIT]
    if not targets:
        return items

    semaphore = asyncio.Semaphore(8)

    async def enrich(item: dict[str, Any]) -> None:
        async with semaphore:
            cover = await find_cover(
                str(item.get("title") or ""),
                str(item.get("author") or ""),
                str(item.get("isbn") or ""),
            )
            if cover:
                item["coverUrl"] = cover
                item["posterUrl"] = cover

    await asyncio.gather(*(enrich(item) for item in targets), return_exceptions=True)
    return items


async def seed_search(kind: str, query: str, limit: int = 8) -> dict[str, Any]:
    kind = _kind(kind)
    query = (query or "").strip()
    if len(query) < 2:
        return {"items": []}
    cache_key = f"seed:{kind}:{query.lower()}:{limit}"
    cached = _cache_get(cache_key)
    if cached:
        return cached
    open_library, google_rows = await asyncio.gather(
        _get_json(
            "/search.json",
            {"q": query, "limit": max(1, min(limit, 12))},
            timeout=3.2,
        ),
        _google_seed_search(query, limit),
        return_exceptions=True,
    )
    data = open_library if isinstance(open_library, dict) else {}
    seen: set[str] = set()
    items: list[dict[str, Any]] = []
    for item in google_rows if isinstance(google_rows, list) else []:
        identity = f"{str(item.get('title') or '').casefold()}|{str(item.get('author') or '').casefold()}"
        if not identity.strip("|") or identity in seen:
            continue
        seen.add(identity)
        items.append(item)
        if len(items) >= limit:
            break
    for doc in data.get("docs") or []:
        if not isinstance(doc, dict):
            continue
        seed = _seed_from_doc(doc)
        identity = f"{seed.title.casefold()}|{seed.author.casefold()}" if seed else ""
        if not seed or identity in seen:
            continue
        seen.add(identity)
        items.append(seed.__dict__)
        if len(items) >= limit:
            break
    # Both providers already return usable cover URLs. Avoid serial metadata
    # enrichment here so typeahead results stay comfortably below five seconds.
    payload = {"items": items[:limit]}
    return _cache_set(cache_key, payload) if items else payload


async def _subject_items(kind: str, subject: str, title: str, reason: str, limit: int = 8) -> dict[str, Any]:
    data = await _get_json(
        f"/subjects/{quote_plus(subject)}.json",
        {"limit": max(20, limit * 5)},
        timeout=2.0,
    )
    seen: set[str] = set()
    candidates: list[dict[str, Any]] = []
    for work in data.get("works") or []:
        if not isinstance(work, dict):
            continue
        item = _item_from_doc(work, kind=kind, reason=reason)
        if not item or item["id"] in seen:
            continue
        seen.add(item["id"])
        candidates.append(item)
        if len(candidates) >= limit * 4:
            break
    candidates.sort(key=lambda item: 0 if item.get("coverUrl") else 1)
    # Subject feeds already provide cover IDs for their strongest results.
    # Do not hold the whole rail open for secondary Google Books lookups.
    items = candidates[:limit]
    return {"id": _stable_id(kind, subject), "title": title, "items": items}


async def _tailored_from_lists(kind: str, owner: str, limit: int = 8) -> dict[str, Any] | None:
    if not owner:
        return None
    try:
        seeds = user_lists.list_items(owner, kind, limit=8)
    except Exception:
        seeds = []
    if not seeds:
        return None

    saved_titles = {str(item.get("title") or "").casefold() for item in seeds if item.get("title")}
    candidates: list[dict[str, Any]] = []
    seen: set[str] = set()
    for seed in seeds[:4]:
        title = str(seed.get("title") or "").strip()
        author = str(seed.get("author") or "").strip()
        if not title and not author:
            continue
        params = {"limit": 12, "fields": "key,title,author_name,cover_i,cover_edition_key,isbn,first_publish_year,subject"}
        if author:
            params["author"] = author
        else:
            params["q"] = title
        try:
            data = await _get_json("/search.json", params, timeout=4.0)
        except Exception:
            continue
        for doc in data.get("docs") or []:
            if not isinstance(doc, dict):
                continue
            item = _item_from_doc(doc, kind=kind, reason=f"Because you saved {title or author}")
            if not item:
                continue
            item_key = f"{item.get('title', '').casefold()}|{item.get('author', '').casefold()}"
            if item_key in seen or item.get("title", "").casefold() in saved_titles:
                continue
            seen.add(item_key)
            candidates.append(item)
            if len(candidates) >= limit:
                break
        if len(candidates) >= limit:
            break

    if not candidates:
        return None
    items = await _enrich_covers(candidates[:limit])
    return {"id": _stable_id(kind, owner, "lists"), "title": "Based on Your Lists", "items": items}


async def _tailored_from_activity(kind: str, owner: str, limit: int = 10) -> dict[str, Any] | None:
    """Turn recent searches and stronger ownership/delivery events into one private rail."""
    signals = recommendation_signals(owner, 32, kind=kind)
    if not signals:
        return None
    owned_titles = {
        str(row.get("title") or "").strip().casefold()
        for row in signals
        if row.get("action") in {"read", "listen", "download", "device_download", "kindle", "kobo"} and row.get("title")
    }
    candidates: list[dict[str, Any]] = []
    seen: set[str] = set()
    # Give downloads and device sends more influence, while retaining recent searches.
    ordered = sorted(
        signals,
        key=lambda row: (_SIGNAL_ACTION_WEIGHTS.get(str(row.get("action")), 0), float(row.get("at") or 0)),
        reverse=True,
    )
    used: list[dict[str, Any]] = []
    for signal in ordered[:8]:
        title = str(signal.get("title") or "").strip()
        author = str(signal.get("author") or "").strip()
        query = str(signal.get("query") or "").strip()
        action = str(signal.get("action") or "search")
        lookup = " ".join(part for part in [title or query, author] if part).strip()
        if len(lookup) < 2:
            continue
        label = title or query
        verb = {
            "search": "you searched for",
            "read": "you read",
            "listen": "you listened to",
            "download": "you downloaded",
            "device_download": "you saved to a device",
            "kindle": "you sent to Kindle",
            "kobo": "you sent to Kobo",
        }.get(action, "you viewed")
        params = {
            "q": lookup,
            "limit": 18,
            "fields": "key,title,author_name,cover_i,cover_edition_key,isbn,first_publish_year,subject",
        }
        try:
            data = await _get_json("/search.json", params, timeout=3.5)
        except Exception:
            continue
        seed_subjects: list[str] = []
        for doc in data.get("docs") or []:
            if not isinstance(doc, dict):
                continue
            seed_subjects.extend(_subjects(doc)[:2])
            doc_author = _authors(doc)
            if author and doc_author and author.casefold() not in doc_author.casefold():
                continue
            item = _item_from_doc(doc, kind=kind, reason=f"Because {verb} {label}")
            if not item:
                continue
            item_title = str(item.get("title") or "").casefold()
            key = f"{item_title}|{str(item.get('author') or '').casefold()}"
            if item_title in owned_titles or item_title == title.casefold() or key in seen:
                continue
            seen.add(key)
            candidates.append(item)
            if len(candidates) >= limit:
                break
        used.append(signal)
        if len(candidates) >= limit:
            break
        # A search often returns the exact title only. Its strongest subject is a
        # better source of adjacent authors and titles.
        for subject in seed_subjects[:1]:
            try:
                section = await _subject_items(kind, subject.lower().replace(" ", "_"), "", f"Because {verb} {label}", 5)
            except Exception:
                continue
            for item in section.get("items") or []:
                item_title = str(item.get("title") or "").casefold()
                key = f"{item_title}|{str(item.get('author') or '').casefold()}"
                if item_title in owned_titles or item_title == title.casefold() or key in seen:
                    continue
                seen.add(key)
                candidates.append(item)
                if len(candidates) >= limit:
                    break
            if len(candidates) >= limit:
                break
    if not candidates:
        return None
    return {
        "id": _stable_id(kind, owner, "activity"),
        "title": "Picked for You",
        "subtitle": "Private suggestions shaped by your searches, downloads and device sends",
        "items": await _enrich_covers(candidates[:limit]),
        "signals_used": len(used),
    }


async def default_recommendations(kind: str, refresh: bool = False, owner: str = "") -> dict[str, Any]:
    kind = _kind(kind)
    cache_key = f"default:{kind}:{owner or 'global'}"
    if kind == "audiobooks":
        cache_key += ":v2"
    if not refresh:
        cached = _cache_get(cache_key)
        if cached:
            return cached
    sections: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    prefs = activity_service.recommendation_preferences(owner) if owner else activity_service.DEFAULT_RECOMMENDATION_PREFS
    saved_titles = {
        str(item.get("title") or "").casefold()
        for item in user_lists.list_items(owner, kind, limit=200)
        if owner and item.get("title")
    }
    async def bounded(coro, timeout: float):
        try:
            return await asyncio.wait_for(coro, timeout=timeout)
        except Exception:
            return None

    subjects = list(DEFAULT_SUBJECTS[kind])
    if prefs.get("mode") == "genre_mood" and prefs.get("genre_mood"):
        mood = str(prefs["genre_mood"]).strip()
        if mood:
            subjects.insert(0, (mood.lower().replace(" ", "_"), f"{mood.title()} Picks", f"Based on your {mood} mood"))
    # Personalisation and the default rails are independent. Running all of
    # them together with a short per-rail budget prevents a slow OpenLibrary
    # request from holding the entire Books page for 15–30 seconds.
    activity_tailored, tailored, *subject_results = await asyncio.gather(
        bounded(_tailored_from_activity(kind, owner), 2.4),
        bounded(_tailored_from_lists(kind, owner), 2.4),
        *(bounded(_subject_items(kind, subject, title, reason, limit=8), 2.6)
          for subject, title, reason in subjects),
    )
    if activity_tailored and activity_tailored.get("items"):
        sections.append(activity_tailored)
    if tailored and tailored.get("items"):
        sections.append(tailored)
    for result in subject_results:
        try:
            if not isinstance(result, dict):
                continue
            section = result
            if prefs.get("hide_seen") and saved_titles:
                section["items"] = [item for item in section.get("items", []) if str(item.get("title") or "").casefold() not in saved_titles]
            if section["items"]:
                sections.append(section)
        except Exception as exc:
            errors.append({"source": "openlibrary", "message": str(exc)})
    payload = {
        "sections": sections,
        "provider": "openlibrary",
        "personalized": bool(owner and (activity_tailored or tailored)),
        "private_signal_count": len(recommendation_signals(owner, 100, kind=kind)) if owner else 0,
        "errors": errors[:1],
        "cache": {"ttl_seconds": CACHE_TTL_SECONDS},
    }
    if sections:
        return _cache_set(cache_key, payload)
    return payload


async def seed_recommendations(kind: str, seed: dict[str, Any]) -> dict[str, Any]:
    kind = _kind(kind)
    title = str(seed.get("title") or seed.get("label") or "").strip()
    author = str(seed.get("author") or "").strip()
    if not title:
        return await default_recommendations(kind)
    cache_key = f"seed-recs:{kind}:{_stable_id(title.lower(), author.lower())}"
    cached = _cache_get(cache_key)
    if cached:
        return cached

    sections: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    subjects = [str(s).strip().lower().replace(" ", "_") for s in (seed.get("subjects") or []) if str(s).strip()]
    tasks = [
        _subject_items(kind, subject, f"More like {title}", f"Similar to {title}", limit=10)
        for subject in subjects[:2]
    ]
    for result in await asyncio.gather(*tasks, return_exceptions=True):
        try:
            if isinstance(result, Exception):
                raise result
            section = result
            filtered = [i for i in section["items"] if i["title"].lower() != title.lower()]
            section["items"] = filtered
            if section["items"]:
                sections.append(section)
        except Exception as exc:
            errors.append({"source": "openlibrary", "message": str(exc)})

    if author and len(sections) < 2:
        try:
            data = await _get_json("/search.json", {"author": author, "limit": 16})
            items: list[dict[str, Any]] = []
            seen: set[str] = set()
            for doc in data.get("docs") or []:
                if not isinstance(doc, dict):
                    continue
                item = _item_from_doc(doc, kind=kind, reason=f"More from {author}")
                if not item or item["title"].lower() == title.lower() or item["id"] in seen:
                    continue
                seen.add(item["id"])
                items.append(item)
                if len(items) >= 8:
                    break
            if items:
                items = await _enrich_covers(items)
                sections.insert(0, {"id": _stable_id(kind, "author", author), "title": f"More by {author}", "items": items})
        except Exception as exc:
            errors.append({"source": "openlibrary", "message": str(exc)})

    if not sections:
        fallback = await default_recommendations(kind)
        fallback = {**fallback, "errors": errors[:1] or fallback.get("errors", [])}
        return fallback

    payload = {
        "sections": sections,
        "provider": "openlibrary",
        "errors": errors[:1],
        "seed": seed,
        "cache": {"ttl_seconds": CACHE_TTL_SECONDS},
    }
    return _cache_set(cache_key, payload)
