"""Soulseek provider backed by slskd."""
from __future__ import annotations

from app.config import Settings
from app.services.music import slskd
from app.services.music.providers.base import MusicProvider


def provider(settings: Settings) -> MusicProvider:
    status = slskd.config_status(settings)
    if status.enabled:
        notes = "Configured via slskd. Downloads stage into SLSKD_DOWNLOAD_DIR before import."
    elif status.missing:
        notes = status.reason
    else:
        notes = status.reason or "slskd configuration is not safe."
    return MusicProvider(
        id="soulseek_slskd",
        displayName="Soulseek / slskd",
        enabled=status.enabled,
        requiresConfig=True,
        supportsSearch=status.enabled,
        supportsDownload=status.enabled,
        supportsPreview=False,
        supportsAlbum=False,
        supportsPlaylist=False,
        notes=notes,
    )
