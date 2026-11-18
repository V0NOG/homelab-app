"""
Books router — OceanofPDF search + direct download, plus PirateBay ebooks
via the torrent flow.
"""
import logging
import os
import re
import asyncio
from difflib import SequenceMatcher
import tempfile
import unicodedata
import zipfile
from dataclasses import asdict
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response

from app.auth.deps import require_admin, require_auth
from app.config import get_settings
from app.services import activity
from app.services import kindle as kindle_service
from app.services import user_lists
from app.auth import kindle_store
from app.services.books import oceanofpdf
from app.services.books import gutenberg
from app.services.books import recommendations as book_recommendations
from app.services.books import activity as book_activity
from app.services.books import covers as book_covers
from app.services.books import audiobook_covers
from app.services.books import catalog_covers
from app.services.files import manager as fm
from app.auth.jwt import verify_token

logger = logging.getLogger("routers.books")
router = APIRouter()

_BOOK_EXTS = {
    ".epub", ".pdf", ".mobi", ".azw", ".azw3", ".txt", ".html", ".htm",
    ".doc", ".docx", ".rtf", ".fb2", ".djvu", ".cbz", ".cbr",
}
_FORBIDDEN_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_MAX_BOOK_BYTES = 250 * 1024 * 1024
_AUDIOBOOK_UPLOAD_EXTS = {".m4b", ".m4a", ".mp3", ".aac", ".flac", ".ogg", ".opus"}
_MAX_AUDIOBOOK_FILE_BYTES = 4 * 1024 * 1024 * 1024
_UPLOAD_CHUNK = 1024 * 1024


def _validate_downloaded_book(path: Path) -> None:
    """Reject provider error pages and empty EPUB containers before indexing."""
    if not path.is_file() or path.stat().st_size < 32:
        raise ValueError("The downloaded book file is empty")
    suffix = path.suffix.lower()
    if suffix == ".epub":
        if not zipfile.is_zipfile(path):
            raise ValueError("The provider did not return a valid EPUB")
        with zipfile.ZipFile(path) as archive:
            names = [name.lower() for name in archive.namelist() if not name.endswith("/")]
            if "meta-inf/container.xml" not in names or not any(name.endswith(".opf") for name in names):
                raise ValueError("The EPUB is missing its book manifest")
            if not any(name.endswith((".xhtml", ".html", ".htm")) for name in names):
                raise ValueError("The EPUB contains no readable pages")
    elif suffix == ".pdf":
        with path.open("rb") as handle:
            if not handle.read(5).startswith(b"%PDF-"):
                raise ValueError("The provider did not return a valid PDF")


def _safe_book_filename(title: str, extension: str) -> str:
    name = _FORBIDDEN_RE.sub(" ", (title or "book").strip())
    name = " ".join(name.split()).strip(" .")[:140] or "book"
    ext = (extension or "").lower().strip()
    if ext and not ext.startswith("."):
        ext = f".{ext}"
    if ext not in _BOOK_EXTS:
        ext = ".epub"
    if name.lower().endswith(ext):
        return name
    return f"{name}{ext}"


def _allocate_dest(dest_dir: Path, filename: str) -> Path:
    dest = dest_dir / filename
    if not dest.exists():
        return dest
    stem, suffix, i = dest.stem, dest.suffix, 2
    while dest.exists() and i <= 99:
        dest = dest_dir / f"{stem} ({i}){suffix}"
        i += 1
    return dest


def _ocean_download_fields(body: dict[str, Any]) -> tuple[str, str, str]:
    source = str(body.get("source") or "").strip().lower()
    if source != "oceanofpdf":
        raise HTTPException(status_code=400, detail="Unsupported download source")
    url_raw = str(body.get("download_url") or "").strip()
    if not url_raw:
        raise HTTPException(status_code=400, detail="download_url required")
    parsed = urlparse(url_raw)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host != "oceanofpdf.com" or "/authors/" not in parsed.path:
        raise HTTPException(status_code=400, detail="Unsupported OceanofPDF page")
    title = str(body.get("title") or "book").strip()
    extension = str(body.get("extension") or "epub").strip().lower().lstrip(".") or "epub"
    if f".{extension}" not in _BOOK_EXTS:
        extension = "epub"
    return url_raw, title, extension


def _gutenberg_download_fields(body: dict[str, Any]) -> tuple[str, str, str]:
    source = str(body.get("source") or "").strip().lower()
    if source != "gutenberg":
        raise HTTPException(status_code=400, detail="Unsupported download source")
    url_raw = str(body.get("download_url") or "").strip()
    if not gutenberg.valid_download_url(url_raw):
        raise HTTPException(status_code=400, detail="Unsupported Project Gutenberg download URL")
    title = str(body.get("title") or "book").strip()
    return url_raw, title, "epub"


def _resolve_library_book(raw_rel: str) -> Path:
    rel = str(raw_rel or "").replace("\\", "/").lstrip("/")
    if not rel:
        raise HTTPException(status_code=400, detail="library_rel required")
    root = get_settings().final_books_dir.resolve()
    try:
        target = (root / rel).resolve()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid Books library path")
    if not _is_within(target, root):
        raise HTTPException(status_code=400, detail="Path outside Books library")
    if not target.is_file() or target.suffix.lower() not in _BOOK_EXTS:
        raise HTTPException(status_code=404, detail="Book not found in library")
    return target


def _book_identity(value: str, author: str = "") -> str:
    name = re.sub(r"\.(?:epub|pdf|mobi|azw3?|txt|html?|docx?|rtf|fb2|djvu|cb[rz])$", "", str(value or ""), flags=re.IGNORECASE)
    name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii").casefold()
    name = re.sub(r"\b(?:pdf|epub|mobi|azw3?|ebook|download)\b", " ", name)
    if author:
        author_id = re.sub(
            r"[^a-z0-9]+",
            " ",
            unicodedata.normalize("NFKD", author).encode("ascii", "ignore").decode("ascii").casefold(),
        ).strip()
        if author_id:
            name = re.sub(rf"\bby\s+{re.escape(author_id)}\b", " ", name)
            name = re.sub(rf"\b{re.escape(author_id)}\b", " ", name)
    return re.sub(r"[^a-z0-9]+", " ", name).strip()


def _matching_public_domain_results(query: str, rows: list[Any]) -> list[Any]:
    """Keep Gutenberg from replacing a selected modern book with a fuzzy namesake."""
    wanted = _book_identity(query)
    wanted_tokens = set(wanted.split())
    if not wanted_tokens:
        return []
    matches: list[tuple[float, Any]] = []
    for row in rows:
        title = _book_identity(getattr(row, "title", ""))
        author = _book_identity(getattr(row, "author", ""))
        title_tokens = set(title.split())
        if not title_tokens:
            continue
        title_coverage = len(wanted_tokens & title_tokens) / len(title_tokens)
        query_coverage = len(wanted_tokens & title_tokens) / len(wanted_tokens)
        author_tokens = set(author.split())
        author_coverage = len(wanted_tokens & author_tokens) / len(author_tokens) if author_tokens else 0.0
        similarity = SequenceMatcher(None, wanted, title).ratio()
        # A result must substantially match its own title. A single shared
        # word such as "wing" is never enough to replace the chosen book.
        if title_coverage < 0.67 and similarity < 0.78:
            continue
        score = title_coverage * 3 + query_coverage + author_coverage + similarity
        matches.append((score, row))
    matches.sort(key=lambda item: item[0], reverse=True)
    return [row for _, row in matches]


def _find_library_book(title: str, author: str = "") -> Path | None:
    wanted = _book_identity(title, author)
    if not wanted:
        return None
    root = get_settings().final_books_dir
    if not root.exists():
        return None
    try:
        candidates: list[tuple[float, float, Path]] = []
        wanted_tokens = set(wanted.split())
        for candidate in root.rglob("*"):
            if not candidate.is_file() or candidate.suffix.lower() not in _BOOK_EXTS:
                continue
            identity = _book_identity(candidate.name, author)
            if identity == wanted:
                return candidate
            identity_tokens = set(identity.split())
            overlap = len(wanted_tokens & identity_tokens) / max(1, len(wanted_tokens | identity_tokens))
            similarity = SequenceMatcher(None, wanted, identity).ratio()
            if similarity >= 0.92 or (similarity >= 0.84 and overlap >= 0.8):
                candidates.append((similarity, candidate.stat().st_mtime, candidate))
        if candidates:
            return max(candidates, key=lambda row: (row[0], row[1]))[2]
    except Exception as e:
        logger.debug("Books library match failed title=%r: %s", title, e)
    return None


@router.get("/search")
async def books_search(
    q: str = Query("", max_length=200),
    limit: int = Query(25, ge=1, le=100),
    source: str = Query("oceanofpdf"),
    claims=Depends(require_auth),
):
    q = q.strip()
    if not q:
        raise HTTPException(status_code=400, detail="Query required")
    # This endpoint is also used for source resolution. The UI sends an
    # explicit signal for intentional searches, so do not count background
    # resolution as interest here.
    source = (source or "oceanofpdf").strip().lower()
    if source == "oceanofpdf":
        ocean = await oceanofpdf.search_with_status(q, limit=limit)
        results = list(ocean.get("items") or [])
        fallback = []
        if not results:
            fallback = _matching_public_domain_results(
                q,
                await gutenberg.search(q, limit=min(limit, 12)),
            )
            results = fallback
        session = oceanofpdf.session_status()
    else:
        raise HTTPException(status_code=400, detail=f"Unknown book source: {source}")
    ocean_state = ocean.get("state") if source == "oceanofpdf" else ""
    if results and fallback:
        message = (
            f"OceanofPDF direct search is {ocean_state}. "
            f"Showing {len(fallback)} downloadable public-domain edition{'s' if len(fallback) != 1 else ''} from Project Gutenberg."
        )
    elif source == "oceanofpdf" and not results:
        message = ocean.get("message") or "No downloadable editions found."
    else:
        message = ""
    return {
        "results": [asdict(r) for r in results],
        "count": len(results),
        "query": q,
        "source": source,
        "session": session if source == "oceanofpdf" else {},
        "provider": {
            "id": "oceanofpdf",
            "state": ocean_state,
            "message": ocean.get("message") if source == "oceanofpdf" else "",
            "queries": ocean.get("queries") if source == "oceanofpdf" else [],
            "fallback": "gutenberg" if fallback else "",
        },
        "message": message,
    }


@router.get("/oceanofpdf/session")
async def oceanofpdf_session_status(_claims: dict = Depends(require_admin)):
    return oceanofpdf.session_status()


@router.post("/oceanofpdf/session")
async def oceanofpdf_session_save(req: Request, _claims: dict = Depends(require_admin)):
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    try:
        return oceanofpdf.save_session(
            cookie=str((body or {}).get("cookie") or ""),
            referer=str((body or {}).get("referer") or ""),
            proxy=str((body or {}).get("proxy") or ""),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/oceanofpdf/session")
async def oceanofpdf_session_clear(_claims: dict = Depends(require_admin)):
    return oceanofpdf.clear_session()


@router.post("/oceanofpdf/session/test")
async def oceanofpdf_session_test(req: Request, _claims: dict = Depends(require_admin)):
    try:
        body = await req.json()
    except Exception:
        body = {}
    query = str((body or {}).get("q") or "dune").strip() or "dune"
    return await asyncio.to_thread(oceanofpdf.test_session, query)


@router.get("/recommendations")
async def books_recommendations(
    kind: str = Query("books", pattern="^(books|audiobooks)$"),
    refresh: bool = Query(False),
    claims=Depends(require_auth),
):
    owner = user_lists.owner_key(claims)
    if kind == "books":
        # Older library items predate recommendation signals. Fold the signed-in
        # user's visible library into the same private signal set once so saved
        # books shape recommendations without leaking the shared cache.
        try:
            from app.services.media import library_scan
            items = await asyncio.to_thread(library_scan.recent_books, get_settings().final_books_dir, 500)
            identities = [claims.get("sub"), claims.get("username"), claims.get("display_name"), claims.get("jellyfin_id")]
            visible = book_activity.filter_for_user(items, identities)
            known = {str(row.get("title") or "").strip().casefold() for row in book_recommendations.recommendation_signals(owner, 100)}
            for item in visible[:24]:
                title = str(item.get("title") or item.get("name") or item.get("filename") or "").strip()
                if title and title.casefold() not in known:
                    book_recommendations.record_signal(owner, "download", title=title)
                    known.add(title.casefold())
        except Exception:
            logger.debug("Could not sync library recommendation signals", exc_info=True)
    return await book_recommendations.default_recommendations(
        kind, refresh=refresh, owner=user_lists.owner_key(claims),
    )


@router.get("/recommendations/seeds")
async def books_recommendation_seeds(
    q: str = Query("", max_length=200),
    kind: str = Query("books", pattern="^(books|audiobooks)$"),
    limit: int = Query(8, ge=1, le=12),
    _user=Depends(require_auth),
):
    return await book_recommendations.seed_search(kind, q, limit=limit)


@router.post("/recommendations/seed")
async def books_recommendations_from_seed(req: Request, _user=Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    kind = (body.get("kind") or "books").strip().lower()
    if kind not in {"books", "audiobooks"}:
        raise HTTPException(status_code=400, detail="Unsupported recommendation kind")
    seed = body.get("seed")
    if not isinstance(seed, dict):
        raise HTTPException(status_code=400, detail="seed required")
    return await book_recommendations.seed_recommendations(kind, seed)


@router.post("/recommendations/signal")
async def books_recommendation_signal(req: Request, claims=Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid recommendation signal")
    action = str(body.get("action") or "search").strip().lower()
    kind = body.get("kind", "books")
    if kind not in ("books", "audiobooks"):
        raise HTTPException(status_code=400, detail="Unsupported recommendation media type")
    if action not in {"search", "read", "listen", "download", "device_download", "kindle", "kobo"}:
        raise HTTPException(status_code=400, detail="Unsupported recommendation signal")
    recorded = book_recommendations.record_signal(
        user_lists.owner_key(claims), action,
        title=str(body.get("title") or ""),
        author=str(body.get("author") or ""),
        query=str(body.get("query") or ""), kind=kind,
    )
    return {"success": True, "recorded": recorded}


@router.get("/metadata")
async def books_metadata(
    title: str = Query("", max_length=240),
    author: str = Query("", max_length=180),
    isbn: str = Query("", max_length=40),
    _user=Depends(require_auth),
):
    return await book_recommendations.book_metadata(title, author, isbn)


@router.get("/cover-test")
async def books_cover_test(
    title: str = Query("", max_length=240),
    author: str = Query("", max_length=240),
    isbn: str = Query("", max_length=40),
    _user=Depends(require_auth),
):
    cover = await book_recommendations.find_cover(title, author, isbn)
    return {
        "title": title,
        "author": author,
        "isbn": isbn,
        "coverUrl": cover,
        "googleBooksApiKeyConfigured": bool((get_settings().google_books_api_key or "").strip()),
        "providerOrder": ["google_books", "openlibrary", "apple_books"],
    }


def _require_cover_auth(req: Request) -> dict:
    """<img> tags cannot send the Authorization header, so cover requests may
    also authenticate with the short-lived hl_preview_token cookie that the
    client scopes to this path (same pattern as music library covers)."""
    try:
        return require_auth(req)
    except HTTPException as e:
        if e.status_code != 401:
            raise
    token = (req.cookies.get("hl_preview_token") or "").strip()
    claims = verify_token(token) if token else None
    if not claims:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return claims


@router.get("/library-cover")
async def books_library_cover(req: Request, rel: str = Query("", max_length=1200), refresh: bool = False):
    _require_cover_auth(req)
    target = _resolve_library_book(rel)
    library_rel = str(target.relative_to(get_settings().final_books_dir.resolve()))
    try:
        cover = await asyncio.wait_for(
            book_covers.ensure_cover(target, library_rel, force=refresh),
            timeout=12,
        )
    except asyncio.TimeoutError:
        cover = None
    if not cover:
        raise HTTPException(status_code=404, detail="No cover found for this book yet")
    return FileResponse(cover, headers={"Cache-Control": "private, max-age=86400"})


_AUDIOBOOK_COVER_EXTS = {".m4b", ".m4a", ".mp3", ".aac", ".flac", ".ogg", ".opus"}


def _audiobook_tracks_for(book_id: str) -> tuple[Path, list[Path]]:
    """The audio files of one library audiobook, by the id the library scan
    gives it: its folder relative to the Audiobooks root, or
    ``__file__:<name>`` for a single file at the root."""
    root = get_settings().final_audiobooks_dir.resolve()
    raw = str(book_id or "").strip()
    if not raw:
        raise HTTPException(status_code=400, detail="Missing audiobook id")
    if raw.startswith("__file__:"):
        name = raw.split(":", 1)[1]
        if "/" in name or "\\" in name or name in ("", ".", ".."):
            raise HTTPException(status_code=400, detail="Invalid audiobook id")
        target = (root / name).resolve()
        if target.parent != root or not target.is_file():
            raise HTTPException(status_code=404, detail="Audiobook not found")
        return root, [target]
    try:
        folder = (root / raw).resolve()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid audiobook id")
    if folder == root or not str(folder).startswith(str(root) + os.sep) or not folder.is_dir():
        raise HTTPException(status_code=404, detail="Audiobook not found")
    tracks = sorted(
        (p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in _AUDIOBOOK_COVER_EXTS),
        key=lambda p: p.name.lower(),
    )
    return root, tracks


_CATALOG_COVER_WAIT = 2.5
_COVER_CDN_HOSTS = re.compile(
    r"(^|\.)(mzstatic\.com|openlibrary\.org|books\.google\.[a-z.]+|googleusercontent\.com|"
    r"media-amazon\.com|ssl-images-amazon\.com|gr-assets\.com|gutenberg\.org)$"
)


def _cover_cdn_url(hint: str) -> str:
    """The client's catalogue thumbnail as a large https URL, only for known
    cover CDNs (so this endpoint is never an open redirect)."""
    url = str(hint or "").strip()
    if url.startswith("http://"):
        url = "https://" + url[len("http://"):]
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return ""
    if not url.startswith("https://") or not _COVER_CDN_HOSTS.search(host):
        return ""
    return book_covers.upgrade_cover_url(url)


@router.get("/catalog-cover")
async def books_catalog_cover(
    req: Request,
    title: str = Query("", max_length=300),
    author: str = Query("", max_length=200),
    isbn: str = Query("", max_length=20),
    kind: str = Query("book", max_length=12),
    hint: str = Query("", max_length=2000),
    refresh: bool = False,
    search_result: bool = False,
    art_only: bool = False,
):
    """Serve verified cover art or the default generated cover.

    Art-only clients receive 202 during lookup and 404 when no art is available.
    """
    _require_cover_auth(req)
    kind = "audiobook" if kind == "audiobook" else "book"
    title = " ".join(title.split())
    author = " ".join(author.split())
    hint = hint.strip()
    cover = None
    pending = False
    if title or isbn:
        cached, soft = (None, False) if refresh else await asyncio.to_thread(catalog_covers.cached_catalog_state, title, author, isbn, kind)
        if cached:
            # Serve what we have straight away; soft art is looked for again
            # in the background (at most once a day).
            if soft:
                catalog_covers.lookup_task(title, author, isbn, kind=kind, hint_url=hint)
            return FileResponse(cached, headers={"Cache-Control": "private, max-age=604800"})
        task = catalog_covers.lookup_task(title, author, isbn, kind=kind, hint_url=hint, force=refresh)
        try:
            # Shielded so a slow lookup still finishes and is cached for the
            # next view even when this request stops waiting. Kept short:
            # each waiting <img> holds one of the browser's ~6 connections to
            # PiMedia, so long waits stalled every other request on the page.
            timeout = 7.0 if search_result and not art_only else _CATALOG_COVER_WAIT
            cover = await asyncio.wait_for(asyncio.shield(task), timeout=timeout)
        except asyncio.TimeoutError:
            pending = True
        except Exception as e:
            logger.debug("Catalog cover failed title=%r: %s", title, e)
            cover = None
    if cover:
        return FileResponse(cover, headers={"Cache-Control": "private, max-age=604800"})
    if art_only:
        return Response(status_code=202 if pending else 404, headers={"Cache-Control": "no-store"})
    redirect = _cover_cdn_url(hint)
    if redirect and not search_result:
        # Still looking: show the catalogue thumbnail the client already had
        # (straight from its CDN) instead of a placeholder. Not cached, so
        # the next view gets the sharp cached copy.
        return RedirectResponse(redirect, status_code=307, headers={"Cache-Control": "no-store"})
    svg = catalog_covers.generated_cover_svg(title or "Untitled", author, kind)
    # Short cache: a cover may turn up later (catalogue added it, or the
    # lookup above was still running).
    cache = "no-store" if pending else "private, max-age=120"
    return Response(svg, media_type="image/svg+xml", headers={"Cache-Control": cache, "X-Cover-Fallback": "1"})


def _visible_audiobook_tracks(book_id: str, claims: dict) -> tuple[Path, list[Path]]:
    from app.services.books import audiobook_access

    root, paths = _audiobook_tracks_for(book_id)
    visible = audiobook_access.visible_paths(claims)
    if visible is not None:
        paths = [path for path in paths if str(path.relative_to(root)) in visible]
    if not paths:
        raise HTTPException(404, "Audiobook not found")
    return root, paths


@router.get("/audiobook-cover")
async def books_audiobook_cover(req: Request, id: str = Query("", max_length=1200), refresh: bool = False):
    claims = _require_cover_auth(req)
    root, tracks = await asyncio.to_thread(_visible_audiobook_tracks, id, claims)
    try:
        cover = await asyncio.wait_for(
            audiobook_covers.ensure_cover(root, id, tracks, force=refresh),
            timeout=15,
        )
    except asyncio.TimeoutError:
        cover = None
    if not cover:
        raise HTTPException(status_code=404, detail="No cover found for this audiobook yet")
    if audiobook_covers.upgrade_pending(id):
        # Better art is being looked up: show this one without caching it.
        return FileResponse(cover, headers={"Cache-Control": "no-store", "X-PiMedia-Art-Pending": "1"})
    return FileResponse(cover, headers={"Cache-Control": "private, max-age=86400"})


@router.get("/audiobook-chapters")
async def books_audiobook_chapters(id: str = Query("", max_length=1200), claims=Depends(require_auth)):
    """Chapters of one library audiobook in whole-book time: from
    Audiobookshelf when it knows the book, else the chapters embedded in the
    files, else one per file."""
    from app.services.media import audiobook_chapters
    from app.services.media.library_scan import _natural_key

    root, paths = await asyncio.to_thread(_visible_audiobook_tracks, id, claims)
    paths = sorted(paths, key=lambda p: _natural_key(p.name))
    tracks = []
    for path in paths:
        try:
            stat = path.stat()
        except OSError:
            continue
        tracks.append({"rel": str(path.relative_to(root)), "filename": path.name, "size": stat.st_size, "mtime": stat.st_mtime})
    if not tracks:
        raise HTTPException(status_code=404, detail="Audiobook has no audio files")
    return await audiobook_chapters.chapters_for(id, tracks, root)


@router.get("/library-match")
async def books_library_match(
    title: str = Query("", max_length=240),
    author: str = Query("", max_length=240),
    claims=Depends(require_auth),
):
    match = await asyncio.to_thread(_find_library_book, title, author)
    if not match:
        return {"found": False, "item": None}
    root = get_settings().final_books_dir
    try:
        rel = str(match.relative_to(root))
    except Exception:
        rel = match.name
    stat = match.stat()
    return {
        "found": True,
        "item": {
            "name": match.stem,
            "filename": match.name,
            "rel": rel,
            "size": stat.st_size,
            "mtime": stat.st_mtime,
            "ext": match.suffix.lower().lstrip("."),
        },
    }


_BOOK_DOWNLOAD_LOCK = asyncio.Lock()


@router.post("/download")
async def books_download(req: Request, claims=Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    source = str(body.get("source") or "").strip().lower()
    if source == "oceanofpdf":
        url_raw, title, extension = _ocean_download_fields(body)
    elif source == "gutenberg":
        url_raw, title, extension = _gutenberg_download_fields(body)
    else:
        raise HTTPException(status_code=400, detail="Unsupported download source")
    filename = _safe_book_filename(title, extension)

    settings = get_settings()
    dest_dir = settings.final_books_dir
    dest_dir.mkdir(parents=True, exist_ok=True)
    from hashlib import sha256

    parsed = urlparse(url_raw)
    edition = sha256(f"{source}:{parsed.hostname}{parsed.path.rstrip('/')}:{extension}".encode()).hexdigest()
    async with _BOOK_DOWNLOAD_LOCK:
        dest = book_activity.exact_asset(edition, dest_dir)
        reused = dest is not None
        if reused:
            size = dest.stat().st_size
        else:
            dest = _allocate_dest(dest_dir, filename)

            try:
                if source == "oceanofpdf":
                    size, _ = await oceanofpdf.download_to(url_raw, extension, dest, _MAX_BOOK_BYTES)
                else:
                    size, _ = await gutenberg.download_to(url_raw, dest, _MAX_BOOK_BYTES)
            except Exception as e:
                try:
                    dest.with_suffix(dest.suffix + ".part").unlink(missing_ok=True)
                except Exception:
                    pass
                if isinstance(e, oceanofpdf.DownloadError):
                    logger.warning("Book download failed source=%s reason=%s", source, e.code)
                    return JSONResponse(
                        {"detail": str(e), "code": e.code, "retry_after": e.retry_after},
                        status_code=e.status_code,
                        headers={"Retry-After": str(e.retry_after)} if e.retry_after else {},
                    )
                logger.warning("Book download failed source=%s error_type=%s", source, type(e).__name__)
                raise HTTPException(status_code=502, detail=f"{('OceanofPDF' if source == 'oceanofpdf' else 'Project Gutenberg')} download failed")

            try:
                _validate_downloaded_book(dest)
            except Exception as e:
                dest.unlink(missing_ok=True)
                logger.warning("Rejected unreadable book source=%s title=%s: %s", source, title, e)
                raise HTTPException(status_code=502, detail=f"Downloaded file is not readable: {e}")

            try:
                dest.chmod(0o644)
            except Exception:
                pass

            book_activity.remember_asset(edition, dest)

    book_activity.record(
        dest.name, title, "library_download",
        claims.get("sub") or "unknown", claims.get("display_name") or "",
    )
    book_recommendations.record_signal(
        user_lists.owner_key(claims), "download", title=title,
    )
    # Resolve the cover now so the library card has real art the moment it
    # appears. Bounded so a slow catalogue never delays the download reply;
    # the library-cover endpoint finishes the job lazily if this times out.
    author = str(body.get("author") or "").strip()[:200]
    try:
        await asyncio.wait_for(book_covers.ensure_cover(
            dest, dest.name,
            title=title, author=author,
            isbn=str(body.get("isbn") or "")[:20],
            hint_url=str(body.get("cover_url") or "")[:2000],
        ), timeout=8)
    except Exception as e:
        logger.info("Cover not ready for %s yet: %s", dest.name, e)
    return JSONResponse({
        "success": True,
        "reused": reused,
        "path": str(dest),
        "library_rel": dest.name,
        "filename": dest.name,
        "size": size,
        "item": {
            "name": dest.stem,
            "filename": dest.name,
            "rel": dest.name,
            "size": size,
            "mtime": dest.stat().st_mtime,
            "ext": dest.suffix.lower().lstrip("."),
            "cover_url": book_covers.library_cover_url(dest.name, dest.stat().st_mtime),
        },
    })


def _clean_upload_name(value: str, fallback: str) -> str:
    name = _FORBIDDEN_RE.sub(" ", unicodedata.normalize("NFC", str(value or "")))
    name = " ".join(name.split()).strip(" .")[:140]
    return name or fallback


@router.post("/upload")
async def books_upload(
    req: Request,
    file: UploadFile = File(...),
    kind: str = Form("book"),
    folder: str = Form(""),
    claims=Depends(require_auth),
):
    """Add a book or audiobook from the user's own device.

    Any signed-in user may add to the shared Books and Audiobooks libraries
    (the same libraries they can already download into). Only book and audio
    file types are accepted, and the file is streamed to disk, never held in
    memory. Audiobooks made of several files share one folder per book."""
    kind = "audiobook" if str(kind).strip().lower() == "audiobook" else "book"
    original = Path(str(file.filename or "")).name
    suffix = Path(original).suffix.lower()
    settings = get_settings()
    if kind == "book":
        if suffix not in _BOOK_EXTS:
            raise HTTPException(status_code=400, detail="That file type is not a book Atrium can keep. Use EPUB, PDF, MOBI, AZW3 and similar.")
        dest_dir = settings.final_books_dir
        dest = _allocate_dest(dest_dir, _safe_book_filename(Path(original).stem, suffix))
        limit = _MAX_BOOK_BYTES
    else:
        if suffix not in _AUDIOBOOK_UPLOAD_EXTS:
            raise HTTPException(status_code=400, detail="That file type is not an audiobook. Use M4B, MP3, M4A, AAC, FLAC, OGG or Opus.")
        book_folder = _clean_upload_name(folder or Path(original).stem, "Audiobook")
        dest_dir = settings.final_audiobooks_dir / book_folder
        dest = _allocate_dest(dest_dir, _clean_upload_name(Path(original).stem, "Part") + suffix) if suffix else dest_dir / "Part"
        limit = _MAX_AUDIOBOOK_FILE_BYTES
    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
        import shutil as _shutil
        free = _shutil.disk_usage(str(dest_dir)).free
    except OSError as e:
        logger.warning("Upload target unavailable %s: %s", dest_dir, e)
        raise HTTPException(status_code=503, detail="The library folder is not available right now")
    if free < settings.min_free_gb * 1_000_000_000:
        raise HTTPException(status_code=507, detail=f"The server has less than {settings.min_free_gb} GB free")

    part = dest.with_suffix(dest.suffix + ".part")
    written = 0
    try:
        with part.open("wb") as out:
            while True:
                chunk = await file.read(_UPLOAD_CHUNK)
                if not chunk:
                    break
                written += len(chunk)
                if written > limit:
                    raise HTTPException(status_code=413, detail="That file is too large")
                await asyncio.to_thread(out.write, chunk)
        if written < 32:
            raise HTTPException(status_code=400, detail="That file is empty")
        part.replace(dest)
        if kind == "book":
            try:
                _validate_downloaded_book(dest)
            except ValueError as e:
                dest.unlink(missing_ok=True)
                raise HTTPException(status_code=400, detail=f"That book could not be read: {e}")
        try:
            dest.chmod(0o644)
        except Exception:
            pass
    except HTTPException:
        part.unlink(missing_ok=True)
        raise
    except Exception as e:
        part.unlink(missing_ok=True)
        logger.warning("Upload failed kind=%s name=%s: %s", kind, original, e)
        raise HTTPException(status_code=500, detail="The upload could not be saved")
    finally:
        await file.close()

    logger.info("Uploaded %s %s (%d bytes) by %s", kind, dest, written, claims.get("sub"))
    if kind == "audiobook":
        rel = str(dest.relative_to(settings.final_audiobooks_dir))
        from app.services.books import audiobook_access
        audiobook_access.record([dest], [claims.get("sub") or claims.get("username") or ""])
        return JSONResponse({"success": True, "kind": kind, "rel": rel, "folder": dest.parent.name, "size": written})

    title, author = book_covers.guess_identity(dest.name)
    book_activity.record(
        dest.name, title, "library_download",
        claims.get("sub") or "unknown", claims.get("display_name") or "",
    )
    try:
        await asyncio.wait_for(book_covers.ensure_cover(dest, dest.name, title=title, author=author), timeout=8)
    except Exception as e:
        logger.info("Cover not ready for uploaded %s yet: %s", dest.name, e)
    stat = dest.stat()
    return JSONResponse({
        "success": True,
        "kind": kind,
        "item": {
            "name": dest.stem,
            "filename": dest.name,
            "rel": dest.name,
            "size": stat.st_size,
            "mtime": stat.st_mtime,
            "ext": dest.suffix.lower().lstrip("."),
            "cover_url": book_covers.library_cover_url(dest.name, stat.st_mtime),
        },
    })


def _resolve_path_in_roots(raw_path: str, claims: dict) -> Path:
    """Validate that raw_path lives inside one of the user's allowed roots
    and exists. The shared Books library is always allowed because every
    user can already download into it via /api/v1/books/download — the
    Send-to-Kindle permission must match."""
    if not raw_path:
        raise HTTPException(status_code=400, detail="path required")
    try:
        candidate = Path(raw_path).resolve()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid path")
    settings = get_settings()
    allowed = [settings.final_books_dir.resolve()]
    allowed.extend(r.resolve() for r in fm.allowed_roots(claims))
    if not any(_is_within(candidate, root) for root in allowed):
        raise HTTPException(status_code=400, detail="Path outside your allowed roots")
    if not candidate.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return candidate


def _is_within(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


@router.get("/file")
async def books_file(
    req: Request,
    path: str = Query("", max_length=1200),
    disposition: str = Query("inline", pattern="^(inline|attachment)$"),
):
    require_auth(req)
    settings = get_settings()
    rel = str(path or "").replace("\\", "/").lstrip("/")
    if not rel:
        raise HTTPException(status_code=400, detail="path required")
    try:
        target = (settings.final_books_dir / rel).resolve()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid path")
    root = settings.final_books_dir.resolve()
    if not _is_within(target, root):
        raise HTTPException(status_code=400, detail="Path outside Books library")
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Book not found")
    if target.suffix.lower() not in _BOOK_EXTS:
        raise HTTPException(status_code=400, detail="Unsupported book file")

    filename = re.sub(r'[^A-Za-z0-9._ -]+', '_', target.name).replace('"', '')
    media_type = {
        ".epub": "application/epub+zip",
        ".pdf": "application/pdf",
        ".mobi": "application/x-mobipocket-ebook",
        ".azw": "application/vnd.amazon.ebook",
        ".azw3": "application/vnd.amazon.ebook",
        ".txt": "text/plain; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".htm": "text/html; charset=utf-8",
    }.get(target.suffix.lower(), "application/octet-stream")
    return FileResponse(
        path=str(target),
        filename=target.name,
        media_type=media_type,
        headers={
            "Content-Disposition": f'{disposition}; filename="{filename}"',
            "Cache-Control": "private, max-age=31536000, immutable",
        },
    )


@router.post("/activity")
async def books_record_activity(req: Request, claims: dict = Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    action = str(body.get("action") or "").strip().lower()
    if action != "device_download":
        raise HTTPException(status_code=400, detail="Unsupported book activity")
    rel = str(body.get("library_rel") or body.get("rel") or "").strip()
    target = _resolve_library_book(rel)
    root = get_settings().final_books_dir
    library_rel = str(target.relative_to(root))
    summary = book_activity.record(
        library_rel, str(body.get("title") or target.stem), action,
        claims.get("sub") or "unknown", claims.get("display_name") or "",
        target=str(body.get("target") or "This device"),
    )
    book_recommendations.record_signal(
        user_lists.owner_key(claims), "device_download",
        title=str(body.get("title") or target.stem),
    )
    return JSONResponse({"success": True, "activity": summary})


@router.delete("/library")
async def books_remove_from_library(
    library_rel: str = Query("", max_length=1200),
    claims: dict = Depends(require_auth),
):
    """Hide a shared cached book from the signed-in user's private library."""
    target = _resolve_library_book(library_rel)
    rel = str(target.relative_to(get_settings().final_books_dir))
    summary = book_activity.record(
        rel, target.stem, "library_remove",
        claims.get("sub") or "unknown", claims.get("display_name") or "",
        target="My library",
    )
    activity.log_event(
        user_lists.owner_key(claims), "books", "Removed from my library",
        target.stem, "info", {"library_rel": rel},
    )
    return JSONResponse({"success": True, "library_rel": rel, "activity": summary, "shared_file_kept": True})


@router.post("/send-to-kindle")
async def books_send_to_kindle(req: Request):
    claims = require_auth(req)
    jellyfin_id = claims.get("jellyfin_id") or ""
    if not jellyfin_id:
        raise HTTPException(status_code=400, detail="JWT missing jellyfin_id claim")

    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    if not kindle_service.is_configured():
        raise HTTPException(status_code=503, detail="Send to Kindle not configured by admin")

    linked_emails = kindle_store.get_emails(jellyfin_id)
    if not linked_emails:
        raise HTTPException(status_code=400, detail="Kindle not linked — set your address in Settings")

    requested_email = kindle_store.normalize_email((body.get("kindle_email") or "").strip())
    send_all = bool(body.get("send_all", False))
    if requested_email and requested_email not in linked_emails:
        raise HTTPException(status_code=400, detail="Kindle address is not linked to your account")
    targets = linked_emails if send_all else [requested_email or linked_emails[0]]

    temporary_download: tempfile.TemporaryDirectory | None = None
    raw_path = str(body.get("path") or "").strip()
    library_rel = str(body.get("library_rel") or "").strip()
    if raw_path:
        file_path = _resolve_path_in_roots(raw_path, claims)
    elif library_rel:
        file_path = _resolve_library_book(library_rel)
    elif str(body.get("source") or "").strip().lower() in {"oceanofpdf", "gutenberg"}:
        source = str(body.get("source") or "").strip().lower()
        if source == "oceanofpdf":
            url_raw, remote_title, extension = _ocean_download_fields(body)
        else:
            url_raw, remote_title, extension = _gutenberg_download_fields(body)
        temporary_download = tempfile.TemporaryDirectory(prefix="pimedia-kindle-")
        file_path = Path(temporary_download.name) / _safe_book_filename(remote_title, extension)
        try:
            if source == "oceanofpdf":
                await oceanofpdf.download_to(url_raw, extension, file_path, _MAX_BOOK_BYTES)
            else:
                await gutenberg.download_to(url_raw, file_path, _MAX_BOOK_BYTES)
        except Exception as e:
            temporary_download.cleanup()
            logger.warning("Direct Kindle fetch failed source=%s url=%s: %s", source, url_raw, e)
            raise HTTPException(status_code=502, detail=f"{('OceanofPDF' if source == 'oceanofpdf' else 'Project Gutenberg')} could not prepare this book for Kindle")
    else:
        raise HTTPException(status_code=400, detail="Choose a Books library file or a direct-download edition")

    title = str(body.get("title") or file_path.stem).strip()

    sent: list[str] = []
    failed: list[dict[str, str]] = []
    try:
        for kindle_email in targets:
            try:
                await kindle_service.send_book(kindle_email, file_path, title)
                sent.append(kindle_email)
            except kindle_service.KindleSendError as e:
                failed.append({"kindle_email": kindle_email, "error": str(e)})
    except kindle_service.KindleConfigError:
        raise HTTPException(status_code=503, detail="Send to Kindle not configured by admin")
    except Exception as e:
        logger.warning("Kindle send failed jellyfin_id=%s file=%s: %s", jellyfin_id, file_path.name, e)
        raise HTTPException(status_code=502, detail="Kindle send failed")
    finally:
        if temporary_download is not None:
            temporary_download.cleanup()
    if failed and not sent:
        raise HTTPException(status_code=400, detail=failed[0]["error"] or "Kindle send failed")
    if failed:
        logger.warning("Kindle partial send jellyfin_id=%s file=%s failures=%s", jellyfin_id, file_path.name, failed)
    activity.log_event(
        user_lists.owner_key(claims),
        "kindle",
        "Book sent to Kindle",
        f"{title} · {len(sent)} destination{'s' if len(sent) != 1 else ''}",
        "ok" if not failed else "warn",
    )
    if sent:
        book_recommendations.record_signal(
            user_lists.owner_key(claims), "kindle", title=title,
        )
        try:
            rel = library_rel or str(file_path.relative_to(get_settings().final_books_dir))
        except Exception:
            rel = ""
        if rel:
            book_activity.record(
                rel, title, "kindle", claims.get("sub") or "unknown", claims.get("display_name") or "",
                target=f"Kindle · {len(sent)} destination{'s' if len(sent) != 1 else ''}",
            )

    return JSONResponse({
        "success": not failed,
        "filename": file_path.name,
        "kindle_email": sent[0] if len(sent) == 1 else "",
        "kindle_emails": sent,
        "failed": failed,
    })


@router.post("/send-to-kobo")
async def books_send_to_kobo(req: Request):
    """Publish a local book file to one or more of the caller's paired Kobo
    receivers (Send2Ereader-style). The book is made available to the live
    Kobo browser session; it is NOT a permanent URL and expires on a TTL.

    Body: { path, title?, device_ids?: [..], send_all?: bool, kepubify?: bool }
    """
    from app.services.media import kobo_receiver
    from app.auth import kobo_store

    claims = require_auth(req)
    jellyfin_id = claims.get("jellyfin_id") or ""
    if not jellyfin_id:
        raise HTTPException(status_code=400, detail="JWT missing jellyfin_id claim")
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    file_path = _resolve_path_in_roots((body.get("path") or "").strip(), claims)
    title = (body.get("title") or file_path.stem).strip()

    devices = kobo_store.list_devices(jellyfin_id)
    if not devices:
        raise HTTPException(status_code=400, detail="No Kobo devices paired — pair one in Settings")
    requested_ids = [str(d) for d in (body.get("device_ids") or []) if d]
    send_all = bool(body.get("send_all", False))
    if send_all:
        targets = devices
        if bool(body.get("online_only", False)):
            targets = [d for d in targets if kobo_receiver.device_online(jellyfin_id, d["id"])]
    elif requested_ids:
        owned = {d["id"] for d in devices}
        bad = [d for d in requested_ids if d not in owned]
        if bad:
            raise HTTPException(status_code=400, detail="Unknown Kobo device")
        targets = [d for d in devices if d["id"] in requested_ids]
    else:
        targets = [devices[0]]
    if not targets:
        raise HTTPException(status_code=400, detail="No online Kobo receivers. Open the receiver page on your Kobo and try again.")

    delivered: list[dict[str, Any]] = []
    failed: list[dict[str, Any]] = []
    for dev in targets:
        want_kepubify = body.get("kepubify")
        if want_kepubify is None:
            want_kepubify = bool(dev.get("kepubify"))
        try:
            result = await kobo_receiver.publish_to_device(
                jellyfin_id, dev, file_path, title, kepubify=bool(want_kepubify),
            )
            state = result["state"]
            status = "Ready on Kobo receiver" if state == "ready" else "Waiting for receiver"
            kobo_store.record_transfer(jellyfin_id, dev["id"], status)
            delivered.append({"device_id": dev["id"], "label": dev.get("label") or "", "state": state})
        except Exception as e:
            logger.warning("Kobo publish failed jellyfin_id=%s dev=%s: %s", jellyfin_id, dev.get("id"), type(e).__name__)
            kobo_store.record_transfer(jellyfin_id, dev["id"], f"Failed: {type(e).__name__}")
            failed.append({"device_id": dev["id"], "label": dev.get("label") or "", "error": str(e), "state": "failed"})

    if failed and not delivered:
        raise HTTPException(status_code=400, detail=failed[0]["error"] or "Send to Kobo failed")
    activity.log_event(
        user_lists.owner_key(claims),
        "kobo",
        "Book sent to Kobo",
        f"{title} · {len(delivered)} device{'s' if len(delivered) != 1 else ''}",
        "ok" if not failed else "warn",
    )
    if delivered:
        book_recommendations.record_signal(
            user_lists.owner_key(claims), "kobo", title=title,
        )
        try:
            rel = str(file_path.relative_to(get_settings().final_books_dir))
        except Exception:
            rel = ""
        if rel:
            book_activity.record(
                rel, title, "kobo", claims.get("sub") or "unknown", claims.get("display_name") or "",
                target=f"Kobo · {len(delivered)} device{'s' if len(delivered) != 1 else ''}",
            )
    return JSONResponse({
        "success": not failed,
        "filename": file_path.name,
        "delivered": delivered,
        "failed": failed,
    })


@router.post("/send-to-kobo-friend")
async def books_send_to_kobo_friend(req: Request):
    """Create a one-time public Kobo delivery link for a book file.

    The sender must be authenticated, but the recipient does not need a Atrium
    account. A configured HTTPS KOBO_PUBLIC_BASE_URL is required so the link is
    usable outside the LAN.
    """
    from app.services.media import kobo_receiver

    claims = require_auth(req)
    jellyfin_id = claims.get("jellyfin_id") or ""
    if not jellyfin_id:
        raise HTTPException(status_code=400, detail="JWT missing jellyfin_id claim")
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    if not (get_settings().kobo_public_base_url or "").strip():
        raise HTTPException(status_code=409, detail="Remote Kobo delivery needs KOBO_PUBLIC_BASE_URL configured")

    file_path = _resolve_path_in_roots((body.get("path") or "").strip(), claims)
    title = (body.get("title") or file_path.stem).strip()
    try:
        friend = await kobo_receiver.publish_to_friend(
            jellyfin_id, file_path, title, kepubify=bool(body.get("kepubify", False)),
        )
    except kobo_receiver.KoboTransferTooLarge as e:
        raise HTTPException(status_code=413, detail=str(e))
    except kobo_receiver.KoboReceiverError as e:
        raise HTTPException(status_code=400, detail=str(e))

    # Build the public URL via the Kobo router helper to centralise URL
    # validation and avoid leaking local hostnames when public mode is enabled.
    from app.routers import kobo as kobo_router
    url = kobo_router._friend_url(friend)
    if not url:
        raise HTTPException(status_code=409, detail="KOBO_PUBLIC_BASE_URL must be a valid HTTPS URL")
    safe = {k: v for k, v in friend.items() if k != "token"}
    safe["url"] = url
    safe["instructions"] = (
        "On your Kobo, open More → Beta Features → Web Browser, open this link, "
        f"and tap Download. This link expires in {max(1, int(safe.get('expires_in', 0) / 60))} minutes."
    )
    activity.log_event(user_lists.owner_key(claims), "kobo", "Kobo friend link created", title, "ok")
    return JSONResponse({"success": True, "friend": safe})
