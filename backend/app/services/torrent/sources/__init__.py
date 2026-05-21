from .audiobookbay import AudioBookBaySource
from .base import TorrentResult, TorrentSource
from .nyaa import NyaaSource
from .piratebay import PirateBaySource
from .x1337 import X1337Source

_SOURCES: dict[str, TorrentSource] = {
    "piratebay": PirateBaySource(),
    "1337x": X1337Source(),
    "nyaa": NyaaSource(),
    "audiobookbay": AudioBookBaySource(),
}


def get_source(name: str) -> TorrentSource | None:
    return _SOURCES.get(name)


def all_sources() -> dict[str, TorrentSource]:
    return _SOURCES
