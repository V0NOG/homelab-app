from __future__ import annotations

from abc import ABC, abstractmethod

from app.services.manga.schemas import MangaChapter, MangaSearchResult


class MangaSource(ABC):
    key: str
    label: str
    homepage: str
    default_enabled: bool = True

    @abstractmethod
    async def search(self, query: str, limit: int = 20) -> list[MangaSearchResult]:
        raise NotImplementedError

    @abstractmethod
    async def get_series(self, source_id: str) -> MangaSearchResult:
        raise NotImplementedError

    @abstractmethod
    async def get_chapters(self, source_id: str, limit: int = 200) -> list[MangaChapter]:
        raise NotImplementedError

    async def popular(self, limit: int = 20) -> list[MangaSearchResult]:
        return []

    async def get_chapter_pages(self, chapter_id: str, data_saver: bool = True) -> dict:
        raise NotImplementedError(f"{self.label} does not expose chapter pages through this adapter yet")
