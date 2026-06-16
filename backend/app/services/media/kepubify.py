"""
Optional EPUB → Kobo KEPUB conversion using kepubify.

kepubify (https://github.com/pgaskin/kepubify, MIT) produces a real Kobo
".kepub.epub" with Kobo-specific spans for page turns/stats. PiMedia only
*invokes* it — it never fakes a conversion by renaming a plain EPUB.

If kepubify is not installed, `available()` is False and Kobo delivery still
works by sending the original EPUB. We never claim availability we don't have.

Install on Raspberry Pi (aarch64):
    # grab the linux-arm64 build from the kepubify releases page
    sudo curl -L -o /usr/local/bin/kepubify \
      https://github.com/pgaskin/kepubify/releases/latest/download/kepubify-linux-arm64
    sudo chmod +x /usr/local/bin/kepubify
"""
from __future__ import annotations

import asyncio
import logging
import shutil
import subprocess
from pathlib import Path
from typing import Optional

from app.config import get_settings

logger = logging.getLogger("services.media.kepubify")


def path() -> Optional[str]:
    """Resolve the kepubify binary: configured path first, then PATH."""
    configured = (get_settings().kepubify_path or "").strip()
    if configured:
        p = Path(configured)
        if p.is_file():
            return str(p)
        found = shutil.which(configured)
        if found:
            return found
        return None
    return shutil.which("kepubify")


def available() -> bool:
    return path() is not None


def _convert_sync(binary: str, src: Path, out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    # kepubify -o <dir> writes "<stem>.kepub.epub" into the output directory.
    proc = subprocess.run(
        [binary, "-o", str(out_dir), str(src)],
        capture_output=True, text=True, timeout=120,
    )
    if proc.returncode != 0:
        raise KepubifyError(f"kepubify failed (exit {proc.returncode})")
    expected = out_dir / f"{src.stem}.kepub.epub"
    if expected.is_file() and expected.stat().st_size > 0:
        return expected
    # Fallback: pick the newest .kepub.epub kepubify produced.
    produced = sorted(out_dir.glob("*.kepub.epub"), key=lambda p: p.stat().st_mtime, reverse=True)
    for cand in produced:
        if cand.stat().st_size > 0:
            return cand
    raise KepubifyError("kepubify produced no output file")


async def convert(src: Path, out_dir: Path) -> Path:
    """Convert an .epub to .kepub.epub. Returns the output path.

    The source file is never modified. Raises KepubifyError on any failure
    (missing binary, non-zero exit, empty/missing output)."""
    binary = path()
    if not binary:
        raise KepubifyError("kepubify is not installed on the server")
    if src.suffix.lower() != ".epub":
        raise KepubifyError("Only .epub files can be converted to KEPUB")
    try:
        return await asyncio.to_thread(_convert_sync, binary, src, out_dir)
    except subprocess.TimeoutExpired:
        raise KepubifyError("kepubify timed out")


class KepubifyError(RuntimeError):
    """Raised when a kepubify conversion cannot be completed."""
