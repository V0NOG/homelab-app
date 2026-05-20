import hmac as _hmac

from fastapi import HTTPException, Request

from app.auth.jwt import verify_token
from app.config import get_settings


def _extract_bearer(req: Request) -> str | None:
    auth = (req.headers.get("Authorization") or "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return None


def require_auth(req: Request) -> dict:
    """FastAPI dependency: validates JWT, returns claims. Raises 401 if missing/invalid."""
    token = _extract_bearer(req)
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    claims = verify_token(token)
    if not claims:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return claims


def require_admin(req: Request) -> dict:
    """FastAPI dependency: validates JWT + requires admin role. Raises 401/403."""
    claims = require_auth(req)
    if claims.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    return claims


def require_api_key(req: Request) -> None:
    """FastAPI dependency: validates X-Api-Key header only (not query params — avoids log exposure)."""
    settings = get_settings()
    if not settings.torrent_api_key:
        raise HTTPException(status_code=500, detail="API key not configured on server")
    key = (req.headers.get("X-Api-Key") or "").strip()
    if not _hmac.compare_digest(key, settings.torrent_api_key):
        raise HTTPException(status_code=403, detail="Invalid or missing API key")
