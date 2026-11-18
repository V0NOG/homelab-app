# Persistent music metadata

Navidrome indexes audio-file tags; Atrium's browsing artwork cache does not update those tags by itself. The library metadata worker closes this gap for existing and new MP3, FLAC and M4A files in `final_music_dir` and `music_private_root`.

The worker is disabled by default. Set `MUSIC_METADATA_SYNC_ENABLED=true` only after the library owner authorizes sending artist, title, album and duration to MusicBrainz, iTunes and artwork providers. It then processes bounded batches at startup and between imports. Artist, title, recording variant and duration must match MusicBrainz or the secondary iTunes catalogue. It writes the verified song/artist/album, album artist, release date and identifiers, plus genre and track/disc positions when supplied for the matched edition. Other tags remain intact. Different tagged album editions and uncertain identities are deferred for review. Missing credits or lyrics are never invented.

Covers are downloaded, validated and embedded in the file. Successful file revisions need no subsequent API requests. Provider failures retain existing artwork and retry later; changes to a file trigger a new check. API outages therefore do not erase already-persisted titles or artwork. Music not yet confidently matched still keeps its existing metadata.

Files are staged beside the original, verified, backed up and atomically replaced. Audio is not transcoded. Hard-linked library paths use copy-on-write so a repair cannot alter a different user's open file or a legacy file outside the configured roots. Each pathname is repaired independently. This can use additional space; original backups are deliberately retained.

The journal and originals live under `APP_USER_DATA_DIR/_system/music-metadata/`. `progress.sqlite3` records `done`, `retry` or `review` for each path and revision. `originals/` contains the original bytes, organized by a hash of the music root and the relative pathname. Never delete originals as part of a cache cleanup. Restoring an original is an explicit file restoration followed by a Navidrome scan.

A repair batch invalidates Atrium's cover/catalogue caches and requests a Navidrome scan. Failed scan requests remain journaled across restarts. A `music.changed` event refreshes open library views without restarting playback. Navidrome is configured to prefer embedded art over directory images on the Mac, installer and portable NAS configurations. Browser cover URLs use revision 3; responses revalidate within a minute rather than pinning a pre-scan cover for a week.

The worker begins after 15 seconds, checks up to 12 eligible files per pass, then waits a minute. Lookups are paced and successful revisions are skipped on later passes. Unmatched/unavailable providers retry after six hours; conflicting releases or missing duration retry after 30 days. The first repair of a large library is gradual, not a synchronous migration. Logs report counts, without track names.

Tests use synthetic catalogue identities and real MP3/FLAC/M4A files. They verify decoded PCM integrity, embedded art/tags, retained custom tags, original backups, hard-link isolation, provider outages, interrupted writes and rescan recovery. Physical listening and the accuracy of each real provider match are separate checks.
