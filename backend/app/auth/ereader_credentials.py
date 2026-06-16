"""
Encrypted at-rest storage for e-reader provider credentials (e.g. the Dropbox
refresh token used by Send to Kobo).

Persisted to: <app_user_data_dir>/<jellyfin_id>/ereader_credentials.json
File shape:   { "<ref>": { "enc": "<fernet-token>", "updated_at": <int> } }

Tokens are encrypted with Fernet (AES-128-CBC + HMAC). The key comes from
EREADER_CREDENTIAL_ENCRYPTION_KEY when set, otherwise it is derived
deterministically from JWT_SECRET so secrets are never written in plaintext.

The `cryptography` package is imported lazily: if it is missing the store
reports itself unavailable and callers surface a clear, actionable error
instead of crashing the app or writing plaintext.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import time
from pathlib import Path
from typing import Any, Optional

from app.config import get_settings

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9\-]{8,64}$")
_SAFE_REF_RE = re.compile(r"^[A-Za-z0-9_\-:]{1,80}$")


class CredentialStoreUnavailable(RuntimeError):
    """Raised when the cryptography backend is not installed."""


def _safe_id(jellyfin_id: str) -> str:
    jid = (jellyfin_id or "").strip()
    if not _SAFE_ID_RE.match(jid):
        raise ValueError(f"Invalid jellyfin_id: '{jid}'")
    return jid


def _safe_ref(ref: str) -> str:
    ref = (ref or "").strip()
    if not _SAFE_REF_RE.match(ref):
        raise ValueError("Invalid credential reference")
    return ref


def _path(jellyfin_id: str) -> Path:
    return get_settings().app_user_data_dir / _safe_id(jellyfin_id) / "ereader_credentials.json"


def available() -> bool:
    """True when Fernet encryption is importable."""
    try:
        import cryptography.fernet  # noqa: F401
        return True
    except Exception:
        return False


def _fernet():
    try:
        from cryptography.fernet import Fernet
    except Exception as e:  # pragma: no cover - depends on deployment
        raise CredentialStoreUnavailable(
            "Encrypted credential storage requires the 'cryptography' package on the server"
        ) from e
    settings = get_settings()
    key = (settings.ereader_credential_encryption_key or "").strip()
    if key:
        try:
            Fernet(key.encode())  # validate
            return Fernet(key.encode())
        except Exception:
            # Fall through to a derived key rather than failing hard.
            pass
    seed = (settings.jwt_secret or "pimedia-ereader").encode()
    derived = base64.urlsafe_b64encode(hashlib.sha256(b"ereader-cred:" + seed).digest())
    return Fernet(derived)


def _read(jellyfin_id: str) -> dict[str, Any]:
    path = _path(jellyfin_id)
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write(jellyfin_id: str, data: dict[str, Any]) -> None:
    path = _path(jellyfin_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, sort_keys=True), encoding="utf-8")
    path.chmod(0o600)


def put(jellyfin_id: str, ref: str, secret: dict[str, Any]) -> None:
    """Encrypt and persist a secret dict under ref."""
    ref = _safe_ref(ref)
    f = _fernet()
    token = f.encrypt(json.dumps(secret).encode()).decode()
    data = _read(jellyfin_id)
    data[ref] = {"enc": token, "updated_at": int(time.time())}
    _write(jellyfin_id, data)


def get(jellyfin_id: str, ref: str) -> Optional[dict[str, Any]]:
    """Decrypt and return the secret dict, or None if absent/undecryptable."""
    ref = _safe_ref(ref)
    entry = _read(jellyfin_id).get(ref)
    if not entry or not entry.get("enc"):
        return None
    try:
        f = _fernet()
        return json.loads(f.decrypt(entry["enc"].encode()).decode())
    except CredentialStoreUnavailable:
        raise
    except Exception:
        return None


def delete(jellyfin_id: str, ref: str) -> None:
    ref = _safe_ref(ref)
    data = _read(jellyfin_id)
    if ref in data:
        del data[ref]
        _write(jellyfin_id, data)
