from __future__ import annotations

import hashlib
import asyncio
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote_plus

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
        return None
    ts, payload = hit
    if time.time() - ts > CACHE_TTL_SECONDS:
        _CACHE.pop(key, None)
        return None
    return payload


def _cache_set(key: str, payload: dict[str, Any]) -> dict[str, Any]:
    _CACHE[key] = (time.time(), payload)
    return payload


def _stable_id(*parts: Any) -> str:
    raw = "|".join(str(p or "") for p in parts)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:18]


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
    _cache_set(cache_key, {"coverUrl": ""})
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
    try:
        data = await _get_json("/search.json", {"q": query, "limit": max(1, min(limit, 12))})
    except Exception:
        return {"items": []}
    seen: set[str] = set()
    items: list[dict[str, Any]] = []
    for doc in data.get("docs") or []:
        if not isinstance(doc, dict):
            continue
        seed = _seed_from_doc(doc)
        if not seed or seed.id in seen:
            continue
        seen.add(seed.id)
        items.append(seed.__dict__)
        if len(items) >= limit:
            break
    items = await _enrich_covers(items)
    return _cache_set(cache_key, {"items": items})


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


async def default_recommendations(kind: str, refresh: bool = False, owner: str = "") -> dict[str, Any]:
    kind = _kind(kind)
    cache_key = f"default:{kind}:{owner or 'global'}"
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
    tailored = await _tailored_from_lists(kind, owner)
    if tailored and tailored.get("items"):
        sections.append(tailored)
    subjects = list(DEFAULT_SUBJECTS[kind])
    if prefs.get("mode") == "genre_mood" and prefs.get("genre_mood"):
        mood = str(prefs["genre_mood"]).strip()
        if mood:
            subjects.insert(0, (mood.lower().replace(" ", "_"), f"{mood.title()} Picks", f"Based on your {mood} mood"))
    tasks = [
        _subject_items(kind, subject, title, reason, limit=8)
        for subject, title, reason in subjects
    ]
    for result in await asyncio.gather(*tasks, return_exceptions=True):
        try:
            if isinstance(result, Exception):
                raise result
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
