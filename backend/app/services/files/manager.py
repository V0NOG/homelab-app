"""
Path-safe file system manager.

Security guarantees:
- All paths resolved via Path.resolve() and checked against allowed roots
- No ../traversal possible
- Admins get all configured admin roots; users get only their own folder
- Forbidden characters rejected in new names
"""
import asyncio
import logging
import os
import re
import shutil
import time
from pathlib import Path
from typing import Any, Optional

from app.config import get_settings
from app.auth import user_preferences

logger = logging.getLogger("services.files")

_FORBIDDEN_IN_NAME = re.compile(r'[\/\\:\*\?"<>\|\x00-\x1F\x7F]')
_BLOCKED_NAMES = {".", "..", ".git", ".env", "passwd", "shadow"}

_DIR_SIZE_CACHE: dict[str, Any] = {}
_DIR_SIZE_TTL = 600


def shared_media_roots(*, include_media_root: bool = True) -> list[Path]:
    """Media folders every authenticated user can browse."""
    s = get_settings()
    roots = [s.final_movies_dir, s.final_tv_dir, s.final_music_dir, s.final_audiobooks_dir, s.final_books_dir]
    if include_media_root:
        roots.append(s.media_root_dir)
    return roots


def admin_roots() -> list[Path]:
    s = get_settings()
    return [*shared_media_roots(), s.staging_base_dir]


def user_root(username: str) -> Path:
    settings = get_settings()
    safe = re.sub(r'[^a-zA-Z0-9_\-.]', '_', username)[:64] or "unknown"
    return settings.user_media_root / safe


def allowed_roots(claims: dict) -> list[Path]:
    if claims.get("role") == "admin":
        return admin_roots()
    username = claims.get("sub") or "unknown"
    if getattr(get_settings(), "music_private_root", None):
        # A raw Files link must not bypass Navidrome's personal library scope.
        from app.auth.navidrome_store import get_credentials
        from app.services.music.personal_library import folder_for
        settings = get_settings()
        roots = [settings.final_movies_dir, settings.final_tv_dir, settings.final_audiobooks_dir, settings.final_books_dir, user_root(username)]
        credentials = get_credentials(claims.get("jellyfin_id") or "")
        if credentials:
            roots.append(folder_for(credentials[0]))
        return roots
    include_media_root = user_preferences.can_browse_media_root(username)
    return [*shared_media_roots(include_media_root=include_media_root), user_root(username)]


def validate_name(name: str) -> str:
    name = (name or "").strip()
    if not name:
        raise ValueError("Name cannot be empty")
    if len(name) > 255:
        raise ValueError("Name too long (max 255 chars)")
    if name in _BLOCKED_NAMES:
        raise ValueError(f"Name not allowed: {name!r}")
    if _FORBIDDEN_IN_NAME.search(name):
        raise ValueError("Name contains forbidden characters")
    if name.startswith("."):
        raise ValueError("Name cannot start with a dot")
    return name


def resolve_safe(roots: list[Path], rel: str) -> Path:
    """Resolve rel path against allowed roots. Prefers a root where the path exists."""
    rel = (rel or "").lstrip("/").replace("\\", "/")
    if not rel:
        raise ValueError("Path cannot be empty")
    matches: list[Path] = []
    for root in roots:
        candidate = (root / rel).resolve()
        root_r = root.resolve()
        if str(candidate).startswith(str(root_r) + os.sep) or candidate == root_r:
            matches.append(candidate)
    if not matches:
        raise ValueError(f"Path not accessible: {rel!r}")
    # Prefer the match where the path actually exists (handles same rel in multiple roots)
    for candidate in matches:
        if candidate.exists():
            return candidate
    return matches[0]  # Fall back to first structural match (e.g. for mkdir)


async def _dir_size_bytes(path: Path) -> Optional[int]:
    key = str(path)
    now = time.time()
    c = _DIR_SIZE_CACHE.get(key)
    if c and now - c["ts"] < _DIR_SIZE_TTL:
        return c["size"]
    try:
        proc = await asyncio.create_subprocess_exec(
            "du", "-sb", str(path),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL
        )
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=15)
        size = int(stdout.split()[0])
        _DIR_SIZE_CACHE[key] = {"size": size, "ts": now}
        return size
    except Exception:
        return None


async def list_dir(root: Path, rel: str = "") -> list[dict]:
    """List directory contents."""
    if rel:
        target = (root / rel.lstrip("/").replace("\\", "/")).resolve()
        root_r = root.resolve()
        if not (str(target) == str(root_r) or str(target).startswith(str(root_r) + os.sep)):
            raise ValueError(f"Path not accessible: {rel!r}")
    else:
        target = root.resolve()

    if not target.is_dir():
        raise ValueError(f"Not a directory: {rel or '/'!r}")

    items = []
    for p in sorted(target.iterdir()):
        try:
            stat = p.stat()
            is_dir = p.is_dir()
            # Directory size used to shell out to `du -sb` for every folder.
            # On /mnt/media that can walk large NAS trees before the page can
            # render. Keep directory listings fast and only report file sizes.
            size = None if is_dir else stat.st_size
            items.append({
                "name": p.name,
                "rel": str(p.relative_to(root.resolve())),
                "is_dir": is_dir,
                "size": size,
                "mtime": stat.st_mtime,
            })
        except Exception:
            continue
    return items


def _reject_root(roots: list[Path], p: Path) -> None:
    if any(p == root.resolve() for root in roots):
        raise ValueError("A top-level folder cannot be renamed or deleted")


def rename(roots: list[Path], rel: str, new_name: str) -> str:
    """Rename a file/directory. Returns new relative path."""
    new_name = validate_name(new_name)
    p = resolve_safe(roots, rel)
    _reject_root(roots, p)
    if not p.exists():
        raise FileNotFoundError(f"Not found: {rel!r}")
    dest = p.parent / new_name
    if dest.exists():
        raise FileExistsError(f"Already exists: {new_name!r}")
    p.rename(dest)
    # Find which root it belongs to
    for root in roots:
        try:
            return str(dest.relative_to(root.resolve()))
        except ValueError:
            continue
    return new_name


def delete(roots: list[Path], rel: str) -> Path:
    p = resolve_safe(roots, rel)
    _reject_root(roots, p)
    if not p.exists():
        raise FileNotFoundError(f"Not found: {rel!r}")
    if p.is_dir():
        shutil.rmtree(str(p))
    else:
        p.unlink()
    logger.info("Deleted: %s", p)
    return p


def mkdir(roots: list[Path], rel: str, name: str) -> str:
    """Create a new directory. Returns new relative path."""
    name = validate_name(name)
    parent = resolve_safe(roots, rel) if rel else roots[0].resolve()
    if not parent.is_dir():
        raise ValueError(f"Parent is not a directory: {rel!r}")
    new_dir = parent / name
    new_dir.mkdir(exist_ok=True)
    for root in roots:
        try:
            return str(new_dir.relative_to(root.resolve()))
        except ValueError:
            continue
    return name


def search(roots: list[Path], query: str, max_results: int = 100, include=None) -> list[dict]:
    q = (query or "").strip().lower()
    if not q:
        return []
    results: list[dict] = []
    for root in roots:
        if not root.exists():
            continue
        for p in root.rglob("*"):
            if q in p.name.lower() and (include is None or include(p)):
                try:
                    results.append({
                        "name": p.name,
                        "rel": str(p.relative_to(root)),
                        "is_dir": p.is_dir(),
                        "size": p.stat().st_size if p.is_file() else None,
                        "root": str(root),
                    })
                except Exception:
                    pass
            if len(results) >= max_results:
                return results
    return results
