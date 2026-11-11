#!/usr/bin/env python3
"""Zero-dependency, read-only PiMedia demo server for a local Mac."""

from __future__ import annotations

import argparse
import html
import json
import mimetypes
import os
import signal
import subprocess
import sys
import threading
import time
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse


REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND_ROOT = REPO_ROOT / "frontend"
NOW = int(time.time())


def art(label: str) -> str:
    safe = "-".join(label.lower().split())
    return f"/demo/art/{safe}.svg"


MOVIES = [
    ("Dune: Part Two", 2024, "movie", "Denis Villeneuve's sweeping return to Arrakis."),
    ("Severance", 2022, "tv", "Work and memory take very different paths."),
    ("Shōgun", 2024, "tv", "Power, loyalty, and survival in feudal Japan."),
    ("The Wild Robot", 2024, "movie", "A robot learns to thrive on a wild island."),
    ("Frieren", 2023, "anime", "An elf retraces the journey that changed her life."),
    ("Silo", 2023, "tv", "The last people on Earth live beneath the surface."),
]


def media_item(index: int, row: tuple[str, int, str, str]) -> dict:
    title, year, kind, overview = row
    return {
        "id": f"media-{index}", "tmdb_id": 1000 + index, "title": title,
        "year": year, "type": kind, "media_type": kind,
        "posterUrl": art(title), "poster_url": art(title), "cover_url": art(title),
        "overview": overview, "rating": round(8.8 - index * .2, 1),
        "reason": "Because it fits your library", "searchQuery": f"{title} {year}",
    }


MEDIA = [media_item(i, row) for i, row in enumerate(MOVIES, 1)]

MUSIC = [
    ("Midnight City", "M83", "Hurry Up, We're Dreaming"),
    ("Everything in Its Right Place", "Radiohead", "Kid A"),
    ("The Less I Know the Better", "Tame Impala", "Currents"),
    ("Space Song", "Beach House", "Depression Cherry"),
    ("Intro", "The xx", "xx"),
    ("Redbone", "Childish Gambino", "Awaken, My Love!"),
]


def music_item(index: int, row: tuple[str, str, str], library: bool = False) -> dict:
    title, artist, album = row
    return {
        "id": f"track-{index}", "title": title, "name": title, "artist": artist,
        "artistName": artist, "album": album, "albumName": album, "type": "track",
        "duration": 220 + index * 11, "year": 2014 + index,
        "artworkUrl": art(album), "coverUrl": art(album),
        "path": f"Music/{artist}/{album}/{title}.flac" if library else "",
        "suffix": "flac", "bitRate": 980,
    }


TRACKS = [music_item(i, row, i <= 2) for i, row in enumerate(MUSIC, 1)]

BOOK_ROWS = [
    ("Project Hail Mary", "Andy Weir", 2021),
    ("The Fifth Season", "N. K. Jemisin", 2015),
    ("Piranesi", "Susanna Clarke", 2020),
    ("Tomorrow, and Tomorrow, and Tomorrow", "Gabrielle Zevin", 2022),
    ("The Left Hand of Darkness", "Ursula K. Le Guin", 1969),
    ("Circe", "Madeline Miller", 2018),
]


def book_item(index: int, row: tuple[str, str, int], recent: bool = False) -> dict:
    title, author, year = row
    return {
        "id": f"book-{index}", "title": title, "author": author, "year": year,
        "coverUrl": art(title), "cover_url": art(title), "format": "epub",
        "description": f"A beautifully made local copy of {title}.",
        "rel": f"{author}/{title}.epub" if recent else "",
        "path": f"/demo-media/Books/{author}/{title}.epub" if recent else "",
        "size": 2_400_000 + index * 180_000, "added_at": NOW - index * 86400,
        "source": "demo-catalogue",
    }


BOOKS = [book_item(i, row, i <= 3) for i, row in enumerate(BOOK_ROWS, 1)]

MANGA_ROWS = [
    ("Chainsaw Man", "Tatsuki Fujimoto", "following", "ch-188"),
    ("Omniscient Reader", "sing N song", "following", "ch-246"),
    ("The Apothecary Diaries", "Natsu Hyūga", "reading", "ch-78"),
    ("Solo Leveling", "Chugong", "completed", "ch-200"),
    ("Dandadan", "Yukinobu Tatsu", "following", "ch-182"),
    ("Vinland Saga", "Makoto Yukimura", "reading", "ch-218"),
]


def manga_item(index: int, row: tuple[str, str, str, str]) -> dict:
    title, author, status, source_id = row
    current = 186 - index * 7
    latest = current + (2 if index < 4 else 0)
    return {
        "id": f"manga-{index}", "source_id": source_id, "source": "mangakatana",
        "title": title, "author": author, "status": status, "description": f"Follow {title} from the local PiMedia reader.",
        "cover_url": art(title), "coverUrl": art(title), "current_chapter": str(current),
        "latest_chapter": str(latest), "unread_count": max(0, latest-current),
        "last_read_at": NOW - index * 7200, "updated_at": NOW - index * 3600,
        "last_checked_at": NOW - 600, "latest_found_at": NOW - index * 3600 if index < 2 else NOW - index * 86400,
    }


MANGA = [manga_item(i, row) for i, row in enumerate(MANGA_ROWS, 1)]


def manga_discover() -> dict:
    rows = [
        ("because:chainsaw man", "Because you read Chainsaw Man", "Readers of this series also loved these.", "Action"),
        ("trending", "Trending now", "What manga readers are picking up this week.", "Fantasy"),
        ("popular", "Most popular", "The series everyone has read.", "Drama"),
        ("genre:action", "Action picks", "A genre you read a lot.", "Action"),
        ("manhwa", "Popular manhwa", "Korean webtoons people are reading now.", "Romance"),
        ("top", "Top rated", "The highest scored series of all time.", "Mystery"),
    ]
    sections = []
    for r, (key, title, subtitle, genre) in enumerate(rows):
        items = []
        for n in range(12):
            name = f"Demo {genre} Series {r * 12 + n + 1}"
            items.append({
                "source": "anilist", "source_id": str(9000 + r * 12 + n), "title": name, "aliases": [],
                "cover_url": art(name), "genres": [genre, "Drama"], "score": 70 + (n * 3) % 25,
                "chapters": 40 + n * 9, "status": "Ongoing" if n % 2 else "Completed",
                "kind": "Manhwa" if key == "manhwa" else "Manga", "reason": title,
            })
        sections.append({"key": key, "title": title, "subtitle": subtitle, "items": items})
    return {"sections": sections, "errors": [], "provider": "anilist", "genres": ["Action", "Fantasy", "Drama"]}


def watch_card(index: int, row: tuple[str, int, str, str], progress: float = 0) -> dict:
    """The card shape /api/v1/watch/* returns for one Jellyfin item."""
    title, year, kind, overview = row
    series = kind in {"tv", "anime"}
    return {
        "id": f"watch-{index}", "type": "series" if series else "movie", "title": title,
        "series_id": None, "series_title": None, "code": None, "year": year,
        "overview": overview, "rating": "M" if series else "PG-13", "score": round(8.6 - index * .15, 1),
        "genres": ["Drama", "Sci-Fi"] if index % 2 else ["Adventure"],
        "runtime_seconds": None if series else 9000 + index * 300,
        "position_seconds": int((9000 + index * 300) * progress / 100), "progress_pct": progress,
        "played": False, "favorite": index == 2, "unplayed_count": 4 if series else None,
        "poster": art(title), "thumb": None, "backdrop": art(title + " wide"), "logo": None, "has_backdrop": True,
    }


WATCH = [watch_card(i, row, 56 if i == 1 else 0) for i, row in enumerate(MOVIES, 1)]


def watch_episode(series: dict, season: int, number: int) -> dict:
    return {
        **series, "id": f"{series['id']}-s{season}e{number}", "type": "episode", "title": f"Episode {number}",
        "series_id": series["id"], "series_title": series["title"], "code": f"S{season} E{number}",
        "season": season, "episode": number, "runtime_seconds": 2700, "unplayed_count": None,
        "position_seconds": 900 if (season, number) == (1, 3) else 0, "progress_pct": 33 if (season, number) == (1, 3) else 0,
        "played": season == 1 and number < 3, "thumb": art(f"{series['title']} {season} {number}"),
    }


class DemoData:
    """Produces fixtures and keeps harmless demo actions in memory."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.extra_torrents: list[dict] = []
        self.extra_music: list[dict] = []

    def torrent_queue(self) -> dict:
        queue = [
            {
                "id": "torrent-active", "title": "Foundation S03E04 2160p", "category": "tv",
                "status": "downloading", "ui_state": "active", "queue_group": "active",
                "progress": 67.4, "download_rate": 18_400_000, "eta": 540,
                "size": 8_900_000_000, "updated_at": NOW,
            },
            {
                "id": "torrent-review", "title": "The Wild Robot 2024 1080p", "category": "movies",
                "status": "ready_for_review", "ui_state": "review", "queue_group": "ready",
                "progress": 100, "size": 3_700_000_000, "updated_at": NOW - 600,
            },
            {
                "id": "torrent-moved", "title": "Shōgun S01", "category": "tv", "status": "moved",
                "ui_state": "done", "queue_group": "moved", "progress": 100,
                "final_destination_path": "/demo-media/TV/Shōgun/Season 01", "updated_at": NOW - 7200,
            },
            *self.extra_torrents,
        ]
        return {
            "queue": queue, "archived": [],
            "health": {"ok": True, "transmission": True, "staging": True, "message": "All queue systems healthy"},
            "archive_summary": {"count": 12, "by_category": {"movies": 7, "tv": 5}, "items": []},
            "automation_notices": [],
        }

    def music_queue(self) -> dict:
        # Same shape as backend/app/services/music/queue.py to_item().
        def item(rid, title, artist, status, ts, **extra):
            return {"request_id": rid, "title": title, "track": title, "artist": artist, "status": status,
                    "updated_at": ts, "archived": False, "provider": "youtube", "providerDisplayName": "YouTube",
                    "type": "MUSIC", "message": extra.pop("message", ""), **extra}
        paused = set(getattr(self, "paused_music", set()))
        cancelled = set(getattr(self, "cancelled_music", set()))
        queued = [dict(x, status="PAUSED") if x["request_id"] in paused else x
                  for x in self.extra_music if x["request_id"] not in cancelled]
        history = [
            item("music-failed", "Glory Box", "Portishead", "FAILED", NOW - 1800, message="Download failed: video unavailable"),
            item("music-done", "Space Song", "Beach House", "DONE", NOW - 4000, message="Imported to user folder"),
            item("music-done-2", "Intro", "The xx", "DONE", NOW - 9000, message="Imported to user folder"),
        ]
        history += [dict(x, status="FAILED", message="Cancelled by user.") for x in self.extra_music if x["request_id"] in cancelled]
        processing = None if "music-active" in cancelled else item(
            "music-active", "Breathe Deeper", "Tame Impala", "PAUSED" if "music-active" in paused else "PROCESSING", NOW,
            downloadStatus="downloading", downloadPercent=74)
        if processing and processing["status"] == "PAUSED":
            queued.insert(0, processing)
            processing = None
        return {"worker": {"running": bool(processing)}, "processing": processing, "queued": queued, "history": history}

    def dashboard(self) -> dict:
        return {
            "summary": {"alerts": 0, "needs_review": 1, "active_downloads": 2, "recent_downloads": 4},
            "alerts": [],
            "needs_review": [{"id": "torrent:torrent-review", "source": "torrent", "title": "The Wild Robot", "message": "Download complete—confirm the movie match and destination.", "action": "review_torrent", "item": self.torrent_queue()["queue"][1]}],
            "recent_downloads": [
                {"id": "event-1", "kind": "torrent", "title": "Shōgun · Season 1", "ts": NOW - 7200, "meta": {"status": "moved"}},
                {"id": "event-2", "kind": "music", "title": "Space Song · Beach House", "ts": NOW - 4000, "meta": {"status": "imported"}},
            ],
            "continue_items": [
                {**MANGA[0], "kind": "manga", "subtitle": "Continue at chapter 179"},
                {**BOOKS[0], "kind": "book", "subtitle": "42% read"},
            ],
            "lists": [{"kind": "torrents", "title": "Weekend watchlist", "count": 1, "item_count": 5}, {"kind": "books", "title": "Summer reading", "count": 1, "item_count": 4}],
            "recommendation_shortcuts": [{"id": "torrents", "title": "Movies for tonight", "message": "Based on your Jellyfin history", "target": "torrents"}, {"id": "music", "title": "Fresh listening", "message": "Built from your Navidrome library", "target": "music"}],
            "recommendations": [{**MEDIA[0], "target": "torrents"}, {**MANGA[1], "target": "manga"}, {**BOOKS[1], "target": "books"}, {**TRACKS[2], "target": "music"}],
            "setup_checklist": [], "recommendation_preferences": {"mode": "personal", "hide_seen": True, "genre_mood": "cinematic"},
            "notification_preferences": {"downloads": True, "needs_review": True},
            "home_preferences": {"continue": True, "recent": True, "services": True, "lists": True, "recommendations": True, "cleanup": True, "notifications": True, "requests": True},
        }

    def response(self, method: str, raw_path: str, body: dict | None = None) -> tuple[int, object]:
        parsed = urlparse(raw_path)
        path, query = parsed.path, parse_qs(parsed.query)
        body = body or {}

        if path == "/health":
            return 200, {"ok": True, "mode": "local-demo", "version": "demo"}
        if path == "/api/v1/auth/login":
            return 200, {"success": True, "access_token": "demo.token.local", "username": "demo", "display_name": "Demo Admin", "jellyfin_id": "demo-user", "role": "admin", "navidrome_linked": True}
        if path == "/api/v1/auth/me":
            return 200, {"username": "demo", "display_name": "Demo Admin", "jellyfin_id": "demo-user", "role": "admin", "is_admin": True}
        if path == "/api/v1/auth/logout":
            return 200, {"success": True}

        if path == "/api/v1/activity/dashboard": return 200, self.dashboard()
        if path == "/api/v1/activity/summary": return 200, self.dashboard()["summary"]
        if path == "/api/v1/activity/alerts": return 200, {"alerts": []}
        if path == "/api/v1/activity/needs-review": return 200, {"items": self.dashboard()["needs_review"]}
        if path == "/api/v1/activity/notifications": return 200, {"items": [{"id": "note-1", "title": "Library scan complete", "message": "Jellyfin found 3 new items", "severity": "ok", "ts": NOW - 1800}]}
        if path == "/api/v1/activity/cleanup-suggestions": return 200, {"items": [{"id": "clean-1", "title": "Old staging files", "message": "2.1 GB can be reclaimed", "size_bytes": 2_100_000_000, "action": "storage"}]}
        if path == "/api/v1/activity/stuck": return 200, {"items": []}
        if path == "/api/v1/activity/service-cards": return 200, {"items": self.service_cards()}
        if path == "/api/v1/activity/requests/summary": return 200, {"pending": 2, "approved": 1, "completed": 8, "total": 11}
        if path == "/api/v1/activity/requests" and method == "GET": return 200, {"items": [{"id": "request-1", "kind": "movie", "title": "The Brutalist", "owner": "alex", "status": "requested", "created_at": NOW - 40000}, {"id": "request-2", "kind": "book", "title": "Orbital", "owner": "sam", "status": "approved", "created_at": NOW - 80000}]}
        if path == "/api/v1/activity/audit": return 200, {"items": [{"id": "audit-1", "kind": "library", "title": "Jellyfin library refreshed", "owner": "automation", "severity": "ok", "ts": NOW - 1200}, {"id": "audit-2", "kind": "download", "title": "Shōgun moved to TV", "owner": "demo", "severity": "ok", "ts": NOW - 7200}]}
        if path.endswith("/recommendation-preferences"): return 200, body or {"mode": "personal", "hide_seen": True, "genre_mood": "cinematic"}
        if path.endswith("/notification-preferences"): return 200, body or {"downloads": True, "needs_review": True, "browser": False}
        if path.endswith("/home-preferences"): return 200, body or self.dashboard()["home_preferences"]
        if path == "/api/v1/activity/schedules": return 200, body or {"enabled": True, "storage_scan_hours": 24, "duplicate_scan_hours": 24, "recommendation_refresh_hours": 6, "navidrome_scan_hours": 24, "last_runs": {"storage": NOW - 3600, "recommendations": NOW - 1800}}
        if path == "/api/v1/activity/export": return 200, {"version": 1, "exported_at": NOW, "lists": [], "preferences": {}}

        if path == "/api/v1/torrents/sources": return 200, {"piratebay": {"categories": ["all", "movies", "tv", "music", "ebooks"]}, "1337x": {"categories": ["all", "movies", "tv"]}, "nyaa": {"categories": ["all", "anime"]}}
        if path == "/api/v1/torrents/recommendations" or path == "/api/v1/torrents/recommendations/seed":
            return 200, {"sections": [{"id": "movies", "title": "Movies picked for you", "items": [m for m in MEDIA if m["type"] == "movie"]}, {"id": "tv", "title": "Continue with great TV", "items": [m for m in MEDIA if m["type"] == "tv"]}, {"id": "anime", "title": "Anime to try next", "items": [m for m in MEDIA if m["type"] == "anime"]}], "errors": []}
        if path == "/api/v1/torrents/recommendations/seeds": return 200, {"items": MEDIA}
        if path == "/api/v1/torrents/browse":
            kind = query.get("kind", ["movie"])[0]
            page = int(query.get("page", ["1"])[0] or 1)
            names = ["Arrival", "Blade Runner 2049", "Interstellar", "Past Lives", "Oppenheimer", "Aftersun", "Spirited Away", "Your Name", "Andor", "The Bear", "Mob Psycho 100", "Vinland Saga", "Perfect Days", "Monster", "Blue Eye Samurai", "Sicario", "Prisoners", "Heat", "Alien", "Akira"]
            items = [{"id": f"{kind}-{page}-{i}", "tmdbId": 9000 + page * 100 + i, "type": "movie" if kind == "movie" else ("anime" if kind == "anime" else "tv"), "title": f"{n}" + (f" {page}" if page > 1 else ""), "year": str(2024 - i % 9), "overview": "A demo title for the browse page.", "posterUrl": art(n), "backdropUrl": art(n + " wide"), "rating": round(8.9 - i * .1, 1), "genreIds": [], "libraryStatus": "owned" if i % 7 == 3 else "missing", "category": "movies", "searchQuery": n} for i, n in enumerate(names)]
            genres = [{"id": g, "name": n} for g, n in [(28, "Action"), (12, "Adventure"), (35, "Comedy"), (80, "Crime"), (99, "Documentary"), (18, "Drama"), (14, "Fantasy"), (27, "Horror"), (9648, "Mystery"), (10749, "Romance"), (878, "Science Fiction"), (53, "Thriller")]]
            return 200, {"kind": kind, "sort": query.get("sort", ["popular"])[0], "genre": int(query.get("genre", ["0"])[0] or 0), "page": page, "totalPages": 3, "items": items, "genres": genres, "status": "ok"}
        if path == "/api/v1/torrents/search":
            q = query.get("q", ["Dune"])[0]
            results = [{"id": f"search-{i}", "title": f"{q} {quality} WEB-DL", "source": source, "size_bytes": size, "seeders": seeds, "leechers": 4, "magnet": f"magnet:?xt=urn:btih:demo{i}", "category": query.get("category", ["movies"])[0], "quality": quality} for i, (quality, source, size, seeds) in enumerate([("2160p", "1337x", 15_200_000_000, 184), ("1080p", "piratebay", 3_800_000_000, 492), ("1080p x265", "nyaa", 2_100_000_000, 77)], 1)]
            return 200, {"results": results, "sources": ["1337x", "piratebay", "nyaa"], "page": 1, "has_more": False}
        if path == "/api/v1/torrents/search-jobs" and method == "POST": return 200, {"job_id": "demo-search-job", "status": "complete"}
        if path.startswith("/api/v1/torrents/search-jobs/"): return 200, {"job_id": "demo-search-job", "status": "complete", "result": {"results": []}, "results": []}
        if path == "/api/v1/torrents/download" and method == "POST":
            with self.lock:
                item = {"id": f"demo-added-{len(self.extra_torrents)+1}", "title": body.get("title") or "Demo download", "category": body.get("category") or "movies", "status": "queued", "ui_state": "active", "queue_group": "active", "progress": 0, "updated_at": int(time.time())}
                self.extra_torrents.insert(0, item)
            return 200, {"success": True, "id": item["id"], "message": "Added to the demo queue (nothing was downloaded)"}
        if path == "/api/v1/torrents/queue": return 200, self.torrent_queue()
        if path == "/api/v1/torrents/queue/health": return 200, self.torrent_queue()["health"]
        if path == "/api/v1/torrents/download-profiles": return 200, {"items": [{"id": "balanced", "name": "Balanced 1080p", "min_seeders": 8, "preferred_quality": "1080p"}, {"id": "quality", "name": "Best quality", "preferred_quality": "2160p"}]}
        if path == "/api/v1/torrents/queue/archive": return 200, {"count": 12, "by_category": {"movies": 7, "tv": 5}, "items": []}
        if path == "/api/v1/torrents/queue/recovery-settings": return 200, body or {"enabled": True, "resume_stalled": True, "recheck_completed": True, "cleanup_moved": True}
        if path == "/api/v1/torrents/queue/events": return 200, {"items": [{"id": "qe-1", "event": "download_progress", "title": "Foundation S03E04", "message": "67% downloaded", "ts": NOW - 40}, {"id": "qe-2", "event": "moved", "title": "Shōgun S01", "message": "Moved into TV library", "ts": NOW - 7200}]}
        if path.endswith("/doctor"): return 200, {"ok": True, "summary": "Download and staging state agree", "checks": [{"name": "Transmission", "ok": True}, {"name": "Staging files", "ok": True}]}
        if path.startswith("/api/v1/torrents/prepare/"): return 200, {"files": [{"name": "The.Wild.Robot.2024.mkv", "rel": "The.Wild.Robot.2024.mkv", "size": 3_600_000_000, "ext": ".mkv", "default_action": "keep"}, {"name": "sample.mkv", "rel": "sample.mkv", "size": 50_000_000, "ext": ".mkv", "default_action": "remove"}], "suggested_dest": "movies", "suggested_title": "The Wild Robot", "suggested_year": "2024", "tmdb_matches": [MEDIA[3]]}

        if path == "/api/v1/watch/home":
            cont = [WATCH[0], watch_episode(WATCH[1], 1, 3), watch_episode(WATCH[5], 2, 1)]
            return 200, {"configured": True, "billboard": WATCH[0], "rows": [
                {"key": "continue", "title": "Continue watching", "kind": "wide", "items": cont},
                {"key": "top", "title": "Top 10 in your library", "kind": "top", "items": WATCH},
                {"key": "movies", "title": "New movies", "kind": "poster", "items": [w for w in WATCH if w["type"] == "movie"]},
                {"key": "shows", "title": "New episodes", "kind": "poster", "items": [w for w in WATCH if w["type"] == "series"]},
            ]}
        if path == "/api/v1/watch/library":
            kind = query.get("type", ["movie"])[0]
            q = query.get("q", [""])[0].lower()
            rows = [w for w in WATCH if kind == "all" or w["type"] == kind]
            rows = [w for w in rows if q in w["title"].lower()] if q else rows
            return 200, {"items": rows, "total": len(rows)}
        if path.startswith("/api/v1/watch/items/") and method == "GET":
            item_id = path.split("/")[5]
            base = next((w for w in WATCH if w["id"] == item_id.split("-s")[0]), WATCH[0])
            out: dict = {"item": {**base, "cast": [{"name": "Demo Actor", "role": "Lead"}], "tagline": None, "quality": "4K", "has_subtitles": True}, "similar": [w for w in WATCH if w["id"] != base["id"]][:5]}
            if base["type"] == "series":
                season = query.get("season", ["season-1"])[0]
                number = int(season.split("-")[-1]) if season.split("-")[-1].isdigit() else 1
                out.update({"seasons": [{"id": f"season-{n}", "title": f"Season {n}", "number": n, "count": 8} for n in (1, 2)],
                            "season_id": f"season-{number}", "episodes": [watch_episode(base, number, e) for e in range(1, 9)],
                            "next_up": watch_episode(base, 1, 3)})
            return 200, out

        if path == "/api/v1/jellyfin/recently-added": return 200, {"items": MEDIA[:4]}
        if path == "/api/v1/jellyfin/now-playing": return 200, {"sessions": [{"id": "session-1", "user": "alex", "title": "Severance", "subtitle": "S02 E06 · Attila", "progress": 43, "device": "Living Room TV", "image": art("Severance")} ]}
        if path == "/api/v1/jellyfin/check-titles": return 200, {"items": [], "matches": {}}
        if path == "/api/v1/jellyfin/library-status": return 200, {"ok": True, "movies": 248, "series": 61, "episodes": 1824, "last_refresh": NOW - 1200, "cached": True}

        if path == "/api/v1/music/providers": return 200, {"providers": [{"id": "youtube", "displayName": "YouTube Music", "enabled": True, "supportsSearch": True, "supportsDownload": True}, {"id": "slskd", "displayName": "Soulseek", "enabled": True, "supportsSearch": True, "supportsDownload": True}]}
        if path in {"/api/v1/music/recommendations", "/api/v1/music/recommendations/refresh", "/api/v1/music/recommendations/seed"} or path.startswith("/api/v1/music/recommendations/playlist/"):
            return 200, {"sections": [{"id": "discover", "title": "Made for your library", "items": TRACKS[2:]}, {"id": "similar", "title": "Because you listen to M83", "items": TRACKS[:2]}], "provider": {"ok": True, "name": "ListenBrainz"}}
        if path == "/api/v1/music/recommendations/seeds": return 200, {"items": TRACKS}
        if path in {"/api/v1/music/search", "/api/v1/music/catalog/search"}: return 200, {"results": TRACKS, "items": TRACKS, "provider": "demo"}
        if path == "/api/v1/music/library/search": return 200, {"items": TRACKS[:4], "cached": True}
        if path == "/api/v1/music/queue": return 200, self.music_queue()
        if path in {"/api/v1/music/queue/pause", "/api/v1/music/queue/resume", "/api/v1/music/queue/cancel", "/api/v1/music/retry"} and method == "POST":
            rid = str(body.get("request_id") or "")
            with self.lock:
                self.paused_music = getattr(self, "paused_music", set())
                self.cancelled_music = getattr(self, "cancelled_music", set())
                if path.endswith("/pause"): self.paused_music.add(rid)
                elif path.endswith("/resume"): self.paused_music.discard(rid)
                elif path.endswith("/cancel"): self.cancelled_music.add(rid)
                else: self.cancelled_music.discard(rid)
            return 200, {"ok": True, "request_id": rid}
        if path == "/api/v1/music/request" and method == "POST":
            with self.lock:
                item = {"request_id": f"demo-music-{len(self.extra_music)+1}", "id": f"demo-music-{len(self.extra_music)+1}", "title": body.get("custom_title") or "New music request", "track": body.get("custom_title") or "New music request", "artist": body.get("artist") or "Demo artist", "status": "QUEUED", "updated_at": time.time(), "archived": False, "provider": "youtube", "type": "MUSIC"}
                self.extra_music.insert(0, item)
            return 200, {"success": True, "request_id": item["id"], "message": "Added to the demo import queue"}
        if path == "/api/v1/navidrome/songs": return 200, {"items": TRACKS[:4], "cached": True, "viewer": "demo"}
        if path.startswith("/api/v1/navidrome/similar/"):
            seed = path.rsplit("/", 1)[-1]
            return 200, {"seed": {"id": seed}, "items": [{**t, "autoplay": True, "reason": "Similar song"} for t in TRACKS if str(t.get("id")) != seed]}
        if path == "/api/v1/navidrome/recently-added": return 200, {"items": TRACKS[:4]}
        if path == "/api/v1/navidrome/now-playing": return 200, {"items": [{**TRACKS[0], "username": "sam", "player": "iPhone", "progress": 58}]}
        if path == "/api/v1/navidrome/playlists/summary": return 200, {"count": 3, "viewer": "demo"}
        if path == "/api/v1/navidrome/playlists": return 200, {"viewer": "demo", "items": [{"id": "playlist-1", "name": "Late Night Drive", "songCount": 18, "duration": 4200, "coverUrls": [art("Midnight City"), art("Space Song")]}]}
        if path.startswith("/api/v1/navidrome/playlists/"): return 200, {"item": {"id": "playlist-1", "name": "Late Night Drive", "tracks": TRACKS[:4], "tracksLoaded": True}, "success": True}

        if path == "/api/v1/books/recently-added": return 200, {"items": BOOKS[:3]}
        if path == "/api/v1/audiobooks/recently-added" or path == "/api/v1/audiobooks/library": return 200, {"items": [{**BOOKS[0], "id": "audio-1", "_kind": "audiobook", "category": "audiobooks", "duration": 57600, "progress": 36}, {**BOOKS[4], "id": "audio-2", "_kind": "audiobook", "category": "audiobooks", "duration": 43200, "progress": 0}]}
        if path == "/api/v1/books/recommendations" or path == "/api/v1/books/recommendations/seed": return 200, {"sections": [{"id": "for-you", "title": "Books you may love", "items": BOOKS[2:]}, {"id": "modern-classics", "title": "Modern classics", "items": BOOKS[:2]}], "errors": []}
        if path == "/api/v1/books/recommendations/seeds": return 200, {"items": BOOKS}
        if path == "/api/v1/books/search": return 200, {"items": BOOKS, "results": BOOKS, "source": "demo-catalogue"}
        if path == "/api/v1/books/oceanofpdf/session": return 200, {"configured": True, "valid": True, "mode": "server", "message": "Demo catalogue ready"}
        if path == "/api/v1/auth/kindle/status": return 200, {"linked": True, "kindle_email": "demo@kindle.com", "kindle_emails": [{"email": "demo@kindle.com", "linked_at": 0}], "sender_email": "pimedia@example.com", "configured": True}
        if path == "/api/v1/kobo/devices": return 200, {"items": [{"id": "kobo-1", "label": "Kobo Libra", "paired": True, "kepubify": True, "last_seen_at": NOW - 600}]}

        if path == "/api/v1/manga/sources": return 200, {"sources": [{"id": "mangakatana", "name": "MangaKatana", "enabled": True, "healthy": True}, {"id": "mgeko", "name": "MangaGeko", "enabled": True, "healthy": True}, {"id": "asurascans", "name": "Asura Scans", "enabled": True, "healthy": True}]}
        if path == "/api/v1/manga/library": return 200, {"items": MANGA[:4]}
        if path == "/api/v1/manga/recommendations": return 200, {"items": MANGA, "errors": []}
        if path == "/api/v1/manga/discover": return 200, manga_discover()
        if path == "/api/v1/manga/recommendations/seeds" or path == "/api/v1/manga/search": return 200, {"items": MANGA, "results": MANGA}
        if "/api/v1/manga/series/" in path:
            # Every chapter from 1, merged from two sources, like the real reader.
            chapters = [{"id": f"chapter-{n}", "source_id": f"chapter-{n}", "source": "mangakatana" if n > 40 else "mgeko", "chapter": str(n), "chapter_number": n, "title": f"Chapter {n}", "pages": 6, "published_at": NOW - (190-n)*86400} for n in range(190, 0, -1)]
            status = {"count": 190, "min_chapter": "1", "max_chapter": "190", "has_gap": False, "missing_ranges": [], "merged_sources": [{"source": "mangakatana", "chapter_count": 150}, {"source": "mgeko", "chapter_count": 190}]}
            if path.endswith("/chapters"): return 200, {"chapters": chapters, "cached": True, "chapter_status": status}
            return 200, {**MANGA[0], "chapters": chapters, "chapter_status": status}
        if path.startswith("/api/v1/manga/chapters/") and path.endswith("/pages"):
            chapter = path.split("/")[-2]
            return 200, {"source": "mangakatana", "chapter_id": chapter, "pages": [{"index": i, "url": art(f"{chapter} page {i + 1}")} for i in range(6)]}
        if path == "/api/v1/manga/history/duplicates": return 200, {"groups": []}

        if path == "/api/v1/files/roots": return 200, {"roots": [{"name": "media", "label": "All Media", "path": "/demo-media"}, {"name": "books", "label": "Books", "path": "/demo-media/Books"}, {"name": "my-files", "label": "My Files", "path": "/demo-media/Users/demo"}]}
        if path == "/api/v1/files/list": return 200, self.file_listing(query.get("path", [""])[0], query.get("root", ["media"])[0])
        if path == "/api/v1/files/search": return 200, {"items": self.file_listing("", "media")["items"], "results": self.file_listing("", "media")["items"]}

        if path == "/api/services/health": return 200, {"ok": True, "services": {card["id"]: {"ok": True, "status": 200, "message": "Online", "latency_ms": 10 + i * 4} for i, card in enumerate(self.service_cards())}, "checked_at": NOW, "demo": True}
        if path == "/api/services/storage": return 200, {"media": {"total_gb": 8000.0, "used_gb": 5120.0, "free_gb": 2880.0, "used_pct": 64.0, "paths": ["media", "music", "movies", "tv", "books"]}, "youtube": {"total_gb": 2000.0, "used_gb": 410.0, "free_gb": 1590.0, "used_pct": 20.5, "paths": ["youtube", "audiobooks"]}}
        if path == "/api/services/storage/categories": return 200, {"total_bytes": 5_120_000_000_000, "items": [{"name": "Movies", "bytes": 2_450_000_000_000, "count": 248}, {"name": "TV", "bytes": 1_780_000_000_000, "count": 1824}, {"name": "Music", "bytes": 520_000_000_000, "count": 14820}, {"name": "Books & Manga", "bytes": 370_000_000_000, "count": 912}]}
        if path == "/api/services/setup-info": return 200, {"services": [{**card, "url": f"http://pimedia.local:{port}"} for card, port in zip(self.service_cards(), [8096, 4533, 9091, 13378, 2283, 5050])], "tailscale": {"enabled": True, "hostname": "pimedia", "url": "http://pimedia:8009"}, "addresses": {"lan": "http://pimedia.local:8009", "demo": "http://127.0.0.1:8009"}}
        if path == "/api/v1/admin/users": return 200, {"items": [{"username": "demo", "display_name": "Demo Admin", "is_admin": True, "enabled": True, "services": {"jellyfin": True, "navidrome": True, "audiobookshelf": True, "immich": True}}, {"username": "alex", "display_name": "Alex", "is_admin": False, "enabled": True, "services": {"jellyfin": True, "navidrome": True}}, {"username": "sam", "display_name": "Sam", "is_admin": False, "enabled": True, "services": {"jellyfin": True, "audiobookshelf": True}}]}

        # Every mutation is acknowledged but remains local and ephemeral.
        if method in {"POST", "PATCH", "DELETE"}:
            return 200, {"success": True, "demo": True, "message": "Demo action completed (no real data changed)", **body}
        # Optional/secondary panels get an empty but valid response.
        return 200, {"items": [], "results": [], "queue": [], "history": [], "sections": [], "ok": True, "demo": True}

    @staticmethod
    def service_cards() -> list[dict]:
        return [
            {"id": "jellyfin", "name": "Jellyfin", "purpose": "Movies, TV, and authentication", "ok": True, "message": "Online"},
            {"id": "navidrome", "name": "Navidrome", "purpose": "Music streaming", "ok": True, "message": "Online"},
            {"id": "transmission", "name": "Transmission", "purpose": "Download queue", "ok": True, "message": "Online"},
            {"id": "audiobookshelf", "name": "Audiobookshelf", "purpose": "Audiobook playback", "ok": True, "message": "Online"},
            {"id": "immich", "name": "Immich", "purpose": "Photo library", "ok": True, "message": "Online"},
            {"id": "workout", "name": "OctaRep", "purpose": "Workout tracking", "ok": True, "message": "Online"},
        ]

    @staticmethod
    def file_listing(path: str, root: str) -> dict:
        directories = [
            {"name": "Movies", "rel": "Movies", "is_dir": True, "size": 0, "modified": NOW - 3000, "root": root},
            {"name": "TV", "rel": "TV", "is_dir": True, "size": 0, "modified": NOW - 4200, "root": root},
            {"name": "Music", "rel": "Music", "is_dir": True, "size": 0, "modified": NOW - 5200, "root": root},
            {"name": "Books", "rel": "Books", "is_dir": True, "size": 0, "modified": NOW - 6200, "root": root},
            {"name": "Audiobooks", "rel": "Audiobooks", "is_dir": True, "size": 0, "modified": NOW - 7200, "root": root},
            {"name": "YouTube", "rel": "YouTube", "is_dir": True, "size": 0, "modified": NOW - 8200, "root": root},
        ]
        files = [
            {"name": "Dune Part Two (2024).mkv", "rel": "Movies/Dune Part Two (2024).mkv", "is_dir": False, "size": 15_240_000_000, "modified": NOW - 86400, "ext": ".mkv", "root": root},
            {"name": "Project Hail Mary.epub", "rel": "Books/Andy Weir/Project Hail Mary.epub", "is_dir": False, "size": 2_840_000, "modified": NOW - 172800, "ext": ".epub", "root": root},
            {"name": "Midnight City.flac", "rel": "Music/M83/Midnight City.flac", "is_dir": False, "size": 38_400_000, "modified": NOW - 300000, "ext": ".flac", "root": root},
        ]
        items = directories if not path else files
        return {"root": root, "root_path": f"/demo-media/{root}", "path": path, "items": items}


DEMO_DATA = DemoData()


class DemoHandler(SimpleHTTPRequestHandler):
    server_version = "PiMediaDemo/1.0"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FRONTEND_ROOT), **kwargs)

    def log_message(self, fmt: str, *args) -> None:
        if getattr(self.server, "verbose", False):
            super().log_message(fmt, *args)

    def _json(self, status: int, payload: object) -> None:
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if not length:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return {}

    def _serve_api(self, method: str) -> bool:
        if not (self.path.startswith("/api/") or self.path == "/health"):
            return False
        status, payload = DEMO_DATA.response(method, self.path, self._body() if method != "GET" else {})
        self._json(status, payload)
        return True

    def _serve_art(self) -> bool:
        parsed = urlparse(self.path)
        if not parsed.path.startswith("/demo/art/"):
            return False
        label = unquote(Path(parsed.path).stem).replace("-", " ").title() or "PiMedia"
        palette = abs(hash(label)) % 360
        svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 900"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl({palette} 62% 28%)"/><stop offset="1" stop-color="hsl({(palette + 68) % 360} 72% 48%)"/></linearGradient></defs><rect width="600" height="900" rx="28" fill="url(#g)"/><circle cx="480" cy="130" r="115" fill="white" opacity=".09"/><path d="M55 650h490" stroke="white" opacity=".2"/><text x="55" y="715" fill="white" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="54" font-weight="750">{html.escape(label[:18])}</text><text x="57" y="770" fill="white" opacity=".7" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="24" letter-spacing="7">PIMEDIA DEMO</text></svg>'''.encode()
        self.send_response(200)
        self.send_header("Content-Type", "image/svg+xml")
        self.send_header("Content-Length", str(len(svg)))
        self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers()
        self.wfile.write(svg)
        return True

    def _serve_demo_index(self) -> bool:
        if urlparse(self.path).path not in {"/", "/index.html"}:
            return False
        index = (FRONTEND_ROOT / "index.html").read_text(encoding="utf-8")
        injection = '''<script>
          window.PIMEDIA_DEMO = true;
          window.EventSource = undefined;
          navigator.serviceWorker?.getRegistrations?.().then(registrations => registrations.forEach(registration => registration.unregister()));
          const payload = btoa(JSON.stringify({sub:'demo',exp:4102444800})).replace(/=/g,'').replace(/\\+/g,'-').replace(/\\//g,'_');
          localStorage.setItem('hl_token', `e30.${payload}.local-demo`);
        </script>
        <style>.pimediaDemoBadge{position:fixed;right:14px;bottom:14px;z-index:99999;padding:7px 11px;border:1px solid rgba(255,255,255,.22);border-radius:999px;background:rgba(15,18,28,.82);backdrop-filter:blur(18px);color:#fff;font:700 11px/1 -apple-system,BlinkMacSystemFont,sans-serif;letter-spacing:.08em;box-shadow:0 8px 28px rgba(0,0,0,.3)}@media(max-width:760px){.pimediaDemoBadge{bottom:82px}}</style>'''
        badge = '<div class="pimediaDemoBadge" title="All data is fictional and resets when the server stops">LOCAL · READ-ONLY DEMO</div>'
        index = index.replace("</head>", injection + "</head>", 1).replace("<body ", badge + "\n<body ", 1)
        encoded = index.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)
        return True

    def _serve_demo_app(self) -> bool:
        if urlparse(self.path).path != "/js/app.js":
            return False
        source = (FRONTEND_ROOT / "js" / "app.js").read_text(encoding="utf-8")
        source = source.replace("if ('serviceWorker' in navigator) {", "if ('serviceWorker' in navigator && !window.PIMEDIA_DEMO) {", 1)
        encoded = source.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/javascript; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)
        return True

    def do_GET(self) -> None:
        if self._serve_api("GET") or self._serve_art() or self._serve_demo_index() or self._serve_demo_app():
            return
        super().do_GET()

    def do_POST(self) -> None:
        if not self._serve_api("POST"):
            self.send_error(HTTPStatus.NOT_FOUND)

    def do_PATCH(self) -> None:
        if not self._serve_api("PATCH"):
            self.send_error(HTTPStatus.NOT_FOUND)

    def do_DELETE(self) -> None:
        if not self._serve_api("DELETE"):
            self.send_error(HTTPStatus.NOT_FOUND)


def open_browser(url: str) -> None:
    try:
        if sys.platform == "darwin":
            subprocess.Popen(["open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        elif sys.platform.startswith("linux"):
            subprocess.Popen(["xdg-open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        pass


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the complete PiMedia UI locally with safe demo data.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8009)
    parser.add_argument("--no-open", action="store_true", help="Do not open the browser automatically")
    parser.add_argument("--verbose", action="store_true", help="Print HTTP request logs")
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), DemoHandler)
    server.verbose = args.verbose
    url_host = "127.0.0.1" if args.host in {"0.0.0.0", "::"} else args.host
    url = f"http://{url_host}:{server.server_port}"
    print("\nPiMedia local demo is ready")
    print(f"  {url}")
    print("  All content is fictional; actions are read-only and reset on exit.")
    print("  Press Ctrl-C to stop.\n")
    if not args.no_open:
        threading.Timer(.35, open_browser, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
