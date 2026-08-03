from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import time
from pathlib import Path
from typing import Any

from app.config import get_settings

KINDS = {"torrents", "books", "audiobooks"}
_SAFE_ID_RE = re.compile(r"[^A-Za-z0-9_.-]")


def owner_key(claims: dict[str, Any]) -> str:
    raw = claims.get("jellyfin_id") or claims.get("sub") or claims.get("username") or "unknown"
    key = _SAFE_ID_RE.sub("_", str(raw).strip())[:80]
    return key or "unknown"


def _path(owner: str) -> Path:
    return get_settings().app_user_data_dir / "lists" / f"{owner}.json"


def _now() -> int:
    return int(time.time())


def _read(owner: str) -> dict[str, Any]:
    path = _path(owner)
    if not path.exists():
        return {"lists": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {"lists": []}
    return data if isinstance(data, dict) and isinstance(data.get("lists"), list) else {"lists": []}


def _write(owner: str, data: dict[str, Any]) -> None:
    path = _path(owner)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(path)
    path.chmod(0o600)


def _id(*parts: Any) -> str:
    return hashlib.sha1("|".join(str(p or "") for p in parts).encode("utf-8")).hexdigest()[:18]


def _clean_text(value: Any, limit: int = 220) -> str:
    return " ".join(str(value or "").strip().split())[:limit]


def _clean_isbn(value: Any) -> str:
    text = str(value or "").strip()
    if text.startswith("="):
        text = text[1:].strip()
    text = text.strip('"').strip("'")
    return "".join(ch for ch in text if ch.isdigit() or ch.upper() == "X")[:13]


def _normalise_item(kind: str, item: dict[str, Any]) -> dict[str, Any]:
    title = _clean_text(item.get("title") or item.get("name") or item.get("Title"))
    if not title:
        raise ValueError("title required")
    author = _clean_text(item.get("author") or item.get("artist") or item.get("Author"))
    year = item.get("year")
    try:
        year = int(year) if year not in (None, "") else None
    except Exception:
        year = None
    subtitle = _clean_text(item.get("subtitle") or item.get("overview") or item.get("description") or author, 360)
    cover = _clean_text(item.get("coverUrl") or item.get("posterUrl") or item.get("imageUrl"), 500)
    isbn = _clean_isbn(item.get("isbn") or item.get("isbn13") or item.get("ISBN") or item.get("ISBN13"))
    normalised = {
        "id": _id(kind, isbn or title.lower(), author.lower(), year, item.get("source") or ""),
        "kind": kind,
        "title": title,
        "author": author,
        "year": year,
        "isbn": isbn,
        "subtitle": subtitle,
        "coverUrl": cover,
        "source": _clean_text(item.get("source") or "manual", 80),
        "searchQuery": _clean_text(item.get("searchQuery") or " ".join(p for p in [title, author] if p)),
        "createdAt": _now(),
    }
    item_type = _clean_text(item.get("type") or item.get("mediaType") or item.get("media_type"), 20)
    if item_type in {"movie", "tv", "book", "audiobook"}:
        normalised["type"] = item_type
    try:
        tmdb_id = int(item.get("tmdbId") or item.get("tmdb_id") or 0)
    except Exception:
        tmdb_id = 0
    if tmdb_id > 0:
        normalised["tmdbId"] = tmdb_id
    return normalised


def list_lists(owner: str, kind: str) -> list[dict[str, Any]]:
    if kind not in KINDS:
        raise ValueError("unsupported kind")
    data = _read(owner)
    # Legacy clients could submit two creates in the same second. IDs used to
    # include a seconds-resolution timestamp, so those rows shared an Alpine
    # key and could make the Lists workspace render blank. Repair that state
    # while retaining every unique saved item.
    merged: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    changed = False
    for index, source in enumerate(data["lists"]):
        row = source if isinstance(source, dict) else {}
        row_id = str(row.get("id") or _id(owner, row.get("kind"), row.get("name"), index))
        if row_id not in merged:
            merged[row_id] = {**row, "id": row_id, "items": list(row.get("items") or [])}
            order.append(row_id)
            continue
        changed = True
        target = merged[row_id]
        seen = {str(item.get("id") or "") for item in target.get("items") or [] if isinstance(item, dict)}
        for item in row.get("items") or []:
            item_id = str(item.get("id") or "") if isinstance(item, dict) else ""
            if item_id and item_id not in seen:
                target.setdefault("items", []).append(item)
                seen.add(item_id)
        target["updatedAt"] = max(int(target.get("updatedAt") or 0), int(row.get("updatedAt") or 0))
    if changed:
        data["lists"] = [merged[row_id] for row_id in order]
        _write(owner, data)
    lists = [merged[row_id] for row_id in order if merged[row_id].get("kind") == kind]
    return sorted(lists, key=lambda lst: (lst.get("updatedAt") or 0), reverse=True)


def list_items(owner: str, kind: str, limit: int = 20) -> list[dict[str, Any]]:
    """Flatten a user's saved list items, newest list first, de-duplicated."""
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for lst in list_lists(owner, kind):
        for item in lst.get("items", []):
            key = item.get("id") or f"{item.get('title')}|{item.get('author')}"
            if not key or key in seen:
                continue
            seen.add(str(key))
            items.append(item)
            if len(items) >= limit:
                return items
    return items


def set_item_covers(owner: str, kind: str, covers: dict[str, str]) -> None:
    if not covers:
        return
    data = _read(owner)
    changed = False
    for lst in data["lists"]:
        if lst.get("kind") != kind:
            continue
        for item in lst.get("items", []):
            cover = covers.get(item.get("id") or "")
            if cover and item.get("coverUrl") != cover:
                item["coverUrl"] = cover
                changed = True
    if changed:
        _write(owner, data)


def create_list(owner: str, kind: str, name: str) -> dict[str, Any]:
    if kind not in KINDS:
        raise ValueError("unsupported kind")
    name = _clean_text(name, 80) or "My List"
    data = _read(owner)
    now = _now()
    record = {
        "id": _id(owner, kind, name, time.time_ns()),
        "kind": kind,
        "name": name,
        "items": [],
        "createdAt": now,
        "updatedAt": now,
    }
    data["lists"].append(record)
    _write(owner, data)
    return record


def delete_list(owner: str, kind: str, list_id: str) -> bool:
    data = _read(owner)
    before = len(data["lists"])
    data["lists"] = [lst for lst in data["lists"] if not (lst.get("kind") == kind and lst.get("id") == list_id)]
    if len(data["lists"]) == before:
        return False
    _write(owner, data)
    return True


def rename_list(owner: str, kind: str, list_id: str, name: str) -> dict[str, Any] | None:
    if kind not in KINDS:
        raise ValueError("unsupported kind")
    clean_name = _clean_text(name, 80)
    if not clean_name:
        raise ValueError("name required")
    data = _read(owner)
    for lst in data["lists"]:
        if lst.get("kind") != kind or lst.get("id") != list_id:
            continue
        lst["name"] = clean_name
        lst["updatedAt"] = _now()
        _write(owner, data)
        return lst
    return None


def _find_or_create(data: dict[str, Any], owner: str, kind: str, list_id: str = "", name: str = "") -> dict[str, Any]:
    for lst in data["lists"]:
        if lst.get("kind") == kind and (lst.get("id") == list_id or (name and lst.get("name") == name)):
            return lst
    now = _now()
    record = {
        "id": _id(owner, kind, name or "My List", time.time_ns()),
        "kind": kind,
        "name": _clean_text(name, 80) or "My List",
        "items": [],
        "createdAt": now,
        "updatedAt": now,
    }
    data["lists"].append(record)
    return record


def add_item(owner: str, kind: str, list_id: str, item: dict[str, Any], list_name: str = "") -> dict[str, Any]:
    if kind not in KINDS:
        raise ValueError("unsupported kind")
    data = _read(owner)
    lst = _find_or_create(data, owner, kind, list_id, list_name or "My List")
    normalised = _normalise_item(kind, item)
    existing = {row.get("id") for row in lst["items"]}
    if normalised["id"] not in existing:
        lst["items"].append(normalised)
        lst["updatedAt"] = _now()
    _write(owner, data)
    return lst


def remove_item(owner: str, kind: str, list_id: str, item_id: str) -> dict[str, Any] | None:
    data = _read(owner)
    for lst in data["lists"]:
        if lst.get("kind") != kind or lst.get("id") != list_id:
            continue
        lst["items"] = [item for item in lst.get("items", []) if item.get("id") != item_id]
        lst["updatedAt"] = _now()
        _write(owner, data)
        return lst
    return None


def move_item(owner: str, kind: str, from_list_id: str, to_list_id: str, item_id: str) -> dict[str, Any] | None:
    if from_list_id == to_list_id:
        for lst in list_lists(owner, kind):
            if lst.get("id") == from_list_id:
                return lst
        return None
    data = _read(owner)
    source = None
    target = None
    item = None
    for lst in data["lists"]:
        if lst.get("kind") != kind:
            continue
        if lst.get("id") == from_list_id:
            source = lst
        if lst.get("id") == to_list_id:
            target = lst
    if not source or not target:
        return None
    remaining = []
    for row in source.get("items", []):
        if row.get("id") == item_id and item is None:
            item = row
        else:
            remaining.append(row)
    if item is None:
        return None
    source["items"] = remaining
    if item.get("id") not in {row.get("id") for row in target.get("items", [])}:
        target.setdefault("items", []).append(item)
    now = _now()
    source["updatedAt"] = now
    target["updatedAt"] = now
    _write(owner, data)
    return target


def import_goodreads_csv(owner: str, raw: bytes, list_name: str = "Goodreads") -> dict[str, Any]:
    text = raw.decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    data = _read(owner)
    lst = _find_or_create(data, owner, "books", name=_clean_text(list_name, 80) or "Goodreads")
    before = len(lst["items"])
    skipped = 0
    for row in reader:
        title = row.get("Title") or row.get("title") or ""
        author = row.get("Author") or row.get("Author l-f") or row.get("author") or ""
        if not title:
            skipped += 1
            continue
        year = row.get("Original Publication Year") or row.get("Year Published") or ""
        shelves = row.get("Bookshelves") or row.get("Exclusive Shelf") or ""
        isbn = row.get("ISBN13") or row.get("ISBN") or row.get("isbn13") or row.get("isbn") or ""
        item = _normalise_item("books", {
            "title": title,
            "author": author,
            "year": year,
            "isbn": isbn,
            "subtitle": shelves,
            "source": "goodreads",
            "searchQuery": " ".join(p for p in [title, author] if p),
        })
        if item["id"] in {existing.get("id") for existing in lst["items"]}:
            skipped += 1
            continue
        lst["items"].append(item)
    lst["updatedAt"] = _now()
    _write(owner, data)
    return {
        "list": lst,
        "imported": len(lst["items"]) - before,
        "skipped": skipped,
    }
