"""Publish confirmed recordings into separately configured Navidrome libraries."""
import errno
import hashlib
import os
import re
import shutil
import tempfile
from pathlib import Path

from app.config import get_settings


def enabled() -> bool:
    return bool(getattr(get_settings(), "music_private_root", None))


def folder_name(username: str) -> str:
    username = (username or "").strip().lower()
    if not re.fullmatch(r"[A-Za-z0-9._@+\-]{3,64}", username):
        raise ValueError("Invalid personal music username")
    if re.fullmatch(r"[a-z0-9][a-z0-9_.-]{2,63}", username):
        return username
    return "user-" + hashlib.sha256(username.encode()).hexdigest()[:24]


def folder_for(username: str) -> Path:
    root = getattr(get_settings(), "music_private_root", None)
    if not root:
        raise ValueError("Link a personal Navidrome account before importing music")
    root = root.resolve()
    destination = root / folder_name(username)
    if destination.resolve() != destination:
        raise ValueError("Invalid personal music folder")
    return destination


def share_identical_audio(path: Path) -> Path:
    """Reuse byte-identical private files, including copies from legacy migration.

    Keep every library pathname; atomically replace only redundant storage.
    Legacy files outside the private root are never changed.
    """
    root = get_settings().music_private_root.resolve()
    path = path.resolve(strict=True)

    def revision(file):
        info = file.stat()
        return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns

    def digest(file):
        with file.open('rb') as source:
            return hashlib.file_digest(source, 'sha256').digest()

    before = revision(path)
    matches = []
    checksum = None
    for peer in sorted(root.rglob('*')):
        if (peer.is_symlink() or not peer.is_file() or peer.suffix.lower() != path.suffix.lower()
                or any(part.startswith('.') for part in peer.relative_to(root).parts)):
            continue
        state = revision(peer)
        if state[2] != before[2]:
            continue
        if state[:2] != before[:2]:
            checksum = checksum or digest(path)
            if digest(peer) != checksum or revision(peer) != state:
                continue
        matches.append((peer, state))
    if revision(path) != before:
        raise OSError('Music file changed while checking shared storage')
    if not matches:
        return path
    # All replacements remain on the private library filesystem.
    canonical, original = matches[0]
    for peer, state in matches[1:]:
        if state[:2] == original[:2] or state[0] != original[0]:
            continue
        with tempfile.TemporaryDirectory(prefix='.atrium-share-', dir=peer.parent) as temporary:
            linked = Path(temporary) / peer.name
            os.link(canonical, linked)
            if revision(canonical) != original or revision(peer) != state:
                raise OSError('Music file changed before sharing storage')
            os.replace(linked, peer)
    return canonical


def publish(path: Path, folder: Path, title: str = "", artist: str = "", *, copy_on_exdev: bool = True) -> Path:
    """Publish the whole file atomically; reuse the same bytes on one device."""
    path = path.resolve(strict=True)
    settings = get_settings()
    roots = [settings.final_music_dir, settings.user_media_root, settings.musicreq_base_dir, settings.music_private_root]
    if not any(root and path.is_relative_to(root.resolve()) for root in roots):
        raise ValueError("Music asset is outside the library and import folders")
    name = " - ".join(part.strip() for part in (artist, title) if part and part.strip()) or path.stem
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', " ", name).strip(" .")[:128] or "Track"
    folder.mkdir(parents=True, exist_ok=True)
    index = 1
    while True:
        suffix = "" if index == 1 else f" ({index})"
        target = folder / f"{name}{suffix}{path.suffix.lower()}"
        if target.exists() and not target.is_symlink() and target.samefile(path):
            return target
        try:
            os.link(path, target)
            return target
        except FileExistsError:
            index += 1
        except OSError as exc:
            if exc.errno != errno.EXDEV:
                raise
            if not copy_on_exdev:
                raise
            # Existing libraries can be on another volume. Copy those bytes
            # once, with no second download, then use links within this root.
            with tempfile.NamedTemporaryFile(dir=folder, prefix=".atrium-", suffix=".part", delete=False) as f:
                pending = Path(f.name)
            try:
                shutil.copy2(path, pending)
                os.link(pending, target)
                return target
            except FileExistsError:
                index += 1
            finally:
                pending.unlink(missing_ok=True)


def link_shared_tracks(owner: str, viewer: str, tracks: list[dict]) -> dict[str, int]:
    """Add public playlist audio to a personal library using only hard links.

    Navidrome's song path is relative to its owner's configured library.
    Refuse cross-device links rather than silently using additional NAS space.
    """
    source_folder = folder_for(owner).resolve(strict=True)
    destination = folder_for(viewer)
    destination.mkdir(parents=True, exist_ok=True)
    if destination.resolve() != destination or source_folder == destination:
        raise ValueError("Invalid personal music library")
    existing = {(stat.st_dev, stat.st_ino) for path in destination.rglob("*")
                if path.is_file() and not path.is_symlink() for stat in [path.stat()]}
    sources = []
    unavailable = 0
    for track in tracks:
        relative = Path(str(track.get("path") or ""))
        if not relative.parts or relative.is_absolute() or ".." in relative.parts:
            unavailable += 1
            continue
        source = source_folder / relative
        try:
            resolved = source.resolve(strict=True)
            if (not resolved.is_relative_to(source_folder) or not resolved.is_file() or source.is_symlink()
                    or resolved.suffix.lower() not in {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".aiff"}):
                unavailable += 1
                continue
            if resolved.stat().st_dev != destination.stat().st_dev:
                raise OSError(errno.EXDEV, "The shared music is on another filesystem; no copy was made")
            sources.append((resolved, track))
        except (FileNotFoundError, NotADirectoryError):
            unavailable += 1
    linked = already = 0
    for source, track in sources:
        identity = (source.stat().st_dev, source.stat().st_ino)
        if identity in existing:
            already += 1
            continue
        publish(source, destination, str(track.get("title") or ""), str(track.get("artist") or ""), copy_on_exdev=False)
        existing.add(identity)
        linked += 1
    return {"linked": linked, "already": already, "unavailable": unavailable}
