"""Existing YouTube/yt-dlp provider metadata."""
from __future__ import annotations

from app.services.music.providers.base import MusicProvider


def provider() -> MusicProvider:
    return MusicProvider(
        id="youtube",
        displayName="YouTube",
        enabled=True,
        requiresConfig=False,
        supportsSearch=True,
        supportsDownload=True,
        supportsPreview=False,
        supportsAlbum=False,
        supportsPlaylist=True,
        notes="Current active provider using the existing yt-dlp flow.",
    )
