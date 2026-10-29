import base64
import hashlib
import hmac
import json
import secrets as _secrets
import time
from typing import Any, Optional

from app.auth import revocation
from app.config import get_settings


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(s: str) -> bytes:
    s = s + "=" * (4 - len(s) % 4)
    return base64.urlsafe_b64decode(s.encode("ascii"))


def create_token(payload: dict[str, Any], expire_minutes: Optional[int] = None) -> str:
    settings = get_settings()
    if not settings.jwt_secret:
        raise RuntimeError(
            "JWT_SECRET is not set — generate one with: "
            "python3 -c \"import secrets; print(secrets.token_hex(32))\""
        )
    exp_min = expire_minutes if expire_minutes is not None else settings.jwt_expire_minutes
    now = int(time.time())
    claims = {
        **payload,
        "iat": now,
        "exp": now + exp_min * 60,
        "jti": _secrets.token_hex(8),
    }
    header = _b64url_encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    body = _b64url_encode(json.dumps(claims).encode())
    signing_input = f"{header}.{body}".encode("ascii")
    sig = hmac.new(settings.jwt_secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{header}.{body}.{_b64url_encode(sig)}"


def verify_token(token: str, *, scope: Optional[str] = None) -> Optional[dict[str, Any]]:
    """Verify a token. Sign-in tokens carry no scope; a first-run setup
    session (scope="setup") is only accepted where scope="setup" is asked for."""
    settings = get_settings()
    if not settings.jwt_secret:
        return None
    try:
        parts = (token or "").strip().split(".")
        if len(parts) != 3:
            return None
        header_b64, body_b64, sig_b64 = parts
        # Verify algorithm before trusting the payload
        header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
        if header.get("alg") != "HS256":
            return None
        signing_input = f"{header_b64}.{body_b64}".encode("ascii")
        expected_sig = hmac.new(
            settings.jwt_secret.encode("utf-8"), signing_input, hashlib.sha256
        ).digest()
        if not hmac.compare_digest(expected_sig, _b64url_decode(sig_b64)):
            return None
        claims = json.loads(_b64url_decode(body_b64).decode("utf-8"))
        if int(time.time()) > claims.get("exp", 0):
            return None
        if revocation.is_revoked(claims):
            return None
        if claims.get("scope") != scope:
            return None
        return claims
    except Exception:
        return None
