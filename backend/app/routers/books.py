"""
Books router — OceanofPDF search + direct download, plus PirateBay ebooks
via the torrent flow.
"""
import logging
import re
from dataclasses import asdict
from pathlib import Path
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from app.auth.deps import require_auth
from app.config import get_settings
from app.services import kindle as kindle_service
from app.auth import kindle_store, reading_destinations
from app.services.books import oceanofpdf
from app.services.files import manager as fm

logger = logging.getLogger("routers.books")
router = APIRouter()

_BOOK_EXTS = {".epub", ".pdf", ".mobi", ".azw3", ".txt", ".html", ".htm"}
_FORBIDDEN_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_MAX_BOOK_BYTES = 250 * 1024 * 1024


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


@router.get("/search")
async def books_search(
    q: str = Query("", max_length=200),
    limit: int = Query(25, ge=1, le=100),
    source: str = Query("oceanofpdf"),
    _user=Depends(require_auth),
):
    q = q.strip()
    if not q:
        raise HTTPException(status_code=400, detail="Query required")
    source = (source or "oceanofpdf").strip().lower()
    if source == "oceanofpdf":
        results = await oceanofpdf.search(q, limit=limit)
    else:
        raise HTTPException(status_code=400, detail=f"Unknown book source: {source}")
    return {
        "results": [asdict(r) for r in results],
        "count": len(results),
        "query": q,
        "source": source,
    }


@router.post("/download")
async def books_download(req: Request, _user=Depends(require_auth)):
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    source = (body.get("source") or "").strip().lower()
    if source != "oceanofpdf":
        raise HTTPException(status_code=400, detail="Unsupported download source")

    url_raw = (body.get("download_url") or "").strip()
    if not url_raw:
        raise HTTPException(status_code=400, detail="download_url required")
    parsed = urlparse(url_raw)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host != "oceanofpdf.com" or "/authors/" not in parsed.path:
        raise HTTPException(status_code=400, detail="Unsupported OceanofPDF page")

    title = (body.get("title") or "book").strip()
    extension = (body.get("extension") or "pdf").strip().lower().lstrip(".") or "pdf"
    if extension not in {"pdf", "epub", "mobi"}:
        extension = "pdf"
    filename = _safe_book_filename(title, extension)

    settings = get_settings()
    dest_dir = settings.final_books_dir
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = _allocate_dest(dest_dir, filename)

    try:
        size, _ = await oceanofpdf.download_to(url_raw, extension, dest, _MAX_BOOK_BYTES)
    except Exception as e:
        try:
            dest.with_suffix(dest.suffix + ".part").unlink(missing_ok=True)
        except Exception:
            pass
        logger.warning("OceanofPDF download failed url=%s: %s", url_raw, e)
        raise HTTPException(status_code=502, detail="OceanofPDF download failed")

    try:
        dest.chmod(0o644)
    except Exception:
        pass

    return JSONResponse({
        "success": True,
        "path": str(dest),
        "filename": dest.name,
        "size": size,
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

    file_path = _resolve_path_in_roots((body.get("path") or "").strip(), claims)
    title = (body.get("title") or file_path.stem).strip()
    requested_email = kindle_store.normalize_email((body.get("kindle_email") or "").strip())
    send_all = bool(body.get("send_all", False))
    if requested_email and requested_email not in linked_emails:
        raise HTTPException(status_code=400, detail="Kindle address is not linked to your account")
    targets = linked_emails if send_all else [requested_email or linked_emails[0]]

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
    if failed and not sent:
        raise HTTPException(status_code=400, detail=failed[0]["error"] or "Kindle send failed")
    if failed:
        logger.warning("Kindle partial send jellyfin_id=%s file=%s failures=%s", jellyfin_id, file_path.name, failed)

    return JSONResponse({
        "success": not failed,
        "filename": file_path.name,
        "kindle_email": sent[0] if len(sent) == 1 else "",
        "kindle_emails": sent,
        "failed": failed,
    })


@router.post("/send-to-device")
async def books_send_to_device(req: Request):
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
    dest_id = (body.get("destination_id") or "").strip()
    send_all = bool(body.get("send_all", False))
    destinations = reading_destinations.list_destinations(jellyfin_id, include_disabled=False)
    if not destinations:
        raise HTTPException(status_code=400, detail="No reading destinations configured")
    targets = destinations if send_all else [reading_destinations.get_destination(jellyfin_id, dest_id) if dest_id else destinations[0]]
    targets = [t for t in targets if t and t.get("enabled", True)]
    if not targets:
        raise HTTPException(status_code=400, detail="Selected destination is not available")

    delivered: list[dict[str, str]] = []
    failed: list[dict[str, str]] = []
    for dest in targets:
        platform = dest.get("platform")
        method = dest.get("delivery_method")
        try:
            if platform == "kindle":
                if not kindle_service.is_configured():
                    raise kindle_service.KindleConfigError("Send to Kindle not configured by admin")
                await kindle_service.send_book(dest.get("destination_address") or "", file_path, title)
                reading_destinations.record_delivery(jellyfin_id, dest["id"], "Delivered")
                delivered.append({"destination_id": dest["id"], "platform": "kindle", "label": dest.get("label") or ""})
            elif platform == "kobo" and method == "dropbox":
                from app.services.media import kobo_delivery
                await kobo_delivery.upload(jellyfin_id, dest, file_path, title)
                reading_destinations.record_delivery(jellyfin_id, dest["id"], "Uploaded to Dropbox for Kobo")
                delivered.append({"destination_id": dest["id"], "platform": "kobo", "label": dest.get("label") or "", "delivery_method": "dropbox"})
            elif platform == "kobo" and method == "manual":
                # Explicit, clearly-labelled fallback — NOT presented as "Send to Kobo".
                reading_destinations.record_delivery(jellyfin_id, dest["id"], "Ready for manual download")
                delivered.append({
                    "destination_id": dest["id"], "platform": "kobo", "label": dest.get("label") or "",
                    "delivery_method": "manual", "download_path": str(file_path),
                })
            else:
                raise ValueError("Unsupported destination method")
        except Exception as e:
            reconnect = bool(getattr(e, "__class__", None) and e.__class__.__name__ in ("KoboCredentialsExpired", "KoboNotConnected"))
            reading_destinations.record_delivery(jellyfin_id, dest.get("id") or "", f"Failed: {type(e).__name__}")
            failed.append({"destination_id": dest.get("id") or "", "platform": platform or "", "error": str(e), "reconnect": reconnect})
    if failed and not delivered:
        raise HTTPException(status_code=400, detail=failed[0]["error"] or "Delivery failed")
    return JSONResponse({
        "success": not failed,
        "filename": file_path.name,
        "delivered": delivered,
        "failed": failed,
    })
