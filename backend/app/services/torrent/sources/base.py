from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional
import urllib.parse

# Common trackers appended to all magnets
_TRACKERS = [
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.openbittorrent.com:6969/announce",
    "udp://exodus.desync.com:6969/announce",
]
_TRACKER_PARAMS = "".join(f"&tr={urllib.parse.quote(t)}" for t in _TRACKERS)


def build_magnet(info_hash: str, name: str) -> str:
    dn = urllib.parse.quote(name)
    return f"magnet:?xt=urn:btih:{info_hash}&dn={dn}{_TRACKER_PARAMS}"


@dataclass
class TorrentResult:
    title: str
    magnet: str
    info_hash: str
    seeders: int
    leechers: int
    size_bytes: int
    source: str
    category: str
    uploader: str
    uploaded_at: Optional[datetime]
    is_trusted: bool
    torrent_url: Optional[str] = None
    cover_url: Optional[str] = None

    def to_dict(self) -> dict:
        return {
            "title": self.title,
            "magnet": self.magnet,
            "info_hash": self.info_hash,
            "seeders": self.seeders,
            "leechers": self.leechers,
            "size_bytes": self.size_bytes,
            "source": self.source,
            "category": self.category,
            "uploader": self.uploader,
            "uploaded_at": self.uploaded_at.isoformat() if self.uploaded_at else None,
            "is_trusted": self.is_trusted,
            "torrent_url": self.torrent_url,
            "cover_url": self.cover_url,
        }


class TorrentSource(ABC):
    name: str
    categories: dict[str, str]  # display_name -> source_category_code

    @abstractmethod
    async def search(self, query: str, category: str = "all", page: int = 1) -> list[TorrentResult]:
        ...

    async def trending(self, category: str = "all") -> list[TorrentResult]:
        raise NotImplementedError

    async def top(self, category: str = "all") -> list[TorrentResult]:
        raise NotImplementedError
