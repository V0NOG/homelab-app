"""Lucida provider candidate placeholder.

Lucida automation is intentionally disabled pending legal/API review.
"""
from __future__ import annotations

from app.services.music.providers.base import MusicProvider


def provider() -> MusicProvider:
    return MusicProvider(
        id="lucida_candidate",
        displayName="Lucida candidate",
        enabled=False,
        requiresConfig=True,
        supportsSearch=False,
        supportsDownload=False,
        supportsPreview=False,
        supportsAlbum=False,
        supportsPlaylist=False,
        notes="Disabled placeholder. Requires legal/API review before any automation.",
    )
