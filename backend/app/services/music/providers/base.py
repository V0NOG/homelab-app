"""Music provider metadata scaffold.

Phase 1 intentionally exposes metadata only. Provider download/search routing
will be added after the existing yt-dlp/beets pipeline has a safe adapter path.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class MusicProvider:
    id: str
    displayName: str
    enabled: bool
    requiresConfig: bool
    supportsSearch: bool
    supportsDownload: bool
    supportsPreview: bool
    supportsAlbum: bool
    supportsPlaylist: bool
    notes: str = ""

    def public_dict(self) -> dict:
        return asdict(self)
