"""Idempotent provisioning of private Navidrome accounts and shared folders.

Only run after Jellyfin authenticates a user or an administrator creates one.
Passwords never appear in return values, logs, or migration reports.
"""
import asyncio
import hashlib
import json
import logging
import secrets
from pathlib import Path, PurePosixPath

from app.auth import jellyfin, navidrome_store
from app.config import get_settings
from app.services.media import navidrome as nav, navidrome_admin as admin
from app.services.music import personal_library

logger = logging.getLogger(__name__)
_lock = asyncio.Lock()


def _pending_path(jellyfin_id: str) -> Path:
    return navidrome_store._cred_path(jellyfin_id).with_name("navidrome_pending.json")


def _pending_credentials(jellyfin_id: str, username: str) -> str | None:
    try:
        value = json.loads(_pending_path(jellyfin_id).read_text())
        return value.get("password") if value.get("username") == username else None
    except (OSError, ValueError):
        return None


def _remember_pending(jellyfin_id: str, username: str, password: str) -> None:
    path = _pending_path(jellyfin_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    pending = path.with_suffix(".tmp")
    # Create with private mode before writing, not after exposing its contents.
    import os
    with os.fdopen(os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as file:
        json.dump({"username": username, "password": password}, file)
    pending.replace(path)


def _listener_name(username: str, users: list[dict]) -> str:
    username = admin._validate_username(username)
    existing = next((row for row in users if row["username"] == username), None)
    if username == get_settings().navidrome_admin_username.lower() or (existing and existing.get("admin")):
        # The service/admin login keeps all libraries; personal playback never
        # uses it. This alias is stable when moving the stack to another host.
        return username[:40] + "-atrium-" + hashlib.sha256(username.encode()).hexdigest()[:8]
    return username


async def prepare_library(username: str) -> dict:
    if not personal_library.enabled() or not admin.configured():
        raise ValueError("Automatic private music requires the shared music folder and Navidrome admin connection")
    folder = personal_library.folder_for(username)
    folder.mkdir(parents=True, exist_ok=True)
    root = PurePosixPath(get_settings().navidrome_private_music_root)
    if not root.is_absolute() or ".." in root.parts:
        raise ValueError("Navidrome private music path must be an absolute shared folder")
    path = str(root / folder.name)
    name = "Atrium - " + username.lower()
    rows = await admin.libraries()
    # Navidrome gives new users all default libraries at account creation.
    # Disable that grant before creating any personal account.
    for row in rows:
        if row.get("defaultNewUsers"):
            await admin._request_json("PUT", f"/library/{row['id']}", {**row, "defaultNewUsers": False})
    matches = [row for row in rows if row.get("name") == name or row.get("path") == path]
    if matches:
        if len(matches) != 1 or matches[0].get("name") != name or matches[0].get("path") != path:
            raise ValueError("Personal library name/path conflict; existing music was left untouched")
        return matches[0]
    await admin._request_json("POST", "/library", {"name": name, "path": path, "defaultNewUsers": False})
    rows = await admin.libraries()
    matches = [row for row in rows if row.get("name") == name and row.get("path") == path]
    if len(matches) != 1:
        raise ValueError("Navidrome could not confirm the personal music folder; check its shared mount")
    return matches[0]


async def provision(username: str, jellyfin_id: str, password: str | None = None) -> dict:
    """Create or reconcile one account, then link only verified credentials.

    With no password (startup/migration), existing non-admin accounts keep
    their password and are linked at the next successful Jellyfin login.
    A separate admin listener gets a generated server-side password.
    """
    async with _lock:
        users = await admin.list_users()
        nav_user = _listener_name(username, users)
        saved = navidrome_store.get_credentials(jellyfin_id)
        if navidrome_store.linked_elsewhere(jellyfin_id, nav_user):
            raise ValueError("Personal Navidrome account is already linked to another Atrium user")
        library = await prepare_library(nav_user)
        existing = next((row for row in users if row["username"] == nav_user), None)
        if existing and existing.get("admin"):
            raise ValueError("Personal playback account must not be a Navidrome administrator")
        nav_password = saved[1] if saved and saved[0].lower() == nav_user else None
        nav_password = nav_password or _pending_credentials(jellyfin_id, nav_user)
        if not nav_password and nav_user == username.lower() and password:
            nav_password = password
        if not existing:
            nav_password = nav_password or secrets.token_urlsafe(32)
            _remember_pending(jellyfin_id, nav_user, nav_password)
            existing = await admin.create_user(nav_user, nav_password, is_admin=False)
        if not existing.get("id"):
            raise ValueError("Navidrome did not return the personal account ID")
        await admin.assign_library(existing["id"], int(library["id"]))
        nav._PERSONAL_ACCESS.clear()
        linked = False
        if nav_password:
            if not await nav.has_personal_library(nav_user, nav_password):
                raise ValueError("Personal Navidrome login could not be verified; shared music access is blocked")
            linked = await navidrome_store.link(jellyfin_id, nav_user, nav_password)
            if not linked:
                raise ValueError("Personal music was created but its account could not be linked")
            _pending_path(jellyfin_id).unlink(missing_ok=True)
        return {"username": nav_user, "id": existing["id"], "library_id": library["id"], "linked": linked, "private": True}


def _migrate_legacy(username: str, nav_user: str) -> int:
    """Link/copy existing recordings without moving or deleting originals.

    The explicitly configured legacy owner receives the old shared library.
    Other users receive only paths recorded in their completed requests.
    A durable path manifest prevents duplicate copies across filesystems.
    """
    settings = get_settings()
    folder = personal_library.folder_for(nav_user)
    marker = settings.app_user_data_dir / "_system" / "personal_music_migration.json"
    manifest = json.loads(marker.read_text()) if marker.exists() else {}
    done = manifest.setdefault(nav_user, {})
    candidates = set()
    roots = [settings.final_music_dir.resolve(), settings.user_media_root.resolve()]
    if username.lower() == settings.music_legacy_owner.lower():
        for root in roots:
            if root.exists():
                candidates.update(path for path in root.rglob("*") if path.suffix.lower() in {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".aiff"})
    else:
        for status_file in (settings.musicreq_base_dir / "status").glob("*.json"):
            try:
                status = json.loads(status_file.read_text())
                if status.get("nav_user") == username and status.get("status") == "DONE":
                    candidates.update(Path(p) for p in status.get("imported_paths", []) if isinstance(p, str))
            except (OSError, ValueError, TypeError):
                continue
    count = 0
    for candidate in sorted(candidates):
        path = candidate.resolve()
        if not path.is_file() or not any(path.is_relative_to(root) for root in roots):
            continue
        # Remember removals too: an already migrated recording must not be
        # silently restored on restart after the user deletes their copy.
        if str(path) in done:
            continue
        target = personal_library.publish(path, folder)
        done[str(path)] = str(target)
        count += 1
        marker.parent.mkdir(parents=True, exist_ok=True)
        pending = marker.with_suffix(".tmp")
        pending.write_text(json.dumps(manifest))
        pending.chmod(0o600)
        pending.replace(marker)
    return count


async def reconcile() -> dict:
    if not personal_library.enabled() or not admin.configured():
        return {"enabled": False, "users": [], "errors": []}
    results, errors = [], []
    for user in await jellyfin.get_jellyfin_users():
        username, identity = str(user.get("Name") or "").lower(), str(user.get("Id") or "")
        if not username or not identity:
            continue
        try:
            result = await provision(username, identity)
            async with _lock:
                result["migrated"] = await asyncio.to_thread(_migrate_legacy, username, result["username"])
            results.append(result)
        except Exception as exc:
            logger.warning("Personal music setup incomplete for %s: %s", username, type(exc).__name__)
            errors.append({"username": username, "error": str(exc)})
    if any(row.get("migrated") for row in results):
        await nav.start_scan()
    for result in results:
        try:
            await _migrate_owner_playlists(result)
        except Exception as exc:
            logger.warning("Playlist migration deferred: %s", type(exc).__name__)
    return {"enabled": True, "users": results, "errors": errors}


async def _migrate_owner_playlists(account: dict) -> None:
    """Copy the legacy administrator's playlists to their personal listener.

    Original playlists remain intact. The durable mapping also prevents a
    deleted personal playlist being recreated on a later startup.
    """
    s = get_settings()
    owner = s.music_legacy_owner.lower()
    if not owner or owner != s.navidrome_admin_username.lower() or account['username'] == owner:
        return
    if account['username'] != _listener_name(owner, [{'username': owner, 'admin': True}]):
        return
    marker = s.app_user_data_dir / '_system' / 'personal_playlists_migration.json'
    done = json.loads(marker.read_text()) if marker.exists() else {}
    files_marker = s.app_user_data_dir / '_system' / 'personal_music_migration.json'
    files = json.loads(files_marker.read_text()).get(account['username'], {}) if files_marker.exists() else {}
    primary = next((u for u in await jellyfin.get_jellyfin_users() if u['Name'].lower() == owner), None)
    credentials = navidrome_store.get_credentials(primary['Id']) if primary else None
    if not credentials:
        return
    scan = await nav._get('/rest/getScanStatus.view', user=credentials[0], password=credentials[1])
    if scan.get('status') != 'ok' or scan.get('scanStatus', {}).get('scanning'):
        return
    playlists = await nav._get('/rest/getPlaylists.view', user=owner, password=s.navidrome_admin_password)
    pending = [p for p in playlists.get('playlists', {}).get('playlist', []) if p.get('owner') == owner and p['id'] not in done]
    if not pending:
        return
    songs = []
    for start in range(0, 1000000, 1000):
        batch = await admin._request_json('GET', f'/song?_start={start}&_end={start + 1000}')
        if not isinstance(batch, list):
            raise ValueError('Native song listing unavailable')
        songs.extend(batch)
        if len(batch) < 1000:
            break
    native = {row['id']: row for row in songs}
    personal = {str(personal_library.folder_for(account['username']) / row['path']): row['id']
                for row in songs if row.get('libraryId') == account['library_id']}
    current = await nav._get('/rest/getPlaylists.view', user=credentials[0], password=credentials[1])
    for playlist in pending:
        detail = await nav._get('/rest/getPlaylist.view', {'id': playlist['id']}, user=owner, password=s.navidrome_admin_password)
        if detail.get('status') != 'ok':
            continue
        mapped = []
        for track in detail.get('playlist', {}).get('entry', []):
            original = native.get(track['id'], {})
            if original.get('libraryPath') != s.navidrome_music_root:
                break
            target = files.get(str(s.final_music_dir / original.get('path', '')))
            if target not in personal:
                break
            mapped.append(personal[target])
        else:
            existing = next((p for p in current.get('playlists', {}).get('playlist', []) if p['name'] == playlist['name'] and p.get('owner') == credentials[0]), None)
            if existing:
                check = await nav._get('/rest/getPlaylist.view', {'id': existing['id']}, user=credentials[0], password=credentials[1])
                if [t['id'] for t in check.get('playlist', {}).get('entry', [])] != mapped:
                    continue
                copied = existing
            else:
                reply = await nav._get('/rest/createPlaylist.view', {'name': playlist['name'], 'songId': mapped}, user=credentials[0], password=credentials[1])
                copied = reply.get('playlist', {}) if reply.get('status') == 'ok' else {}
            if copied.get('id'):
                done[playlist['id']] = copied['id']
                pending_file = marker.with_suffix('.tmp')
                pending_file.write_text(json.dumps(done))
                pending_file.chmod(0o600)
                pending_file.replace(marker)


async def reconcile_loop() -> None:
    while True:
        try:
            result = await reconcile()
            logger.info("Personal music reconciled: %d users, %d pending", len(result["users"]), len(result["errors"]))
        except Exception as exc:
            logger.warning("Personal music setup deferred: %s", type(exc).__name__)
        await asyncio.sleep(300)


async def migrated_song_ids(username: str, old_ids: list[str]) -> dict[str, str]:
    """Map offline IDs across the shared-to-personal library migration."""
    s = get_settings()
    marker = s.app_user_data_dir / '_system' / 'personal_music_migration.json'
    files = json.loads(marker.read_text()).get(username, {}) if marker.exists() else {}
    if not files or not old_ids:
        return {}
    folder = personal_library.folder_for(username)
    native_root = str(PurePosixPath(s.navidrome_private_music_root) / folder.name)
    targets = {}
    originals = {}
    for start in range(0, 1000000, 1000):
        rows = await admin._request_json('GET', f'/song?_start={start}&_end={start + 1000}')
        if not isinstance(rows, list):
            return {}
        for row in rows:
            if row.get('libraryPath') == native_root:
                targets[str(folder / row['path'])] = row['id']
            elif row.get('id') in old_ids and row.get('libraryPath') == s.navidrome_music_root:
                originals[row['id']] = str(s.final_music_dir / row['path'])
        if len(rows) < 1000:
            break
    return {ident: targets[files[path]] for ident, path in originals.items() if files.get(path) in targets}
