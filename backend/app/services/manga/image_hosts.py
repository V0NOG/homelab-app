from __future__ import annotations

import re


_MGEKO_IMAGE_CDN = re.compile(r"^imgsrv[0-9]+\.com$", re.IGNORECASE)


def is_mgeko_image_cdn(hostname: str) -> bool:
    """Match Mgeko's rotating numbered CDN hosts without opening arbitrary domains."""
    host = str(hostname or "").lower().strip(".")
    return bool(_MGEKO_IMAGE_CDN.fullmatch(host))
