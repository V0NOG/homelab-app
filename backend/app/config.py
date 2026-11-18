import json
import logging
from functools import lru_cache
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # Auth
    jwt_secret: str = ""
    jwt_expire_minutes: int = 60 * 24 * 7
    torrent_api_key: str = ""

    # Jellyfin
    jellyfin_url: str = ""
    jellyfin_api_key: str = ""

    # Navidrome
    navidrome_url: str = ""
    navidrome_user: str = ""
    navidrome_password: str = ""
    navidrome_admin_username: str = ""
    navidrome_admin_password: str = ""
    navidrome_admin_api_prefix: str = "/api"
    navidrome_admin_timeout_seconds: float = 10.0

    # Audiobookshelf
    audiobookshelf_url: str = ""
    audiobookshelf_api_token: str = ""
    audiobookshelf_library_id: str = ""
    audiobookshelf_scan_timeout_seconds: float = 20.0

    # OctaRep / Workout internal admin API. This endpoint is bound to the
    # PiMedia host loopback interface and is not exposed by the public proxy.
    workout_admin_url: str = ""
    workout_admin_timeout_seconds: float = 10.0

    # Immich health and optional scoped administrator API integration.
    immich_url: str = ""
    immich_api_key: str = ""
    immich_email_domain: str = "pimedia.local"
    immich_admin_timeout_seconds: float = 10.0

    # User data (navidrome credentials, etc.)
    app_user_data_dir: Path = Path("/home/von/homelab-app/user_data")

    # Media paths
    media_root_dir: Path = Path("/mnt/media")
    staging_base_dir: Path = Path("/mnt/media/Downloads/Torrents/_staging")
    final_movies_dir: Path = Path("/mnt/media/Movies")
    final_tv_dir: Path = Path("/mnt/media/TV")
    final_music_dir: Path = Path("/mnt/media/Music")
    # Explicit opt-in: sends library recording identity to public catalogues.
    music_metadata_sync_enabled: bool = False
    final_audiobooks_dir: Path = Path("/mnt/media/Audiobooks")
    final_books_dir: Path = Path("/mnt/media/Books")
    youtube_oauth_client_id: str = ""
    youtube_oauth_client_secret: str = ""
    youtube_oauth_redirect_uri: str = ""
    youtube_base_dir: Path = Path("/mnt/media/YouTube")
    music_private_root: Path | None = None
    # Same shared directory as seen from Navidrome's container/host.
    navidrome_private_music_root: str = "/music-private"
    navidrome_music_root: str = "/music"
    music_legacy_owner: str = ""
    user_media_root: Path = Path("/mnt/media/Music/Users")

    # Music worker
    musicreq_base_dir: Path = Path("/home/von/music-requests")
    musicreq_ytdlp: str = "/usr/local/bin/yt-dlp"
    music_beet_bin: str = ""
    musicreq_beets: str = "/usr/local/bin/beet"
    music_beets_autotag: bool = False
    music_beets_quiet: bool = True
    music_beets_dry_run: bool = False
    music_youtube_allow_fallback_import: bool = False
    music_recommendations_enabled: bool = True
    music_recommendations_ttl_seconds: int = 1800
    music_recommendation_provider: str = ""
    music_preview_auto_search_enabled: bool = True
    music_preview_search_concurrency: int = 2
    music_preview_cache_ttl_seconds: int = 60 * 60 * 24 * 30
    music_preview_negative_cache_ttl_seconds: int = 60 * 60 * 24
    lastfm_api_key: str = ""
    listenbrainz_token: str = ""

    # Optional music providers
    slskd_url: str = ""
    slskd_api_key: str = ""
    slskd_username: str = ""
    slskd_download_dir: str = ""

    # Transmission
    transmission_host: str = "localhost"
    transmission_port: int = 9091
    # Optional RPC login; set the same values as Transmission's USER/PASS.
    transmission_username: str = ""
    transmission_password: str = ""

    # TMDB
    tmdb_api_key: str = ""
    google_books_api_key: str = ""

    # Manga tracker
    manga_update_interval_seconds: int = 6 * 60 * 60

    # Send to Kindle (admin-configured shared SMTP sender)
    kindle_smtp_host: str = ""
    kindle_smtp_port: int = 587
    kindle_smtp_user: str = ""
    kindle_smtp_pass: str = ""
    kindle_sender_email: str = ""

    # Send to Kobo (Send2Ereader-style browser receiver — no Kobo account,
    # no Dropbox, no email). The Kobo's built-in browser is the receiver.
    kobo_transfer_ttl_seconds: int = 1800        # how long a published book stays downloadable
    kobo_receiver_code_ttl_seconds: int = 1800   # how long a pairing code / receiver session lasts
    kobo_friend_link_ttl_seconds: int = 1800     # one-time remote friend links
    kobo_max_transfer_bytes: int = 200 * 1024 * 1024
    # Public HTTPS URL for remote Kobo recipients, e.g. https://kobo.example.com.
    # Leave blank for LAN-only receiver mode.
    kobo_public_base_url: str = ""
    kobo_friend_one_download: bool = True
    kobo_friend_create_window_seconds: int = 300
    kobo_friend_create_limit: int = 12
    search_jobs_dir: Path = Path("/home/von/homelab-app/runtime/search_jobs")
    # Path to the kepubify binary for optional EPUB→KEPUB conversion. Leave
    # blank to auto-detect on PATH; Kobo delivery works without it.
    kepubify_path: str = ""

    # App
    # Comma-separated origins allowed to call the API from another site (for
    # example a packaged mobile app). Empty means same-origin only.
    cors_origins: str = ""
    # Reverse proxies (hostnames or IPs, comma-separated) whose
    # X-Forwarded-For header is trusted for the client address, e.g. "proxy"
    # for the Caddy container in ops/mac. Empty trusts no one.
    trusted_proxies: str = ""
    enable_docs: bool = False
    min_free_gb: int = 20

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")


# Values saved from Settings → Environment. They live next to the per-user
# data and win over the process environment, so an admin can change a key
# without editing .env.docker on the host.
ENV_OVERRIDES_FILENAME = "env_overrides.json"
# Never editable from the UI: moving app_user_data_dir would hide the overrides
# file itself, and the binary paths are programs PiMedia executes, so letting
# the web UI point them anywhere would turn a stolen admin session into shell
# access on the host.
ENV_OVERRIDE_LOCKED = frozenset({
    "app_user_data_dir",
    "youtube_oauth_client_id",
    "youtube_oauth_client_secret",
    "youtube_oauth_redirect_uri",
    "musicreq_ytdlp",
    "musicreq_beets",
    "music_beet_bin",
    "kepubify_path",
})


# Where PiMedia's services and media live. These can be set from the UI
# while the server is being set up; once setup is finished they change only in
# the host environment, so a stolen admin session can't point Jellyfin logins
# or the file browser somewhere else.
SETUP_MARKER_FILENAME = "setup_complete"
# Written by the installer so a fresh install runs the first-run wizard even
# though its compose file already points JELLYFIN_URL at the bundled Jellyfin.
SETUP_PENDING_FILENAME = "setup_pending"


def is_setup_only(name: str) -> bool:
    field = Settings.model_fields.get(name)
    if field is None:
        return False
    return (
        name.endswith(("_url", "_dir", "_root"))
        or field.annotation is Path
        or name in {"transmission_host", "transmission_port", "trusted_proxies", "cors_origins"}
    )


def setup_marker_path(base: Settings | None = None) -> Path:
    base = base or Settings()
    return Path(base.app_user_data_dir) / "_system" / SETUP_MARKER_FILENAME


def setup_pending_path(base: Settings | None = None) -> Path:
    base = base or Settings()
    return Path(base.app_user_data_dir) / "_system" / SETUP_PENDING_FILENAME


def setup_complete(base: Settings | None = None) -> bool:
    """Setup counts as finished once an admin finishes it in the UI, or when
    the host already configures Jellyfin (every existing install does) and
    the installer hasn't asked for the first-run wizard."""
    base = base or Settings()
    if setup_marker_path(base).exists():
        return True
    return bool(base.jellyfin_url) and not setup_pending_path(base).exists()


def env_overrides_path(base: Settings | None = None) -> Path:
    base = base or Settings()
    return Path(base.app_user_data_dir) / "_system" / ENV_OVERRIDES_FILENAME


def load_env_overrides(base: Settings | None = None) -> dict[str, str]:
    try:
        raw = json.loads(env_overrides_path(base).read_text())
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        logging.getLogger("config").warning("Ignoring unreadable env overrides file")
        return {}
    if not isinstance(raw, dict):
        return {}
    fields = Settings.model_fields
    return {
        k: str(v) for k, v in raw.items()
        if k in fields and k not in ENV_OVERRIDE_LOCKED and v is not None
    }


@lru_cache
def get_settings() -> Settings:
    base = Settings()
    overrides = load_env_overrides(base)
    if not overrides:
        return base
    try:
        return Settings(**overrides)
    except Exception:
        logging.getLogger("config").exception("Env overrides failed validation; using environment only")
        return base
