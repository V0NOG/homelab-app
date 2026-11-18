from __future__ import annotations

import logging
import re
from typing import Any

import httpx

from app.auth import jellyfin as jf
from app.auth import navidrome_store
from app.config import get_settings
from app.services.media import immich_admin, navidrome_admin, workout_admin
from app.auth import user_preferences
from app.services.music import personal_accounts, personal_library

logger = logging.getLogger("services.user_management")

# One concise sentence, surfaced ONCE at the top of Settings → Users — never
# repeated per row. Navidrome (Subsonic API) has no supported user-provisioning
# endpoint, so PiMedia manages Navidrome access via per-user linked credentials.
_NAVIDROME_NOTE = (
    "Navidrome automation is available only when dedicated Navidrome admin credentials are configured. "
    "Otherwise Atrium can show linked Music credentials but cannot create or update Navidrome accounts."
)

_USERNAME_RE = re.compile(r"^[A-Za-z0-9._@+\-]{3,64}$")


def validate_username(username: str) -> str:
    value = (username or "").strip().lower()
    if not _USERNAME_RE.match(value):
        raise ValueError("Username must be 3-64 characters and contain only letters, numbers, dot, dash, underscore, plus or @")
    return value


def validate_password(password: str) -> None:
    if len(password or "") < 10:
        raise ValueError("Password must be at least 10 characters")
    if password.lower() == password or password.upper() == password or not any(ch.isdigit() for ch in password):
        raise ValueError("Password must include mixed case and a number")


def _result(ok: bool, message: str = "", **extra: Any) -> dict[str, Any]:
    return {"ok": ok, "message": message, **extra}


def _safe_abs_user(user: dict[str, Any]) -> dict[str, Any]:
    clean = dict(user or {})
    clean.pop("token", None)
    return {
        "id": clean.get("id") or "",
        "username": clean.get("username") or "",
        "enabled": bool(clean.get("isActive", True)) and not bool(clean.get("isLocked", False)),
        "admin": clean.get("type") in ("admin", "root"),
        "type": clean.get("type") or "",
        "last_seen": clean.get("lastSeen"),
        "raw": {k: v for k, v in clean.items() if k in ("createdAt", "isActive", "isLocked")},
    }


def _safe_jf_user(user: dict[str, Any]) -> dict[str, Any]:
    policy = user.get("Policy") or {}
    return {
        "id": user.get("Id") or "",
        "username": (user.get("Name") or "").lower(),
        "display_name": user.get("Name") or "",
        "enabled": not bool(policy.get("IsDisabled", False)),
        "admin": bool(policy.get("IsAdministrator", False)),
        "last_seen": user.get("LastLoginDate"),
    }


def _safe_workout_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user.get("id") or "",
        "jellyfin_id": user.get("jellyfinId") or user.get("jellyfin_id") or "",
        "username": str(user.get("username") or user.get("email") or "").lower(),
        "enabled": bool(user.get("enabled", True)),
        "created_at": user.get("createdAt") or "",
    }


def _safe_immich_user(user: dict[str, Any]) -> dict[str, Any]:
    email = str(user.get("email") or "").strip().lower()
    name = str(user.get("name") or "").strip().lower()
    username = name or email.partition("@")[0]
    return {
        "id": user.get("id") or "",
        "username": username,
        "email": email,
        "enabled": str(user.get("status") or "active").lower() == "active" and not bool(user.get("deletedAt")),
        "admin": bool(user.get("isAdmin", False)),
        "created_at": user.get("createdAt") or "",
    }


def _navidrome_capability() -> dict[str, Any]:
    cap = navidrome_admin.capabilities()
    cap["personal_libraries"] = personal_library.enabled()
    if not cap.get("supported"):
        cap["note"] = _NAVIDROME_NOTE
    return cap


def _navidrome_user_badge(jellyfin_id: str, nav_user: dict[str, Any] | None = None) -> dict[str, Any]:
    """Compact, real per-user Navidrome status — never the long capability note."""
    if nav_user:
        label = "admin" if nav_user.get("admin") else ("active" if nav_user.get("enabled", True) else "disabled")
        return {
            "ok": bool(nav_user.get("enabled", True)),
            "state": "admin" if nav_user.get("admin") else ("active" if nav_user.get("enabled", True) else "disabled"),
            "label": label,
            "id": nav_user.get("id") or "",
            "username": nav_user.get("username") or "",
            "enabled": bool(nav_user.get("enabled", True)),
            "admin": bool(nav_user.get("admin")),
        }
    if not getattr(get_settings(), "navidrome_url", ""):
        return {
            "ok": False,
            "state": "unavailable",
            "label": "unavailable",
        }

    try:
        linked = bool(jellyfin_id) and navidrome_store.is_linked(jellyfin_id)
    except Exception:
        linked = False

    return {
        "ok": linked,
        "linked": linked,
        "state": "linked" if linked else "not_linked",
        "label": "linked" if linked else "not linked",
    }


def capabilities() -> dict[str, Any]:
    s = get_settings()

    jellyfin_url = getattr(s, "jellyfin_url", "")
    jellyfin_api_key = getattr(s, "jellyfin_api_key", "")
    audiobookshelf_url = getattr(s, "audiobookshelf_url", "")
    audiobookshelf_api_token = getattr(s, "audiobookshelf_api_token", "")

    return {
        "jellyfin": {
            "supported": bool(jellyfin_url and jellyfin_api_key),
            "list": True,
            "create": True,
            "password": True,
            "disable": True,
            "delete": True,
        },
        "navidrome": _navidrome_capability(),
        "audiobookshelf": {
            "supported": bool(
                audiobookshelf_url and audiobookshelf_api_token
            ),
            "list": True,
            "create": True,
            "password": True,
            "disable": True,
            "delete": True,
        },
        "workout": workout_admin.capabilities(),
        "immich": immich_admin.capabilities(),
    }


def _abs_headers() -> dict[str, str]:
    token = get_settings().audiobookshelf_api_token
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def _abs_base() -> str:
    return get_settings().audiobookshelf_url.rstrip("/")


async def _abs_list_users() -> list[dict[str, Any]]:
    if not _abs_base() or not get_settings().audiobookshelf_api_token:
        return []
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        r = await client.get(f"{_abs_base()}/api/users", headers=_abs_headers())
    if r.status_code >= 400:
        raise RuntimeError(f"Audiobookshelf returned HTTP {r.status_code}")
    data = r.json()
    return data.get("users") if isinstance(data, dict) else []


async def _abs_create_user(username: str, password: str, admin: bool = False) -> dict[str, Any]:
    if not _abs_base() or not get_settings().audiobookshelf_api_token:
        raise RuntimeError("Audiobookshelf API is not configured")
    body = {
        "username": username,
        "password": password,
        "type": "admin" if admin else "user",
        "isActive": True,
        "permissions": {
            "download": True,
            "update": False,
            "delete": False,
            "upload": False,
            "accessAllLibraries": True,
            "accessAllTags": True,
            "accessExplicitContent": True,
        },
        "librariesAccessible": [],
        "itemTagsAccessible": [],
    }
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        r = await client.post(f"{_abs_base()}/api/users", headers=_abs_headers(), json=body)
    if r.status_code >= 400:
        raise RuntimeError(f"Audiobookshelf returned HTTP {r.status_code}")
    return _safe_abs_user(r.json())


async def _abs_patch_user(user_id: str, patch: dict[str, Any]) -> None:
    if not _abs_base() or not get_settings().audiobookshelf_api_token:
        raise RuntimeError("Audiobookshelf API is not configured")
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        r = await client.patch(f"{_abs_base()}/api/users/{user_id}", headers=_abs_headers(), json=patch)
    if r.status_code >= 400:
        raise RuntimeError(f"Audiobookshelf returned HTTP {r.status_code}")


async def _abs_delete_user(user_id: str) -> None:
    if not _abs_base() or not get_settings().audiobookshelf_api_token:
        raise RuntimeError("Audiobookshelf API is not configured")
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        r = await client.delete(f"{_abs_base()}/api/users/{user_id}", headers=_abs_headers())
    if r.status_code >= 400:
        raise RuntimeError(f"Audiobookshelf returned HTTP {r.status_code}")


async def list_users() -> dict[str, Any]:
    jf_users = [_safe_jf_user(u) for u in await jf.get_jellyfin_users()]
    abs_users: list[dict[str, Any]] = []
    nav_users: list[dict[str, Any]] = []
    workout_users: list[dict[str, Any]] = []
    immich_users: list[dict[str, Any]] = []
    abs_warning = ""
    nav_warning = ""
    workout_warning = ""
    immich_warning = ""
    try:
        abs_users = [_safe_abs_user(u) for u in await _abs_list_users()]
    except Exception as e:
        abs_warning = str(e)
    if navidrome_admin.configured():
        try:
            nav_users = await navidrome_admin.list_users()
        except Exception as e:
            nav_warning = str(e)
    if workout_admin.configured():
        try:
            workout_users = [_safe_workout_user(u) for u in await workout_admin.list_users()]
        except Exception as e:
            workout_warning = str(e)
    if immich_admin.configured():
        try:
            immich_users = [_safe_immich_user(u) for u in await immich_admin.list_users()]
        except Exception as e:
            immich_warning = str(e)
    abs_by_name = {u["username"].lower(): u for u in abs_users}
    nav_by_name = {u["username"].lower(): u for u in nav_users}
    # Keep generated personal-listening accounts attached to the Atrium user
    # instead of displaying them as unrelated people.
    for user in jf_users:
        linked = navidrome_store.get_credentials(user["id"])
        if linked and linked[0].lower() != user["username"]:
            listener = nav_by_name.pop(linked[0].lower(), None)
            if listener:
                nav_by_name[user["username"]] = listener
    workout_by_name = {u["username"].lower(): u for u in workout_users if u.get("username")}
    immich_by_name = {u["username"].lower(): u for u in immich_users if u.get("username")}
    names = sorted(set(
        [u["username"] for u in jf_users]
        + list(abs_by_name)
        + list(nav_by_name)
        + list(workout_by_name)
        + list(immich_by_name)
    ))
    rows = []
    for name in names:
        jellyfin = next((u for u in jf_users if u["username"] == name), None)
        abs_user = abs_by_name.get(name)
        nav_user = nav_by_name.get(name)
        workout_user = workout_by_name.get(name)
        immich_user = immich_by_name.get(name)
        jf_id = (jellyfin or {}).get("id") or ""
        rows.append({
            "username": name,
            "display_name": (jellyfin or {}).get("display_name") or name,
            "is_admin": bool((jellyfin or {}).get("admin")),
            "enabled": bool((jellyfin or {}).get("enabled", True)),
            "preferences": {
                "files_media_root_enabled": user_preferences.can_browse_media_root(name, is_admin=bool((jellyfin or {}).get("admin"))),
            },
            "services": {
                "jellyfin": jellyfin or {"ok": False, "message": "missing"},
                "navidrome": _navidrome_user_badge(jf_id, nav_user) if not nav_warning else {"ok": False, "state": "unavailable", "label": "unavailable", "message": nav_warning},
                "audiobookshelf": abs_user or {"ok": False, "message": "missing" if not abs_warning else abs_warning},
                "workout": ({"ok": True, **workout_user} if workout_user else {"ok": False, "message": "missing" if not workout_warning else workout_warning}),
                "immich": ({"ok": True, **immich_user} if immich_user else {"ok": False, "message": "missing" if not immich_warning else immich_warning}),
            },
            "warnings": [w for w in [
                "Audiobookshelf missing" if jellyfin and not abs_user else "",
                "Navidrome missing" if jellyfin and navidrome_admin.configured() and not nav_user and not nav_warning else "",
                "Jellyfin missing" if abs_user and not jellyfin else "",
                "Workout missing" if jellyfin and workout_admin.configured() and not workout_user and not workout_warning else "",
                "Jellyfin missing" if workout_user and not jellyfin else "",
                "Immich missing" if jellyfin and immich_admin.configured() and not immich_user and not immich_warning else "",
                "Jellyfin missing" if immich_user and not jellyfin else "",
            ] if w],
        })
    return {"users": rows, "capabilities": capabilities()}


async def create_user(
    username: str,
    password: str,
    admin: bool = False,
    services: dict[str, Any] | None = None,
    immich_email: str = "",
) -> dict[str, Any]:
    username = validate_username(username)
    validate_password(password)
    services = services or {}
    use_jellyfin = bool(services.get("jellyfin", True))
    use_abs = bool(services.get("audiobookshelf", True))
    use_nav = personal_library.enabled() or bool(services.get("navidrome", navidrome_admin.configured()))
    use_workout = bool(services.get("workout", workout_admin.configured()))
    use_immich = bool(services.get("immich", immich_admin.configured()))
    results: dict[str, Any] = {"jellyfin": {}, "navidrome": {}, "audiobookshelf": {}, "workout": {}, "immich": {}}
    jellyfin_user_id = ""
    if use_jellyfin:
        try:
            created = await jf.create_jellyfin_user(username, password)
            jellyfin_user_id = created.get("Id") or created.get("id") or ""
            if admin and jellyfin_user_id:
                await jf.update_jellyfin_policy(jellyfin_user_id, {"IsAdministrator": True})
            results["jellyfin"] = _result(True, "created", id=jellyfin_user_id)
        except Exception as e:
            results["jellyfin"] = _result(False, str(e))
            if personal_library.enabled():
                # Retrying a partially completed creation must finish music
                # setup without resetting an unrelated existing account.
                try:
                    existing = await jf.authenticate_jellyfin(username, password)
                    jellyfin_user_id = existing["jellyfin_id"]
                    results["jellyfin"] = _result(True, "existing account verified", id=jellyfin_user_id)
                except Exception:
                    pass
    else:
        results["jellyfin"] = _result(True, "skipped", skipped=True)
    if use_nav and navidrome_admin.configured():
        try:
            if personal_library.enabled():
                if not jellyfin_user_id:
                    raise ValueError("Jellyfin account must be created before personal music can be linked")
                account = await personal_accounts.provision(username, jellyfin_user_id, password)
                results["navidrome"] = _result(True, "personal library created and linked", user=account)
            else:
                results["navidrome"] = _result(True, "created", user=await navidrome_admin.create_user(username, password, is_admin=admin))
        except Exception as e:
            logger.warning("Navidrome user create failed username=%s error=%s detail=%s", username, type(e).__name__, str(e))
            results["navidrome"] = _result(False, str(e))
    else:
        results["navidrome"] = _result(True, "not configured" if use_nav else "skipped", skipped=True, unsupported=use_nav and not navidrome_admin.configured())
    if use_abs:
        try:
            results["audiobookshelf"] = _result(True, "created", user=await _abs_create_user(username, password, admin=False))
        except Exception as e:
            results["audiobookshelf"] = _result(False, str(e))
    else:
        results["audiobookshelf"] = _result(True, "skipped", skipped=True)
    if use_workout and workout_admin.configured() and jellyfin_user_id:
        try:
            results["workout"] = _result(
                True,
                "linked to Jellyfin",
                user=await workout_admin.create_user(username, jellyfin_user_id, username),
            )
        except Exception as e:
            results["workout"] = _result(False, str(e))
    else:
        message = "Jellyfin account required" if use_workout and workout_admin.configured() else ("not configured" if use_workout else "skipped")
        results["workout"] = _result(True, message, skipped=True, unsupported=use_workout and not workout_admin.configured())
    if use_immich and immich_admin.configured():
        try:
            results["immich"] = _result(
                True,
                "created",
                user=await immich_admin.create_user(
                    username,
                    password,
                    email=immich_email,
                    is_admin=admin,
                ),
            )
        except Exception as e:
            results["immich"] = _result(False, str(e))
    else:
        results["immich"] = _result(True, "not configured" if use_immich else "skipped", skipped=True, unsupported=use_immich and not immich_admin.configured())
    logger.info(
        "User create requested username=%s jf=%s abs=%s nav=%s workout=%s immich=%s",
        username,
        results["jellyfin"]["ok"],
        results["audiobookshelf"]["ok"],
        results["navidrome"]["ok"],
        results["workout"]["ok"],
        results["immich"]["ok"],
    )
    return {"success": all(r.get("ok") for r in results.values() if not r.get("skipped")), "results": results}


async def sync_workout_users() -> dict[str, Any]:
    """Provision Workout shells for every Jellyfin user without copying passwords.

    Synced accounts authenticate against Atrium/Jellyfin when they sign in to
    Workout, so existing credentials remain central and never need to be read
    back from password hashes.
    """
    if not workout_admin.configured():
        raise RuntimeError("Workout user management is not configured")
    jellyfin_users = [_safe_jf_user(user) for user in await jf.get_jellyfin_users()]
    identities = [user for user in jellyfin_users if user.get("username") and user.get("id")]
    result = await workout_admin.sync_users(identities)
    logger.info("Workout user sync requested total=%s created=%s", len(identities), len(result.get("created") or []))
    return {
        "success": True,
        "total": len(identities),
        "created": len(result.get("created") or []),
        "existing": len(result.get("existing") or []),
    }


async def change_password(username: str, password: str) -> dict[str, Any]:
    username = validate_username(username)
    validate_password(password)
    users = await list_users()
    row = next((u for u in users["users"] if u["username"] == username), None)
    if not row:
        raise KeyError("User not found")
    results: dict[str, Any] = {}
    jf_id = ((row.get("services") or {}).get("jellyfin") or {}).get("id")
    if jf_id:
        try:
            await jf.set_jellyfin_password(jf_id, password)
            results["jellyfin"] = _result(True, "password updated")
        except Exception as e:
            results["jellyfin"] = _result(False, str(e))
    abs_id = ((row.get("services") or {}).get("audiobookshelf") or {}).get("id")
    if abs_id:
        try:
            await _abs_patch_user(abs_id, {"password": password})
            results["audiobookshelf"] = _result(True, "password updated")
        except Exception as e:
            results["audiobookshelf"] = _result(False, str(e))
    nav_id = ((row.get("services") or {}).get("navidrome") or {}).get("id")
    if navidrome_admin.configured() and nav_id:
        try:
            await navidrome_admin.change_password(nav_id, password)
            if jf_id and personal_library.enabled():
                nav_user = ((row.get("services") or {}).get("navidrome") or {}).get("username") or username
                if not await navidrome_store.link(jf_id, nav_user, password):
                    raise ValueError("Password changed but the personal music link could not be refreshed")
            results["navidrome"] = _result(True, "password updated")
        except Exception as e:
            results["navidrome"] = _result(False, str(e))
    else:
        results["navidrome"] = _result(True, "not configured or missing", skipped=True, unsupported=not navidrome_admin.configured())
    results["workout"] = _result(
        True,
        "uses Jellyfin credentials" if workout_admin.configured() else "not configured",
        skipped=True,
        unsupported=not workout_admin.configured(),
    )
    immich_user = ((row.get("services") or {}).get("immich") or {})
    if immich_admin.configured():
        try:
            if immich_user.get("id"):
                await immich_admin.change_password(immich_user["id"], password)
                results["immich"] = _result(True, "password updated")
            else:
                created = await immich_admin.create_user(username, password, is_admin=bool(row.get("is_admin")))
                results["immich"] = _result(True, "created with shared password", user=created)
        except Exception as e:
            results["immich"] = _result(False, str(e))
    else:
        results["immich"] = _result(True, "not configured", skipped=True, unsupported=True)
    logger.info("User password update requested username=%s", username)
    return {"success": all(r.get("ok") for r in results.values() if not r.get("skipped")), "results": results}


async def set_enabled(username: str, enabled: bool) -> dict[str, Any]:
    username = validate_username(username)
    users = await list_users()
    row = next((u for u in users["users"] if u["username"] == username), None)
    if not row:
        raise KeyError("User not found")
    results: dict[str, Any] = {}
    jf_id = ((row.get("services") or {}).get("jellyfin") or {}).get("id")
    if jf_id:
        try:
            await jf.update_jellyfin_policy(jf_id, {"IsDisabled": not enabled})
            results["jellyfin"] = _result(True, "enabled" if enabled else "disabled")
        except Exception as e:
            results["jellyfin"] = _result(False, str(e))
    abs_id = ((row.get("services") or {}).get("audiobookshelf") or {}).get("id")
    if abs_id:
        try:
            await _abs_patch_user(abs_id, {"isActive": enabled})
            results["audiobookshelf"] = _result(True, "enabled" if enabled else "disabled")
        except Exception as e:
            results["audiobookshelf"] = _result(False, str(e))
    nav_id = ((row.get("services") or {}).get("navidrome") or {}).get("id")
    if navidrome_admin.configured() and nav_id:
        try:
            await navidrome_admin.set_enabled(nav_id, enabled)
            results["navidrome"] = _result(True, "enabled" if enabled else "disabled")
        except navidrome_admin.NavidromeUnsupported:
            # Navidrome has no disable concept — not a failure, just N/A.
            results["navidrome"] = _result(True, "not supported by Navidrome", skipped=True, unsupported=True)
        except Exception as e:
            results["navidrome"] = _result(False, str(e))
    else:
        results["navidrome"] = _result(True, "not configured or missing", skipped=True, unsupported=not navidrome_admin.configured())
    results["workout"] = _result(
        True,
        "follows Jellyfin account status" if workout_admin.configured() else "not configured",
        skipped=True,
        unsupported=not workout_admin.configured(),
    )
    results["immich"] = _result(
        True,
        "enable and disable are managed in Immich" if immich_admin.configured() else "not configured",
        skipped=True,
        unsupported=True,
    )
    logger.info("User enabled update requested username=%s enabled=%s", username, enabled)
    return {"success": all(r.get("ok") for r in results.values() if not r.get("skipped")), "results": results}


async def delete_user(username: str, current_jellyfin_id: str, confirm: str) -> dict[str, Any]:
    username = validate_username(username)
    if confirm != username:
        raise ValueError("Confirmation must match username")
    users = await list_users()
    row = next((u for u in users["users"] if u["username"] == username), None)
    if not row:
        raise KeyError("User not found")
    jf_id = ((row.get("services") or {}).get("jellyfin") or {}).get("id")
    if jf_id and jf_id == current_jellyfin_id:
        raise PermissionError("Refusing to delete the current administrator account")
    results: dict[str, Any] = {}
    if jf_id:
        try:
            await jf.delete_jellyfin_user(jf_id)
            navidrome_store.unlink(jf_id)
            personal_accounts._pending_path(jf_id).unlink(missing_ok=True)
            results["jellyfin"] = _result(True, "deleted")
        except Exception as e:
            results["jellyfin"] = _result(False, str(e))
    abs_id = ((row.get("services") or {}).get("audiobookshelf") or {}).get("id")
    if abs_id:
        try:
            await _abs_delete_user(abs_id)
            results["audiobookshelf"] = _result(True, "deleted")
        except Exception as e:
            results["audiobookshelf"] = _result(False, str(e))
    nav_id = ((row.get("services") or {}).get("navidrome") or {}).get("id")
    if navidrome_admin.configured() and nav_id:
        try:
            await navidrome_admin.delete_user(nav_id)
            results["navidrome"] = _result(True, "deleted")
        except Exception as e:
            results["navidrome"] = _result(False, str(e))
    else:
        results["navidrome"] = _result(True, "not configured or missing", skipped=True, unsupported=not navidrome_admin.configured())
    workout_id = ((row.get("services") or {}).get("workout") or {}).get("id")
    if workout_admin.configured() and workout_id:
        try:
            await workout_admin.delete_user(username)
            results["workout"] = _result(True, "deleted")
        except Exception as e:
            results["workout"] = _result(False, str(e))
    else:
        results["workout"] = _result(True, "not configured or missing", skipped=True, unsupported=not workout_admin.configured())
    immich_retained = bool(((row.get("services") or {}).get("immich") or {}).get("id"))
    results["immich"] = _result(
        True,
        "retained to protect photos" if immich_retained else "not configured or missing",
        skipped=True,
        unsupported=True,
        retained=immich_retained,
    )
    logger.info("User delete requested username=%s", username)
    return {"success": all(r.get("ok") for r in results.values() if not r.get("skipped")), "results": results}
