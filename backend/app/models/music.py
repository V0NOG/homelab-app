from typing import Optional
from pydantic import BaseModel


class MusicRequestBody(BaseModel):
    url: Optional[str] = None       # YouTube/SoundCloud URL
    query: Optional[str] = None     # search query fallback
    playlist_name: Optional[str] = None


class TrackIdentity(BaseModel):
    title: str
    artist: Optional[str] = None
    album: Optional[str] = None
    url: Optional[str] = None


class CsvRequestBody(BaseModel):
    tracks: list[TrackIdentity]
    playlist_name: Optional[str] = None


class MusicStatus(BaseModel):
    request_id: str
    status: str          # "queued" | "processing" | "done" | "failed" | "retrying"
    title: Optional[str] = None
    progress: Optional[str] = None
    error: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
