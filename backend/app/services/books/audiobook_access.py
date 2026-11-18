"""Per-user audiobook references for a single shared set of audio files."""

from pathlib import Path

from app.config import get_settings
from app.services.books import activity


def _owner(claims):
    return str(claims.get("sub") or claims.get("username") or "").strip().casefold()


def _relative(path):
    root = get_settings().final_audiobooks_dir.resolve()
    try:
        return str(Path(path).resolve().relative_to(root))
    except (OSError, ValueError):
        return ""


def record(paths, users):
    for path in paths:
        rel = _relative(path)
        if rel:
            for user in users:
                activity.record(rel, Path(rel).stem, "library_download", user,
                                collection="audiobooks")


def visible_paths(claims):
    # Administrators retain access to catalogue assets for library management.
    if claims.get("role") == "admin":
        return None
    owner = _owner(claims)
    visible = activity.downloaded_paths(owner, collection="audiobooks")
    # Existing imports predate the activity ledger. Their original queue
    # record still carries ownership for each moved file.
    from app.services.torrent import queue

    for item in queue.all_items("moved"):
        if owner and owner in {str(user).casefold() for user in item.get("requested_by_users", [])}:
            visible.update(rel for path in item.get("moved_paths", []) if (rel := _relative(path)))
    return visible


def can_read(path, claims):
    visible = visible_paths(claims)
    return visible is None or _relative(path) in visible
