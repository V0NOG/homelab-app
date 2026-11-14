"""PiMedia account state for YouTube, independent of Google authorization."""
import json
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field

from app.services.youtube_account import database

CHANNEL = r"^UC[A-Za-z0-9_-]{22}$"
VIDEO = r"^[A-Za-z0-9_-]{11}$"


class Channel(BaseModel):
    id: str = Field(pattern=CHANNEL)
    title: str = Field(default="YouTube channel", max_length=200)


class Video(BaseModel):
    id: str = Field(pattern=VIDEO)
    title: str = Field(default="YouTube video", max_length=250)
    channel: str = Field(default="", max_length=200)
    channel_id: str = Field(default="", max_length=100)
    duration: float = Field(default=0, ge=0, le=100000000)
    position: float = Field(default=0, ge=0, le=100000000)
    completed: bool = False
    upload_date: str = Field(default="", max_length=8)
    published_at: str = Field(default="", max_length=40)
    published_at_estimate: int | None = Field(default=None, ge=0, le=4102444800)


class Legacy(BaseModel):
    history: list[Video] = Field(default_factory=list, max_length=40)
    follows: list[Channel] = Field(default_factory=list, max_length=100)
    theater: bool | None = None


class Interest(BaseModel):
    action: Literal["search", "queue"]
    title: str = Field(min_length=1, max_length=200)
    channel_id: str = Field(default="", max_length=100)


class Mutation(BaseModel):
    kind: Literal["watch", "clear-history", "follow", "unfollow", "theater", "import", "interest", "dismiss"]
    video: Video | None = None
    dismissed_video: str | None = Field(default=None, pattern=VIDEO)
    channel: Channel | None = None
    theater: bool | None = None
    legacy: Legacy | None = None
    interest: Interest | None = None


def update(user: str, change: Mutation | None = None) -> dict:
    with database() as db:
        db.execute("CREATE TABLE IF NOT EXISTS profiles (user TEXT PRIMARY KEY, data TEXT NOT NULL)")
        if change:
            db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT data FROM profiles WHERE user=?", (user,)).fetchone()
        profile = json.loads(row[0]) if row else {"history": [], "follows": [], "theater": None}
        if change:
            apply(profile, change)
            db.execute("INSERT OR REPLACE INTO profiles VALUES (?, ?)", (user, json.dumps(profile)))
    return {**{field: profile[field] for field in ("history", "follows", "theater")}, "interests": profile.get("interests", []), "dismissed": profile.get("dismissed", [])}


def apply(profile: dict, change: Mutation):
    history, follows = profile["history"], profile["follows"]
    removed = profile.setdefault("unfollowed", [])
    if change.kind == "watch" and change.video:
        video = change.video.model_dump()
        previous = next((item for item in history if item["id"] == video["id"]), {})
        video["completed"] = video["completed"] or previous.get("completed", False)
        profile["history"] = [video, *(item for item in history if item["id"] != video["id"])][:40]
    elif change.kind == "interest" and change.interest:
        item = change.interest.model_dump()
        entries = profile.get("interests", [])
        previous = next((entry for entry in entries if all(entry[key] == item[key] for key in item)), {})
        profile["interests"] = [
            {**item, "count": min(12, previous.get("count", 0) + 1)},
            *(entry for entry in entries if not all(entry[key] == item[key] for key in item)),
        ][:60]
    elif change.kind == "dismiss" and change.dismissed_video:
        ident = change.dismissed_video
        profile["dismissed"] = [ident, *(item for item in profile.get("dismissed", []) if item != ident)][:500]
    elif change.kind == "clear-history":
        profile["interests"] = []
        profile["history"] = []
        profile["history_cleared"] = True
    elif change.kind in ("follow", "unfollow") and change.channel:
        channel = change.channel.model_dump()
        ident = channel["id"]
        others = [item for item in follows if item["id"] != ident]
        if change.kind == "follow":
            profile["follows"] = [channel, *others]
            profile["unfollowed"] = [item for item in removed if item != ident]
        else:
            profile["follows"] = others
            if ident not in removed:
                removed.append(ident)
    elif change.kind == "theater" and change.theater is not None:
        profile["theater"] = change.theater
    elif change.kind == "import" and change.legacy:
        legacy = change.legacy
        followed = {item["id"] for item in follows} | set(removed)
        for channel in legacy.follows:
            if channel.id not in followed:
                follows.append(channel.model_dump())
                followed.add(channel.id)
        if not profile.get("history_cleared"):
            watched = {item["id"] for item in history}
            for video in legacy.history:
                if len(history) == 40:
                    break
                if video.id not in watched:
                    history.append(video.model_dump())
                    watched.add(video.id)
        if profile["theater"] is None:
            profile["theater"] = legacy.theater
    else:
        raise HTTPException(422, "Missing YouTube profile data.")
