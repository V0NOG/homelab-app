#!/usr/bin/env python3
"""Prepare source, snapshot the Mac, and restore to a fresh split Pi deployment.

Requires Python 3.10+, Docker Compose v2, and an already mounted NAS share on
an app-only host. Never connects to the Pis or changes the old deployment.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

REPO = Path(__file__).resolve().parents[2]
STATE = {
    'mac-pimedia': {'/data/user_data': 'pimedia/user_data', '/data/runtime': 'pimedia/runtime',
                    '/data/music-requests': 'pimedia/music-requests', '/home/von/.config/beets': 'pimedia/beets'},
    'mac-navidrome': {'/data': 'navidrome'},
    'mac-jellyfin': {'/config': 'jellyfin/config'},
    'mac-audiobookshelf': {'/config': 'audiobookshelf/config', '/metadata': 'audiobookshelf/metadata'},
    'mac-transmission': {'/config': 'transmission'},
}


def run(args, **kwargs):
    return subprocess.run([str(x) for x in args], check=True, **kwargs)


def fresh(path):
    path = path.expanduser().resolve()
    if path.exists():
        raise ValueError(f'Target already exists; choose a new directory: {path}')
    path.mkdir(parents=True, mode=0o700)
    return path


def copy_tree(source, target):
    if not source.is_dir():
        raise ValueError(f'Missing source directory: {source}')
    # No symlinks: snapshots must be self contained, not host-path references.
    for root, dirs, files in os.walk(source):
        if any((Path(root) / name).is_symlink() for name in dirs + files):
            raise ValueError(f'Symlink in source; resolve it before transferring: {root}')
    copied = {}

    def copy_file(src, dst):
        info = os.stat(src)
        identity = info.st_dev, info.st_ino
        with tempfile.TemporaryDirectory(prefix='.atrium-copy-', dir=Path(dst).parent) as temporary:
            pending = Path(temporary) / 'file'
            if identity in copied:
                os.link(copied[identity], pending)
            else:
                shutil.copy2(src, pending)
            os.replace(pending, dst)
        copied[identity] = dst
        return dst

    shutil.copytree(source, target, dirs_exist_ok=True, copy_function=copy_file)


def prepare(target, repo=REPO):
    target = fresh(target)
    names = run(['git', '-C', repo, 'ls-files', '-z', '--cached', '--others', '--exclude-standard',
                 '--', 'backend', 'frontend', 'ops', 'mobile', '.dockerignore'], capture_output=True).stdout.decode().split('\0')
    for name in names:
        if not name:
            continue
        path = Path(name)
        if any(part.startswith('.env') or part in {'.git', 'node_modules', '__pycache__', 'DerivedData', 'build'} for part in path.parts):
            continue
        if path.suffix.lower() in {'.pem', '.key', '.p12', '.mobileprovision', '.pyc', '.db', '.sqlite', '.apk', '.ipa'}:
            continue
        source = repo / path
        if source.is_symlink() or not source.is_file():
            continue
        destination = target / 'source' / path
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)
    (target / 'README.txt').write_text('Source only. Run ops/portable/transfer.py export on the Mac when ready to move.\n')
    return target


def inspect(name):
    return json.loads(run(['docker', 'inspect', name], capture_output=True).stdout)[0]


def export(target, repo=REPO):
    target = prepare(target, repo)
    names = list(STATE) + ['mac-immich-server', 'mac-immich-database']
    containers = {name: inspect(name) for name in names}
    mounts = {name: {m['Destination']: Path(m['Source']) for m in value['Mounts']} for name, value in containers.items()}
    # Capture effective app configuration, including values supplied by Compose.
    config = dict(item.split('=', 1) for item in containers['mac-pimedia']['Config']['Env'] if '=' in item)
    db_env = dict(item.split('=', 1) for item in containers['mac-immich-database']['Config']['Env'] if '=' in item)
    config['IMMICH_DB_PASSWORD'] = db_env['POSTGRES_PASSWORD']
    config['IMMICH_VERSION'] = containers['mac-immich-server']['Config']['Image'].rsplit(':', 1)[-1]
    (target / 'configuration.json').write_text(json.dumps(config))
    (target / 'configuration.json').chmod(0o600)
    stopped = []
    try:
        for name in names:
            if name != 'mac-immich-database' and containers[name]['State']['Running']:
                run(['docker', 'stop', name], stdout=subprocess.DEVNULL)
                stopped.append(name)
        for name, directories in STATE.items():
            for source, relative in directories.items():
                copy_tree(mounts[name][source], target / 'appdata' / relative)
        media = mounts['mac-pimedia']
        copy_tree(media['/mnt/media'], target / 'media')
        for folder in ['Music', 'Movies', 'TV']:
            key = '/mnt/media/' + folder
            if key in media:
                copy_tree(media[key], target / 'media' / folder)
        copy_tree(mounts['mac-immich-server']['/data'], target / 'media' / 'Immich')
        with (target / 'immich.dump').open('wb') as output:
            run(['docker', 'exec', 'mac-immich-database', 'pg_dump', '-U', 'postgres', '-d', 'immich', '-Fc'], stdout=output)
        (target / 'snapshot.json').write_text(json.dumps({'version': 1, 'complete': True}))
    finally:
        for name in reversed(stopped):
            run(['docker', 'start', name], stdout=subprocess.DEVNULL)
    return target


def compose(source, data, role, *args, **kwargs):
    return run(['docker', 'compose', '--env-file', data / '.env', '-f', source / 'ops/portable' / f'compose.{role}.yml', *args], **kwargs)


def env_text(values):
    # Compose single-quoted values are literal: preserve dollars and spaces.
    lines = []
    for key, value in values.items():
        if not key.replace('_', '').isalnum() or '\n' in str(value) or '\r' in str(value):
            raise ValueError('Invalid configuration entry')
        value = str(value).replace("'", "\\'")
        lines.append(f"{key}='{value}'")
    return '\n'.join(lines) + '\n'


def restore(snapshot, target, media, host, role, uid, gid, start=False):
    snapshot = snapshot.resolve()
    manifest = json.loads((snapshot / 'snapshot.json').read_text())
    if manifest != {'version': 1, 'complete': True}:
        raise ValueError('Snapshot is incomplete or unsupported')
    if not host or any(char not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-' for char in host):
        raise ValueError('NAS host must be a hostname or IPv4 address')
    media = media.expanduser().resolve()
    if role == 'app' and (not os.path.ismount(media) or not (media / 'PrivateMusic').is_dir()):
        raise ValueError('Mount the restored NAS media share first; app restore refuses an empty local substitute')
    if role == 'nas' and media.exists():
        raise ValueError('NAS media destination must be new; existing media is never overwritten')
    target = fresh(target)
    copy_tree(snapshot / 'source', target / 'source')
    source = target / 'source'
    folders = ['pimedia'] if role == 'app' else ['jellyfin', 'transmission', 'navidrome', 'audiobookshelf']
    for folder in folders:
        copy_tree(snapshot / 'appdata' / folder, target / 'appdata' / folder)
    if role == 'nas':
        copy_tree(snapshot / 'media', media)
    values = json.loads((snapshot / 'configuration.json').read_text())
    # Drop image-specific runtime variables and normalize all storage/service paths.
    values = {k: v for k, v in values.items() if k not in {'PATH', 'PYTHON_VERSION', 'PYTHON_SHA256', 'HOSTNAME', 'HOME'}}
    values.update(ATRIUM_DATA=str(target), ATRIUM_MEDIA=str(media), NAS_HOST=host, PUID=str(uid), PGID=str(gid),
                  FINAL_MUSIC_DIR='/mnt/media/Music', USER_MEDIA_ROOT='/mnt/media/Music/Users',
                  MUSIC_PRIVATE_ROOT='/mnt/media/PrivateMusic', NAVIDROME_PRIVATE_MUSIC_ROOT='/music-private',
                  APP_USER_DATA_DIR='/data/user_data', MUSICREQ_BASE_DIR='/data/music-requests',
                  JELLYFIN_URL=f'http://{host}:8096', NAVIDROME_URL=f'http://{host}:4533',
                  TRANSMISSION_HOST=host, TRANSMISSION_PORT='9091',
                  AUDIOBOOKSHELF_URL=f'http://{host}:13378', IMMICH_URL=f'http://{host}:2283',
                  WORKOUT_ADMIN_URL='http://workout-api:5050')
    (target / '.env').write_text(env_text(values))
    (target / '.env').chmod(0o600)
    for path in [target, *(target / 'appdata').rglob('*')]:
        if os.geteuid() == 0:
            os.chown(path, uid, gid)
    if role == 'nas':
        for folder in ['Music', 'PrivateMusic', 'Movies', 'TV', 'Audiobooks', 'Books', 'Podcasts', 'Downloads/Torrents', 'Immich']:
            (media / folder).mkdir(parents=True, exist_ok=True)
        if os.geteuid() == 0:
            for path in [media, *media.rglob('*')]:
                os.chown(path, uid, gid)
    compose(source, target, role, 'config', '--quiet')
    if start:
        if role == 'nas':
            exists = subprocess.run(['docker', 'volume', 'inspect', 'atrium-immich-postgres'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
            if exists:
                raise ValueError('Portable Immich database already exists; refusing to overwrite it')
            compose(source, target, role, 'up', '-d', '--wait', 'immich-database')
            with (snapshot / 'immich.dump').open('rb') as dump:
                run(['docker', 'exec', '-i', 'atrium-immich-database', 'pg_restore', '--exit-on-error', '-U', 'postgres', '-d', 'immich'], stdin=dump)
        compose(source, target, role, 'up', '-d', '--build', '--wait')
    print(f'Prepared {role} deployment at {target}; source installation unchanged.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    for command in ['prepare', 'export']:
        sub.add_parser(command).add_argument('destination', type=Path)
    p = sub.add_parser('restore')
    p.add_argument('snapshot', type=Path)
    p.add_argument('--data', type=Path, required=True)
    p.add_argument('--media', type=Path, required=True)
    p.add_argument('--nas-host', required=True)
    p.add_argument('--role', choices=['nas', 'app'], required=True)
    p.add_argument('--uid', type=int, default=1000)
    p.add_argument('--gid', type=int, default=1000)
    p.add_argument('--start', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    if args.command == 'prepare': print(prepare(args.destination))
    elif args.command == 'export': print(export(args.destination))
    else: restore(args.snapshot, args.data, args.media, args.nas_host, args.role, args.uid, args.gid, args.start)


if __name__ == '__main__':
    try: main()
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        print(f'Transfer stopped: {type(exc).__name__}. Check paths, Docker access and destination state; source services are restarted after export.', file=sys.stderr)
        sys.exit(1)
