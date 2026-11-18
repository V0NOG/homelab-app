"""Preview or apply catalog metadata repairs to existing music files."""

import argparse
import asyncio
import json
import os
import re
import shutil
import tempfile
from dataclasses import asdict, replace
from pathlib import Path

from app.services.music import album_groups, tagger
from app.services.music.track_identity import (
    _split_artist_title, canonicalize, clean_youtube_title, known_album, strip_matching_artist_prefix,
)

AUDIO_FORMATS = {".mp3", ".m4a", ".flac"}


def file_revision(info: os.stat_result) -> tuple[int, int, int, int, int]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_nlink


_LEGACY_UPLOADER = "unofficial remasters"
_LEGACY_SUFFIX = re.compile(r"\s*\(unofficial remaster\)\s*$", re.I)


def legacy_identity(path: Path, artist: str, title: str) -> tuple[str, str] | None:
    if tagger._match_key(artist) != _LEGACY_UPLOADER:
        return None
    file_artist, file_title = _split_artist_title(path.stem)
    tag_artist, tag_title = _split_artist_title(title)
    clean_title = _LEGACY_SUFFIX.sub("", file_title).strip()
    if (file_artist and tagger._artist_key(file_artist) != _LEGACY_UPLOADER and clean_title
            and (not tag_artist or tagger._artist_key(file_artist) == tagger._artist_key(tag_artist))
            and tagger._match_key(clean_title) == tagger._match_key(_LEGACY_SUFFIX.sub("", tag_title))):
        return file_artist, clean_title
    return None


async def repair_track(path: Path, root: Path, backup_dir: Path | None,
                       library: album_groups.AlbumIndex | None = None, *,
                       local_albums_only: bool = False, migration: bool = False,
                       identity_override: tuple[str, str, str] | None = None) -> dict:
    relative = path.relative_to(root)
    result = {"file": str(relative)}
    if path.is_symlink() or not path.resolve().is_relative_to(root) or not path.is_file():
        return {**result, "status": "skipped", "reason": "not a regular file inside the music root"}

    before_stat = path.stat()
    if before_stat.st_nlink > 1:
        return {**result, "status": "skipped", "reason": "file has hard links"}

    current = await asyncio.to_thread(tagger._read_audio_metadata, path)
    if identity_override:
        artist, title, album = identity_override
        checked = {**current, "artist": artist, "title": title, "album": album or current["album"]}
        result.update(before=current, after=checked, match="confirmed identity",
                      changes=[field for field in checked if current[field] != checked[field]])
        if not result["changes"]:
            return {**result, "status": "unchanged"}
        if backup_dir is None:
            return {**result, "status": "preview"}
        return await asyncio.to_thread(
            write_repair, path, before_stat, backup_dir / relative, result, requested_tags=identity_override,
        )
    legacy = legacy_identity(path, current["artist"], current["title"]) if not local_albums_only else None
    local_title = current["title"] if local_albums_only else strip_matching_artist_prefix(current["title"], current["artist"])
    if path.suffix.lower() == ".mp3":
        artist, title = await asyncio.to_thread(tagger._read_artist_title, path)
    else:
        artist = clean_youtube_title(current["artist"])
        title = clean_youtube_title(current["title"])
    # Preserve the requested performance when the YouTube title cleaner
    # strips an edition marker such as "(Live)" or "(Radio Edit)".
    version = canonicalize(title=current["title"])["canonical_version"]
    if version and not canonicalize(title=title)["canonical_version"]:
        title += f" ({version})"
    if legacy:
        artist, title = legacy
        local_title = title
    current_album = await asyncio.to_thread(album_groups.read, path)
    lookup_error = ""
    match = None
    group = album_groups.choose(current_album, artist, None, library, source=path) if library else None
    duration = 0.0
    complete = bool(current["artist"] and local_title and known_album(current["album"]))
    if migration and tagger._match_key(current["artist"]) == _LEGACY_UPLOADER and not legacy:
        return {**result, "status": "review", "reason": "legacy uploader tag could not be confirmed from the filename", "before": current}
    check_catalog = not complete or (not migration and not legacy)
    if not group and check_catalog:
        if local_albums_only:
            return {**result, "status": "unchanged"}
        duration = await asyncio.to_thread(tagger._duration, path)
        if not (artist and title and duration):
            return {**result, "status": "skipped", "reason": "missing artist, title or audio duration"}
        try:
            match = await tagger._mb_lookup(
                artist, title, album=known_album(current["album"]), duration=duration, report_unavailable=True,
            )
        except tagger.CatalogUnavailable as exc:
            lookup_error = str(exc)
        if match and library:
            group = album_groups.choose(current_album, artist, match, library, source=path)
    if not match and not group and not legacy and local_title == current["title"]:
        if not check_catalog:
            return {**result, "status": "unchanged"}
        return {**result, "status": "review", "reason": lookup_error or "no confident catalog match",
                "before": current, "duration_seconds": round(duration, 1)}

    checked = dict(current)
    release_mbid = match["release_mbid"] if match else ""
    if match and not group:
        if tagger._artist_key(current["artist"]) != tagger._artist_key(match["artist"]):
            checked["artist"] = match["artist"]
        checked.update(title=match["recording_title"], album=match["album"] or current["album"])
    if legacy:
        checked["artist"] = artist
        if not group and tagger._match_key(current_album.album_artist) == _LEGACY_UPLOADER:
            group = replace(current_album, album=checked["album"], album_artist=artist,
                            release_mbid=release_mbid or current_album.release_mbid)
    if local_title != current["title"]:
        checked["title"] = local_title
    if group:
        checked["album"] = group.album
        current.update(asdict(current_album))
        checked.update(asdict(group))
        # Downloaded and local editions can have different artwork IDs.
        release_mbid = group.release_mbid
    result.update(before=current, after=checked, release_mbid=release_mbid,
                  match="existing album" if group else match.get("match_kind", "catalog") if match else "artist prefix",
                  changes=[field for field in checked if checked[field] != current[field]])
    if lookup_error or (legacy and not known_album(checked["album"])):
        result["catalog_review"] = lookup_error or "no confident album match"
    if not group and known_album(current["album"]) and checked["album"] != current["album"]:
        return {**result, "status": "review", "reason": "catalog match is on a different release"}
    if migration and not result["changes"]:
        return {**result, "status": "unchanged"}
    if backup_dir is None:
        return {**result, "status": "preview"}

    if file_revision(path.stat()) != file_revision(before_stat):
        return {**result, "status": "review", "reason": "file changed during lookup"}
    artwork = await tagger._fetch_art(release_mbid) if release_mbid and not local_albums_only else None
    if not artwork and current == checked:
        return {**result, "status": "unchanged", "artwork": "catalog cover unavailable"}

    requested_tags = (artist if legacy else "", local_title if local_title != current["title"] else "", "") if group else (
        checked["artist"] if match or legacy else "", checked["title"], checked["album"] if match else "",
    )
    return await asyncio.to_thread(
        write_repair, path, before_stat, backup_dir / relative, result,
        requested_tags=requested_tags, group=group, artwork=artwork,
    )


def write_repair(path: Path, before_stat: os.stat_result, backup: Path, result: dict, *,
                 requested_tags: tuple[str, str, str], group: album_groups.AlbumTags | None = None,
                 artwork: bytes | None = None) -> dict:
    with tempfile.TemporaryDirectory(prefix=".atrium-repair-", dir=path.parent) as temporary:
        staged = Path(temporary) / path.name
        shutil.copy2(path, staged)
        if group:
            album_groups.write(staged, group)
        if any(requested_tags) and not tagger._write_tags(staged, *requested_tags):
            raise OSError("could not write audio tags")
        if artwork and not tagger._embed(staged, artwork):
            raise OSError("could not embed the catalog cover")
        if path.is_symlink() or file_revision(path.stat()) != file_revision(before_stat):
            raise OSError("file changed before it could be replaced")

        backup.parent.mkdir(parents=True, exist_ok=True)
        # An exclusive backup protects the original across repeated runs.
        try:
            output = backup.open("xb")
        except FileExistsError:
            return {**result, "status": "review", "reason": "an original already exists at the backup path"}
        try:
            with output, path.open("rb") as source:
                shutil.copyfileobj(source, output)
                output.flush()
                os.fsync(output.fileno())
            shutil.copystat(path, backup)
        except OSError:
            backup.unlink(missing_ok=True)
            raise

        if path.is_symlink() or file_revision(path.stat()) != file_revision(before_stat):
            raise OSError("file changed after it was backed up")
        os.replace(staged, path)
    return {**result, "status": "updated", "artwork": "embedded" if artwork else "retained"}


async def run(root: Path, paths: list[Path], backup_dir: Path | None, scan: bool, *,
              local_albums_only: bool = False, migration: bool = False, identity_override: tuple[str, str, str] | None = None) -> int:
    library = None if identity_override else await asyncio.to_thread(album_groups.AlbumIndex, root)
    updated = failed = album_matches = reviews = previews = skipped = 0
    for index, path in enumerate(paths):
        if index and not local_albums_only and not migration:
            await asyncio.sleep(1.1)
        try:
            result = await repair_track(path, root, backup_dir, library, local_albums_only=local_albums_only,
                                        migration=migration, identity_override=identity_override)
        except (OSError, ValueError) as exc:
            result = {"file": str(path.relative_to(root)), "status": "error", "reason": str(exc)}
        if not (local_albums_only or migration) or result["status"] != "unchanged":
            print(json.dumps(result, ensure_ascii=False), flush=True)
        album_matches += result.get("match") == "existing album"
        updated += result["status"] == "updated"
        failed += result["status"] == "error"
        previews += result["status"] == "preview"
        reviews += result["status"] == "review" or bool(result.get("catalog_review"))
        skipped += result["status"] == "skipped"
    if updated and scan:
        from app.services.media import navidrome
        scanned = await navidrome.start_scan()
        print(json.dumps({"library_scan_requested": scanned}), flush=True)
        failed += not scanned
    if local_albums_only or migration:
        summary = {"files_checked": len(paths), "album_matches": album_matches, "updated": updated, "errors": failed}
        if migration:
            summary.update(previews=previews, reviews=reviews, skipped=skipped)
        print(json.dumps(summary), flush=True)
    return 1 if failed else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True, help="music directory mounted in Atrium")
    parser.add_argument("--limit", type=int, default=10, help="maximum files to inspect, or 0 for all")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--migration", action="store_true",
                      help="scan a NAS library, using the catalog only for incomplete tags")
    mode.add_argument("--local-albums-only", action="store_true",
                        help="report only local album repairs without calling external catalogs")
    parser.add_argument("--apply", action="store_true", help="write matched tags instead of previewing")
    parser.add_argument("--backup-dir", type=Path, help="directory for copies of original files")
    parser.add_argument("--scan", action="store_true", help="request one Navidrome scan after applying")
    parser.add_argument("--file", type=Path, help="one audio file relative to the music root")
    parser.add_argument("--set-artist", help="confirmed artist for --file")
    parser.add_argument("--set-title", help="confirmed title for --file")
    parser.add_argument("--set-album", help="optional confirmed album for --file")
    args = parser.parse_args()

    root = args.root.resolve()
    if not root.is_dir() or args.limit < 0:
        parser.error("provide an existing music directory and a nonnegative limit")
    if args.apply and not args.backup_dir:
        parser.error("--apply needs --backup-dir")
    backup = args.backup_dir.resolve() if args.apply else None
    if backup and (backup.is_relative_to(root) or root.is_relative_to(backup)):
        parser.error("the backup directory must be separate from the music directory")

    if any(value is not None for value in (args.file, args.set_artist, args.set_title, args.set_album)):
        artist, title = (args.set_artist or "").strip(), (args.set_title or "").strip()
        if args.file is None or args.migration:
            parser.error("provide --file for a single-track repair")
        if args.local_albums_only and any(value is not None for value in (args.set_artist, args.set_title, args.set_album)):
            parser.error("--local-albums-only uses the existing tags and does not accept manual overrides")
        if not args.local_albums_only and not (artist and title):
            parser.error("provide --set-artist and --set-title for a manual repair")
        path = root / args.file
        if args.file.is_absolute() or ".." in args.file.parts or not path.resolve().is_relative_to(root):
            parser.error("provide a file relative to the music root")
        if not path.is_file() or path.is_symlink() or path.suffix.lower() not in AUDIO_FORMATS:
            parser.error("provide an existing MP3, FLAC or M4A file")
        if args.local_albums_only:
            return asyncio.run(run(root, [path], backup, args.scan, local_albums_only=True))
        album = known_album(args.set_album or "")
        if args.set_album is not None and not album:
            parser.error("provide a known album name for --set-album")
        return asyncio.run(run(root, [path], backup, args.scan, identity_override=(artist, title, album)))

    paths = sorted(
        path for path in root.rglob("*")
        if path.suffix.lower() in AUDIO_FORMATS and path.is_file()
        and not any(part.startswith(".atrium-repair-") for part in path.relative_to(root).parts)
    )
    return asyncio.run(run(root, paths[:args.limit] if args.limit else paths, backup, args.scan,
                           local_albums_only=args.local_albums_only, migration=args.migration))


if __name__ == "__main__":
    raise SystemExit(main())
