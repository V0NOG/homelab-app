import asyncio
import logging
import time
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlparse

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.responses import PlainTextResponse
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.requests import Request as StarletteRequest

from app.config import get_settings
from app.routers import activity, admin, auth, books, download_covers, env_settings, events, files, jam, kobo, lists, manga, music, services, setup, torrents, watch, youtube
from app.routers import watch_together

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logging.getLogger("httpx").setLevel(logging.WARNING)
logger = logging.getLogger("main")


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    logger.info("Homelab starting — docs=%s", settings.enable_docs)
    from app.services import setup_wizard
    setup_wizard.announce_setup_code()
    from app.services import events as event_service
    event_service.set_loop(asyncio.get_running_loop())

    # Load persisted queue from disk
    from app.services.torrent import queue as dl_queue
    dl_queue.load()
    await dl_queue.recover_interrupted_moves()
    await dl_queue.reconcile_once()

    # Start Transmission status poller
    poller_task = asyncio.create_task(dl_queue.poll_loop())
    recovery_task = asyncio.create_task(dl_queue.recovery_loop())

    # Music worker (replaces bash download.sh + separate systemd service)
    from app.services.music import worker as music_worker
    music_task = await music_worker.start()
    from app.services.music import library_metadata
    music_metadata_task = asyncio.create_task(library_metadata.sync_loop())
    from app.services.music import personal_accounts
    personal_music_task = asyncio.create_task(personal_accounts.reconcile_loop())
    from app.services.music import jam
    jam_idle_task = asyncio.create_task(jam.idle_loop())

    # Prime Jellyfin library cache + hourly refresh loop
    from app.services.media import jellyfin as jf
    asyncio.create_task(jf.refresh_library_cache())

    async def _library_refresh_loop():
        while True:
            await asyncio.sleep(3600)
            await jf.refresh_library_cache()
    library_loop_task = asyncio.create_task(_library_refresh_loop())
    from app.routers.watch import watch_series_changes
    tv_metadata_task = asyncio.create_task(watch_series_changes())

    # Kobo receiver: clean up expired transfers/temp files on boot + on a loop.
    from app.services.media import kobo_receiver
    kobo_receiver.cleanup()

    async def _kobo_cleanup_loop():
        while True:
            await asyncio.sleep(300)
            try:
                kobo_receiver.cleanup()
            except Exception as e:
                logger.warning("kobo cleanup error: %s", e)
    kobo_cleanup_task = asyncio.create_task(_kobo_cleanup_loop())
    from app.services import activity as activity_service
    activity_task = asyncio.create_task(activity_service.automation_loop())

    from app.services.manga import updater as manga_updater
    manga_task = asyncio.create_task(manga_updater.update_loop())

    # Move finished movie/TV downloads when the match is unambiguous.
    from app.routers import torrents as torrents_router
    auto_move_task = asyncio.create_task(torrents_router.auto_move_loop())

    yield

    poller_task.cancel()
    recovery_task.cancel()
    music_task.cancel()
    music_metadata_task.cancel()
    personal_music_task.cancel()
    jam_idle_task.cancel()
    library_loop_task.cancel()
    tv_metadata_task.cancel()
    kobo_cleanup_task.cancel()
    activity_task.cancel()
    manga_task.cancel()
    auto_move_task.cancel()
    event_service.set_loop(None)
    logger.info("Homelab shutting down")


def create_app() -> FastAPI:
    settings = get_settings()

    app = FastAPI(
        title="Atrium",
        version="2.0.0",
        docs_url="/docs" if settings.enable_docs else None,
        redoc_url="/redoc" if settings.enable_docs else None,
        openapi_url="/openapi.json" if settings.enable_docs else None,
        lifespan=lifespan,
    )

    cors_origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
    if "*" in cors_origins:
        logger.warning("CORS_ORIGINS allows every origin. List the app's origins instead.")
    elif not cors_origins:
        logger.info("CORS_ORIGINS not set; the API only accepts same-origin browser requests.")

    class KoboPublicHostGuardMiddleware(BaseHTTPMiddleware):
        async def dispatch(self, request: StarletteRequest, call_next):
            public = (get_settings().kobo_public_base_url or "").strip()
            parsed = urlparse(public)
            public_host = (parsed.hostname or "").lower() if parsed.scheme == "https" else ""
            request_host = (request.headers.get("host") or "").split(":", 1)[0].lower()
            if public_host and request_host == public_host and not request.url.path.startswith("/kobo"):
                return PlainTextResponse("Not found", status_code=404)
            return await call_next(request)

    app.add_middleware(KoboPublicHostGuardMiddleware)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    class SecurityHeadersMiddleware(BaseHTTPMiddleware):
        async def dispatch(self, request: StarletteRequest, call_next):
            response = await call_next(request)
            path = request.url.path
            if path in {"/", "/index.html", "/sw.js", "/manifest.webmanifest"}:
                response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
            elif path.startswith(("/js/", "/css/")):
                response.headers["Cache-Control"] = (
                    "public, max-age=31536000, immutable"
                    if request.query_params.get("v")
                    else "no-cache, must-revalidate"
                )
            response.headers["X-Content-Type-Options"] = "nosniff"
            response.headers["X-Frame-Options"] = "DENY"
            response.headers["Referrer-Policy"] = "no-referrer"
            response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
            # Routes that serve user files or proxied images set a stricter
            # sandbox policy of their own; keep it.
            if "content-security-policy" in response.headers:
                return response
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; "
                "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net; "
                "style-src 'self' 'unsafe-inline'; "
                "frame-src 'self' blob:; "
                "media-src 'self' blob:; "
                "connect-src 'self' blob:; "
                "img-src 'self' data: blob: https://image.tmdb.org https://covers.openlibrary.org https://books.google.com https://*.googleusercontent.com https://books.googleusercontent.com https://m.media-amazon.com https://images-na.ssl-images-amazon.com https://archive.org https://*.archive.org https://coverartarchive.org https://*.coverartarchive.org https://lastfm.freetls.fastly.net https://i.scdn.co https://*.scdn.co https://e-cdns-images.dzcdn.net https://cdns-images.dzcdn.net https://cdn-images.dzcdn.net https://*.dzcdn.net https://resources.tidal.com https://meo.comick.pictures https://*.comick.pictures https://www.mgeko.cc https://imgsrv4.com https://imgsrv5.com https://mgekocdn.com https://cdn.mangageko.com https://*.mangageko.com https://mangakatana.com https://*.mangakatana.com https://asurascans.com https://*.asurascans.com https://hivetoons.org https://*.hivetoons.org https://hivetoon.com https://*.hivetoon.com https://is1-ssl.mzstatic.com https://is2-ssl.mzstatic.com https://is3-ssl.mzstatic.com https://is4-ssl.mzstatic.com https://is5-ssl.mzstatic.com https://i.ytimg.com https://yt3.ggpht.com;"
            )
            return response

    app.add_middleware(SecurityHeadersMiddleware)

    class RequestTimingMiddleware(BaseHTTPMiddleware):
        async def dispatch(self, request: StarletteRequest, call_next):
            started = time.perf_counter()
            response = await call_next(request)
            elapsed_ms = (time.perf_counter() - started) * 1000
            response.headers["Server-Timing"] = f"app;dur={elapsed_ms:.1f}"
            from app.services import request_metrics
            request_metrics.record(request.method, request.url.path, response.status_code, elapsed_ms)
            if request.url.path.startswith("/api/") and elapsed_ms >= 750:
                logger.warning("slow request method=%s path=%s status=%s duration_ms=%.1f", request.method, request.url.path, response.status_code, elapsed_ms)
            return response

    app.add_middleware(RequestTimingMiddleware)
    app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=5)

    app.include_router(auth.router, prefix="/api/v1/auth", tags=["auth"])
    app.include_router(activity.router, prefix="/api/v1/activity", tags=["activity"])
    app.include_router(admin.router, prefix="/api/v1/admin", tags=["admin"])
    app.include_router(books.router, prefix="/api/v1/books", tags=["books"])
    app.include_router(events.router, prefix="/api/v1/events", tags=["events"])
    app.include_router(kobo.router, prefix="/api/v1/kobo", tags=["kobo"])
    app.include_router(kobo.receiver_router, tags=["kobo"])
    app.include_router(manga.router, prefix="/api/v1/manga", tags=["manga"])
    app.include_router(torrents.router, prefix="/api/v1/torrents", tags=["torrents"])
    app.include_router(download_covers.router, prefix="/api/v1/downloads", tags=["torrents"])
    app.include_router(lists.router, prefix="/api/v1/lists", tags=["lists"])
    app.include_router(files.router, prefix="/api/v1/files", tags=["files"])
    app.include_router(music.router, prefix="/api/v1/music", tags=["music"])
    app.include_router(jam.router, prefix="/api/v1/music/jams", tags=["music"])
    app.include_router(youtube.router, prefix="/api/v1/youtube", tags=["youtube"])
    app.include_router(watch.router, prefix="/api/v1/watch", tags=["watch"])
    app.include_router(watch_together.router, prefix="/api/v1/watch-together", tags=["watch"])
    app.include_router(services.router, tags=["services"])
    app.include_router(env_settings.router, tags=["admin"])
    app.include_router(setup.router)

    # Serve frontend (built last so it doesn't shadow API routes)
    frontend_dir = Path(__file__).parent.parent / "frontend"
    if not frontend_dir.is_dir():
        # Local repo layout is backend/app + ../frontend; deployed PiMedia is
        # app + frontend. Support both without changing production paths.
        frontend_dir = Path(__file__).parent.parent.parent / "frontend"
    if frontend_dir.is_dir():
        app.mount("/", StaticFiles(directory=str(frontend_dir), html=True), name="static")
    else:
        logger.warning("Frontend directory not found at %s", frontend_dir)

    return app


app = create_app()
