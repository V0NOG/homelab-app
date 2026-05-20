from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional

from pydantic import BaseModel


@dataclass
class TorrentResult:
    title: str
    magnet: str
    info_hash: str
    seeders: int
    leechers: int
    size_bytes: int
    source: str          # "piratebay" | "1337x" | "nyaa"
    category: str
    uploader: str
    uploaded_at: Optional[datetime]
    is_trusted: bool
    torrent_url: Optional[str] = None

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
        }


class DownloadRequest(BaseModel):
    magnet: str
    title: str
    category: str = "other"


class QueueItem(BaseModel):
    id: str
    title: str
    magnet: str
    category: str
    status: str          # "downloading" | "seeding" | "stopped" | "error"
    progress: float      # 0.0 – 100.0
    size_bytes: int
    added_at: str


class PrepareResult(BaseModel):
    id: str
    title: str
    detected_type: str   # "movie" | "tv" | "music" | "other"
    files: list[str]
    tmdb_match: Optional[dict] = None


class ProcessRequest(BaseModel):
    id: str
    destination: str     # absolute path chosen by user
    title: Optional[str] = None
