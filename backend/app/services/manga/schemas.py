from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class SourceError:
    source: str
    message: str


@dataclass
class MangaSearchResult:
    source: str
    source_id: str
    title: str
    url: str = ""
    cover_url: str = ""
    description: str = ""
    authors: list[str] = field(default_factory=list)
    artists: list[str] = field(default_factory=list)
    status: str = ""
    latest_chapter: str = ""
    chapter_count: int = 0
    aliases: list[str] = field(default_factory=list)
    original_language: str = ""
    content_rating: str = ""
    tags: list[str] = field(default_factory=list)
    year: int | None = None
    raw: dict[str, Any] = field(default_factory=dict)

    def asdict(self) -> dict[str, Any]:
        return {
            "source": self.source,
            "source_id": self.source_id,
            "id": f"{self.source}:{self.source_id}",
            "title": self.title,
            "url": self.url,
            "cover_url": self.cover_url,
            "coverUrl": self.cover_url,
            "description": self.description,
            "authors": self.authors,
            "artists": self.artists,
            "status": self.status,
            "latest_chapter": self.latest_chapter,
            "chapter_count": self.chapter_count,
            "aliases": self.aliases,
            "original_language": self.original_language,
            "content_rating": self.content_rating,
            "tags": self.tags,
            "year": self.year,
        }


@dataclass
class MangaChapter:
    source: str
    source_id: str
    series_source_id: str
    title: str = ""
    chapter: str = ""
    volume: str = ""
    language: str = ""
    groups: list[str] = field(default_factory=list)
    readable_at: str = ""
    external_url: str = ""
    published_at: str = ""
    pages: int = 0

    def numeric_chapter(self) -> float:
        try:
            return float(str(self.chapter).strip())
        except Exception:
            return -1.0

    def asdict(self) -> dict[str, Any]:
        return {
            "source": self.source,
            "source_id": self.source_id,
            "id": f"{self.source}:{self.source_id}",
            "series_source_id": self.series_source_id,
            "title": self.title,
            "chapter": self.chapter,
            "volume": self.volume,
            "language": self.language,
            "groups": self.groups,
            "readable_at": self.readable_at,
            "external_url": self.external_url,
            "published_at": self.published_at,
            "pages": self.pages,
            "chapter_number": self.numeric_chapter(),
        }
