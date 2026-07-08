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
import base64
import hashlib
import html
import hmac
import json
import logging
import mimetypes
import os
import re
import shutil
import time
from pathlib import Path
from urllib.parse import quote as _urlquote

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse

from app.auth.deps import require_auth
from app.auth.jwt import verify_token
from app.auth import user_preferences
from app.config import get_settings
from app.services import events
from app.services.files import manager as fm

logger = logging.getLogger("routers.files")
router = APIRouter()


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode((data or "") + padding)


def _download_secret() -> bytes:
    settings = get_settings()
    secret = settings.jwt_secret or settings.torrent_api_key
    if not secret:
        raise HTTPException(status_code=500, detail="Download signing is not configured")
    return secret.encode("utf-8")


def _sign_download_payload(payload: dict) -> str:
    body = _b64url(json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    sig = hmac.new(_download_secret(), body.encode("ascii"), hashlib.sha256).digest()
    return f"{body}.{_b64url(sig)}"


def _verify_download_token(token: str) -> dict:
    try:
        body, sig = (token or "").split(".", 1)
        expected = _b64url(hmac.new(_download_secret(), body.encode("ascii"), hashlib.sha256).digest())
        if not hmac.compare_digest(sig, expected):
            raise ValueError("bad signature")
        payload = json.loads(_b64url_decode(body))
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid download link")
    if float(payload.get("exp") or 0) < time.time():
        raise HTTPException(status_code=401, detail="Download link expired")
    return payload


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


def _download_target(claims: dict, path: str, root: str = "") -> Path:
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
    return target


def _download_response(claims: dict, path: str, root: str = ""):
    target = _download_target(claims, path, root)
    return _file_response(target, disposition="attachment")


def _browser_video_cache_dir() -> Path:
    settings = get_settings()
    candidates = [
        settings.media_root_dir / ".pimedia-cache" / "browser_video",
        settings.app_user_data_dir / "cache" / "browser_video",
    ]
    seen: set[str] = set()
    for cache_dir in candidates:
        key = str(cache_dir)
        if key in seen:
            continue
        seen.add(key)
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
            probe = cache_dir / ".write-test"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink(missing_ok=True)
            return cache_dir
        except Exception as e:
            logger.warning("browser video cache %s is not writable: %s", cache_dir, e)
    raise HTTPException(status_code=507, detail="No writable cache folder is available for browser video copies")


def _cleanup_browser_video_tmp(cache_dir: Path) -> None:
    now = time.time()
    for tmp in cache_dir.glob("*.tmp.mp4"):
        try:
            if now - tmp.stat().st_mtime > 3600:
                tmp.unlink(missing_ok=True)
        except OSError:
            continue


def _ensure_browser_video_space(cache_dir: Path, target: Path) -> None:
    try:
        source_size = target.stat().st_size
        free = shutil.disk_usage(cache_dir).free
    except OSError:
        return
    mib = 1024 * 1024
    required = min(max(int(source_size * 1.1), 768 * mib), 8 * 1024 * mib)
    if free < required:
        raise HTTPException(
            status_code=507,
            detail=(
                "PiMedia does not have enough cache space to create an in-app MP4 copy. "
                f"Free {free // mib} MB, need about {required // mib} MB."
            ),
        )


def _browser_video_cache_path(target: Path) -> Path:
    try:
        stat = target.stat()
        raw = f"{target.resolve()}:{stat.st_size}:{stat.st_mtime_ns}"
    except Exception:
        raw = str(target)
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]
    cache_dir = _browser_video_cache_dir()
    return cache_dir / f"{digest}.mp4"


async def _ensure_browser_video(target: Path) -> Path:
    out = _browser_video_cache_path(target)
    if out.exists() and out.stat().st_size > 4096:
        return out
    _cleanup_browser_video_tmp(out.parent)
    _ensure_browser_video_space(out.parent, target)
    tmp = out.with_suffix(".tmp.mp4")
    tmp.unlink(missing_ok=True)
    proc = await asyncio.create_subprocess_exec(
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(target),
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "22",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-movflags",
        "+faststart",
        str(tmp),
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    _, stderr = await proc.communicate()
    if proc.returncode != 0 or not tmp.exists() or tmp.stat().st_size < 4096:
        tmp.unlink(missing_ok=True)
        message = (stderr or b"").decode("utf-8", "ignore").strip()[-500:] or "ffmpeg could not create a browser-compatible copy"
        status = 507 if "No space left on device" in message else 500
        raise HTTPException(status_code=status, detail=message)
    os.replace(tmp, out)
    return out


async def _probe_browser_video(target: Path) -> dict:
    try:
        proc = await asyncio.create_subprocess_exec(
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=codec_name,codec_type,pix_fmt",
            "-of",
            "json",
            str(target),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=20)
    except Exception:
        return {"browser_playable": False}
    if proc.returncode != 0:
        return {"browser_playable": False}
    try:
        data = json.loads(stdout.decode("utf-8", "ignore") or "{}")
    except Exception:
        return {"browser_playable": False}
    streams = data.get("streams") if isinstance(data, dict) else []
    video = next((s for s in streams if s.get("codec_type") == "video"), {})
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    suffix = target.suffix.lower()
    video_codec = str(video.get("codec_name") or "").lower()
    pix_fmt = str(video.get("pix_fmt") or "").lower()
    audio_codecs = {str(s.get("codec_name") or "").lower() for s in audio}
    mp4_video_ok = suffix in {".mp4", ".m4v", ".mov"} and video_codec == "h264" and pix_fmt in {"yuv420p", "yuvj420p", ""}
    mp4_audio_ok = not audio_codecs or audio_codecs.issubset({"aac", "mp3"})
    webm_ok = suffix == ".webm" and video_codec in {"vp8", "vp9", "av1"} and (not audio_codecs or audio_codecs.issubset({"opus", "vorbis"}))
    return {
        "browser_playable": bool((mp4_video_ok and mp4_audio_ok) or webm_ok),
        "video_codec": video_codec,
        "audio_codecs": sorted(audio_codecs),
        "pix_fmt": pix_fmt,
    }


def _file_response(target: Path, *, disposition: str = "attachment"):
    encoded_name = _urlquote(target.name, safe='')
    ascii_name = re.sub(r'[^A-Za-z0-9._ -]+', '_', target.name).replace('"', '')
    media_type = "application/octet-stream"
    if disposition == "inline":
        media_type = mimetypes.guess_type(target.name)[0] or media_type
    return FileResponse(
        path=str(target),
        filename=target.name,
        media_type=media_type,
        headers={
            "Content-Disposition": f'{disposition}; filename="{ascii_name}"; filename*=UTF-8\'\'{encoded_name}',
            "X-Download-Filename": encoded_name,
        },
    )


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


@router.post("/download-link")
async def create_download_link(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    path = _exact_body_path(body)
    root = str((body or {}).get("root") or "").strip()
    _download_response(claims, path, root)
    payload = {
        "sub": claims.get("sub") or "unknown",
        "role": claims.get("role") or "",
        "path": path,
        "root": root,
        "exp": time.time() + 600,
    }
    token = _sign_download_payload(payload)
    filename = path.split("/")[-1] or "download"
    filename_url = _urlquote(filename, safe='')
    return JSONResponse({
        "url": f"/api/v1/files/download-file/{token}/{filename_url}",
        "direct_url": f"/api/v1/files/download-file/{token}/{filename_url}",
        "legacy_url": f"/api/v1/files/download-token/{token}",
        "open_url": f"/api/v1/files/open-file/{token}/{filename_url}",
        "page_url": f"/api/v1/files/download-page/{token}/{filename_url}",
        "expires_in": 600,
        "filename": filename,
    })


@router.post("/browser-video-link")
async def create_browser_video_link(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    path = _exact_body_path(body)
    root = str((body or {}).get("root") or "").strip()
    target = _download_target(claims, path, root)
    if not (mimetypes.guess_type(target.name)[0] or "").startswith("video/") and target.suffix.lower() not in {".mkv", ".avi", ".wmv", ".mp4", ".m4v", ".mov", ".webm", ".ts", ".m2ts"}:
        raise HTTPException(status_code=400, detail="Path is not a supported video file")
    probe = await _probe_browser_video(target)
    direct = bool(probe.get("browser_playable"))
    payload = {
        "sub": claims.get("sub") or "unknown",
        "role": claims.get("role") or "",
        "path": path,
        "root": root,
        "browser_video": True,
        "browser_video_direct": direct,
        "exp": time.time() + 21600,
    }
    token = _sign_download_payload(payload)
    filename = target.name if direct else target.with_suffix(".browser.mp4").name
    filename = re.sub(r'[^A-Za-z0-9._ -]+', '_', filename).replace('"', '')
    filename_url = _urlquote(filename, safe='')
    content_type = mimetypes.guess_type(target.name)[0] if direct else "video/mp4"
    return JSONResponse({
        "url": f"/api/v1/files/browser-video/{token}/{filename_url}",
        "direct_url": f"/api/v1/files/browser-video/{token}/{filename_url}",
        "filename": filename,
        "content_type": content_type or "video/mp4",
        "already_playable": direct,
        "probe": probe,
        "expires_in": 21600,
    })


@router.get("/browser-video/{token}/{filename:path}")
async def browser_video_token_named(token: str, filename: str = ""):
    payload = _verify_download_token(token)
    if not payload.get("browser_video"):
        raise HTTPException(status_code=401, detail="Invalid browser video link")
    claims = {
        "sub": payload.get("sub") or "unknown",
        "role": payload.get("role") or "",
    }
    target = _download_target(claims, str(payload.get("path") or ""), str(payload.get("root") or ""))
    if payload.get("browser_video_direct"):
        media_type = mimetypes.guess_type(target.name)[0] or "video/mp4"
        return FileResponse(
            path=str(target),
            filename=filename or target.name,
            media_type=media_type,
            headers={
                "Content-Disposition": f'inline; filename="{re.sub(r"[^A-Za-z0-9._ -]+", "_", filename or target.name).replace(chr(34), "")}"',
                "Cache-Control": "private, max-age=21600",
            },
        )
    browser_copy = await _ensure_browser_video(target)
    return FileResponse(
        path=str(browser_copy),
        filename=filename or target.with_suffix(".browser.mp4").name,
        media_type="video/mp4",
        headers={
            "Content-Disposition": f'inline; filename="{re.sub(r"[^A-Za-z0-9._ -]+", "_", filename or target.with_suffix(".browser.mp4").name).replace(chr(34), "")}"',
            "Cache-Control": "private, max-age=31536000, immutable",
        },
    )


@router.get("/download-page/{token}/{filename:path}")
async def download_file_page_named(token: str, filename: str = ""):
    return await _download_file_page(token)


@router.get("/download-page/{token:path}")
async def download_file_page(token: str):
    return await _download_file_page(token)


async def _download_file_page(token: str):
    payload = _verify_download_token(token)
    claims = {
        "sub": payload.get("sub") or "unknown",
        "role": payload.get("role") or "",
    }
    target = _download_target(claims, str(payload.get("path") or ""), str(payload.get("root") or ""))
    filename_url = _urlquote(target.name, safe='')
    direct_url = f"/api/v1/files/download-file/{token}/{filename_url}"
    open_url = f"/api/v1/files/open-file/{token}/{filename_url}"
    filename = html.escape(target.name)
    direct_attr = html.escape(direct_url, quote=True)
    open_attr = html.escape(open_url, quote=True)
    size_gb = target.stat().st_size / (1024 * 1024 * 1024)
    size = f"{size_gb:.2f} GB" if size_gb >= 1 else f"{target.stat().st_size / (1024 * 1024):.1f} MB"
    return HTMLResponse(
        f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="color-scheme" content="dark light" />
  <title>Download Ready</title>
  <style>
    :root {{ color-scheme: dark light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }}
    body {{ min-height: 100vh; margin: 0; display: grid; place-items: center; background: #080b12; color: #f7f8fb; }}
    main {{ width: min(520px, calc(100vw - 32px)); padding: 28px 0; }}
    h1 {{ margin: 0 0 10px; font-size: 28px; line-height: 1.08; letter-spacing: 0; }}
    p {{ margin: 0 0 18px; color: #aeb7c8; line-height: 1.45; overflow-wrap: anywhere; }}
    .file {{ padding: 14px 16px; border: 1px solid rgba(255,255,255,.12); border-radius: 12px; background: rgba(255,255,255,.06); }}
    .meta {{ margin-top: 8px; font-size: 14px; color: #8d98aa; }}
    .actions {{ display: grid; gap: 10px; margin-top: 18px; }}
    a {{ display: flex; min-height: 48px; align-items: center; justify-content: center; border-radius: 12px; text-decoration: none; font-weight: 750; }}
    .primary {{ background: #f7f8fb; color: #080b12; }}
    .secondary {{ color: #f7f8fb; border: 1px solid rgba(255,255,255,.18); background: rgba(255,255,255,.07); }}
    @media (prefers-color-scheme: light) {{
      body {{ background: #f2f4f8; color: #111827; }}
      p {{ color: #4b5565; }}
      .file {{ background: #fff; border-color: rgba(17,24,39,.12); }}
      .meta {{ color: #6b7280; }}
      .primary {{ background: #111827; color: #fff; }}
      .secondary {{ color: #111827; border-color: rgba(17,24,39,.14); background: #fff; }}
    }}
  </style>
</head>
<body>
  <main>
    <h1>Download ready</h1>
    <p>Tap the button below. On iPhone, the file may appear in Safari Downloads or Files instead of as a PiMedia notification.</p>
    <section class="file">
      <strong>{filename}</strong>
      <div class="meta">{html.escape(size)} · link expires in 10 minutes</div>
    </section>
    <nav class="actions" aria-label="Download actions">
      <a class="primary" href="{direct_attr}" download="{filename}">Download file</a>
      <a class="secondary" href="{open_attr}" target="_blank" rel="noopener">Open/stream file</a>
      <a class="secondary" href="{direct_attr}" target="_blank" rel="noopener">Open direct download</a>
    </nav>
  </main>
</body>
</html>""",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/download-file/{token}/{filename:path}")
async def download_file_token_named(token: str, filename: str = ""):
    return await download_file_token(token)


@router.get("/open-file/{token}/{filename:path}")
async def open_file_token_named(token: str, filename: str = ""):
    payload = _verify_download_token(token)
    claims = {
        "sub": payload.get("sub") or "unknown",
        "role": payload.get("role") or "",
    }
    target = _download_target(claims, str(payload.get("path") or ""), str(payload.get("root") or ""))
    return _file_response(target, disposition="inline")


@router.get("/download-token/{token:path}")
async def download_file_token(token: str):
    payload = _verify_download_token(token)
    claims = {
        "sub": payload.get("sub") or "unknown",
        "role": payload.get("role") or "",
    }
    return _download_response(claims, str(payload.get("path") or ""), str(payload.get("root") or ""))


@router.get("/download")
async def download_file(req: Request, path: str = "", root: str = ""):
    claims = _require_file_auth(req)
    return _download_response(claims, path, root)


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
