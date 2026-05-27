"""Provider registry for music request sources."""
from __future__ import annotations

from app.config import get_settings
from app.services.music.providers import lucida_candidate, soulseek_slskd, youtube
from app.services.music.providers.base import MusicProvider


def get_music_providers() -> list[MusicProvider]:
    settings = get_settings()
    return [
        youtube.provider(),
        soulseek_slskd.provider(settings),
        lucida_candidate.provider(),
    ]


def provider_public_list() -> list[dict]:
    return [p.public_dict() for p in get_music_providers()]


def get_provider_display_name(provider_id: str) -> str:
    for p in get_music_providers():
        if p.id == provider_id:
            return p.displayName
    return provider_id or "Unknown"
