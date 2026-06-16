from functools import lru_cache
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # Auth
    jwt_secret: str = ""
    jwt_expire_minutes: int = 480
    torrent_api_key: str = ""

    # Jellyfin
    jellyfin_url: str = ""
    jellyfin_api_key: str = ""

    # Navidrome
    navidrome_url: str = ""
    navidrome_user: str = ""
    navidrome_password: str = ""

    # Audiobookshelf
    audiobookshelf_url: str = ""
    audiobookshelf_api_token: str = ""
    audiobookshelf_library_id: str = ""
    audiobookshelf_scan_timeout_seconds: float = 20.0

    # User data (navidrome credentials, etc.)
    app_user_data_dir: Path = Path("/home/von/homelab-app/user_data")

    # Media paths
    staging_base_dir: Path = Path("/mnt/media/Downloads/Torrents/_staging")
    final_movies_dir: Path = Path("/mnt/media/Movies")
    final_tv_dir: Path = Path("/mnt/media/TV")
    final_music_dir: Path = Path("/mnt/media/Music")
    final_audiobooks_dir: Path = Path("/mnt/media/Audiobooks")
    final_books_dir: Path = Path("/mnt/media/Books")
    youtube_base_dir: Path = Path("/mnt/media/YouTube")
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

    # Optional music providers
    slskd_url: str = ""
    slskd_api_key: str = ""
    slskd_username: str = ""
    slskd_download_dir: str = ""

    # Transmission
    transmission_host: str = "localhost"
    transmission_port: int = 9091

    # TMDB
    tmdb_api_key: str = ""

    # Send to Kindle (admin-configured shared SMTP sender)
    kindle_smtp_host: str = ""
    kindle_smtp_port: int = 587
    kindle_smtp_user: str = ""
    kindle_smtp_pass: str = ""
    kindle_sender_email: str = ""

    # Send to Kobo (Dropbox provider — official Kobo cloud-storage sideload path)
    # Configure a Dropbox "scoped" app (Full Dropbox access, offline token).
    # The PKCE flow does not require the app secret; it is optional for
    # confidential apps. Leave DROPBOX_APP_KEY empty to disable Kobo delivery —
    # the UI then shows a clear "provider not configured" state with setup help.
    dropbox_app_key: str = ""
    dropbox_app_secret: str = ""
    dropbox_redirect_uri: str = ""

    # Fernet key (44-char urlsafe base64) used to encrypt stored e-reader
    # provider tokens at rest. If blank, a key is derived from JWT_SECRET so
    # tokens are never stored unencrypted; set a dedicated key to rotate
    # JWT_SECRET without invalidating saved Dropbox connections.
    ereader_credential_encryption_key: str = ""

    # App
    cors_origins: str = "*"
    enable_docs: bool = False
    min_free_gb: int = 20

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")


@lru_cache
def get_settings() -> Settings:
    return Settings()
