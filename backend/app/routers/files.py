"""
/api/v1/files/*

GET    /list?root=<name>&path=<rel>   — list directory
GET    /search?q=<query>              — search filenames
GET    /download?path=<rel>           — download file
POST   /upload                        — upload file (multipart)
POST   /rename                        — rename file/directory
DELETE /delete                        — delete file/directory
POST   /mkdir                         — create directory
"""
import asyncio
import logging
import re
import shutil
from pathlib import Path
from urllib.parse import quote as _urlquote

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse

from app.auth.deps import require_auth
from app.auth.jwt import verify_token
from app.auth import user_preferences
from app.config import get_settings
from app.services import events
from app.services.files import manager as fm

logger = logging.getLogger("routers.files")
router = APIRouter()


def _require_file_auth(req: Request) -> dict:
    try:
        return require_auth(req)
    except HTTPException as e:
        if e.status_code != 401:
            raise
    token = (req.cookies.get("hl_file_token") or "").strip()
    claims = verify_token(token) if token else None
    if not claims:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return claims


def _exact_body_path(body: dict, key: str = "path") -> str:
    value = body.get(key)
    if value is None:
        return ""
    return str(value).replace("\\", "/").lstrip("/")


def _get_roots(req: Request) -> list:
    claims = require_auth(req)
    return fm.allowed_roots(claims)


def _named_roots(claims: dict) -> dict[str, Path]:
    """Return named roots the user can access. All users see the shared
    media folders; only admins see the torrent staging area. Non-admins
    also get a private my-files root under user_media_root."""
    s = get_settings()
    include_media_root = user_preferences.can_browse_media_root(
        claims.get("sub") or "unknown",
        is_admin=claims.get("role") == "admin",
    )
    shared = {
        "movies":     s.final_movies_dir,
        "tv":         s.final_tv_dir,
        "music":      s.final_music_dir,
        "audiobooks": s.final_audiobooks_dir,
        "books":      s.final_books_dir,
    }
    if include_media_root:
        shared = {"media": s.media_root_dir, **shared}
    if claims.get("role") == "admin":
        return {**shared, "downloads": s.staging_base_dir}
    username = claims.get("sub") or "unknown"
    safe = re.sub(r'[^a-zA-Z0-9_\-.]', '_', username)[:64] or "unknown"
    return {**shared, "my-files": s.user_media_root / safe}


def _selected_roots(claims: dict, root: str = "") -> list[Path]:
    named = _named_roots(claims)
    if root and root in named:
        return [named[root]]
    return fm.allowed_roots(claims)


@router.get("/roots")
async def list_roots(req: Request):
    """List available named roots for the current user."""
    claims = require_auth(req)
    named = _named_roots(claims)
    return JSONResponse({
        "roots": [
            {"name": k, "path": str(v), "exists": v.exists()}
            for k, v in named.items()
        ]
    })


@router.get("/list")
async def list_files(req: Request, path: str = "", root: str = ""):
    claims = require_auth(req)
    named = _named_roots(claims)
    if root and root in named:
        chosen = named[root]
    else:
        chosen = next(iter(named.values()))
        root = next(iter(named.keys()))
    try:
        items = await fm.list_dir(chosen, path)
        return JSONResponse({
            "path": path or "/",
            "root": root,
            "root_path": str(chosen),
            "items": items,
        })
    except (ValueError, PermissionError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/search")
async def search_files(req: Request, q: str = "", limit: int = 100):
    roots = _get_roots(req)
    if not q.strip():
        raise HTTPException(status_code=400, detail="q is required")
    results = fm.search(roots, q.strip(), max_results=min(limit, 200))
    return JSONResponse({"results": results, "total": len(results)})


@router.get("/download")
async def download_file(req: Request, path: str = "", root: str = ""):
    claims = _require_file_auth(req)
    roots = _selected_roots(claims, root)
    if not path.strip():
        raise HTTPException(status_code=400, detail="path required")
    try:
        target = fm.resolve_safe(roots, path)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not target.exists():
        raise HTTPException(status_code=404, detail="File not found")
    if not target.is_file():
        raise HTTPException(status_code=400, detail="Path is a directory")
    encoded_name = _urlquote(target.name, safe='')
    return FileResponse(
        path=str(target),
        filename=target.name,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"},
    )


@router.post("/upload")
async def upload_file(req: Request, path: str = Form(""), file: UploadFile = File(...)):
    claims = require_auth(req)
    root_name = (req.query_params.get("root") or "").strip()
    roots = _selected_roots(claims, root_name)

    if path.strip():
        try:
            target_dir = fm.resolve_safe(roots, path)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        if not target_dir.is_dir():
            raise HTTPException(status_code=400, detail="Target path is not a directory")
    else:
        target_dir = roots[0].resolve()

    try:
        safe_name = fm.validate_name(file.filename or "upload")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    dest = target_dir / safe_name

    settings = get_settings()
    du = shutil.disk_usage(str(target_dir))
    min_free = settings.min_free_gb * 1_000_000_000
    if du.free < min_free:
        raise HTTPException(status_code=507, detail=f"Insufficient storage (< {settings.min_free_gb} GB free)")

    content = await file.read()

    if (du.free - len(content)) < min_free:
        raise HTTPException(status_code=507, detail="Not enough space for this file")

    def _write(data: bytes) -> None:
        dest.write_bytes(data)

    try:
        await asyncio.to_thread(_write, content)
    except Exception as e:
        logger.error("Upload write failed %s: %s", dest, e)
        raise HTTPException(status_code=500, detail="Failed to write file")

    logger.info("Uploaded %s (%d bytes) → %s", safe_name, len(content), target_dir)

    for root in roots:
        try:
            rel = str(dest.relative_to(root.resolve()))
            events.publish("files.changed", {"root": root_name, "path": rel, "action": "upload"})
            return JSONResponse({"success": True, "path": rel, "name": safe_name, "size": len(content)})
        except ValueError:
            continue
    events.publish("files.changed", {"root": root_name, "path": safe_name, "action": "upload"})
    return JSONResponse({"success": True, "name": safe_name, "size": len(content)})


@router.post("/rename")
async def rename_file(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    roots = _selected_roots(claims, (body.get("root") or "").strip())
    path = _exact_body_path(body)
    new_name = (body.get("new_name") or "").strip()
    if not path.strip() or not new_name:
        raise HTTPException(status_code=400, detail="path and new_name required")
    try:
        new_rel = fm.rename(roots, path, new_name)
        logger.info("Renamed %s -> %s", path, new_rel)
        events.publish("files.changed", {"root": (body.get("root") or "").strip(), "path": new_rel, "old_path": path, "action": "rename"})
        return JSONResponse({"success": True, "new_path": new_rel})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except (FileNotFoundError, FileExistsError) as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.delete("/delete")
async def delete_file(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    roots = _selected_roots(claims, (body.get("root") or "").strip())
    path = _exact_body_path(body)
    if not path.strip():
        raise HTTPException(status_code=400, detail="path required")
    try:
        fm.delete(roots, path)
        logger.info("Deleted %s", path)
        events.publish("files.changed", {"root": (body.get("root") or "").strip(), "path": path, "action": "delete"})
        return JSONResponse({"success": True})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/mkdir")
async def make_dir(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    roots = _selected_roots(claims, (body.get("root") or "").strip())
    path = _exact_body_path(body)
    name = (body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="name required")
    try:
        new_rel = fm.mkdir(roots, path, name)
        events.publish("files.changed", {"root": (body.get("root") or "").strip(), "path": new_rel, "action": "mkdir"})
        return JSONResponse({"success": True, "path": new_rel})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
