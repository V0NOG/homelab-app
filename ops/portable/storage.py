#!/usr/bin/env python3
"""Configure the dedicated PiNAS NFS export or persistent pimedia mount."""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess


def host(value):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]*', value):
        raise ValueError('Use a single LAN hostname or IPv4 address')
    return value


def location(value):
    path = Path(value).resolve()
    if str(path) == '/' or re.search(r'[\s#,:()\\]', str(path)):
        raise ValueError('Use a dedicated absolute directory without spaces or NFS special characters')
    return path


def configure(role, peer, directory, export=None):
    if os.geteuid() != 0:
        raise ValueError('Run this storage setup with sudo on the target Pi')
    peer, directory = host(peer), location(directory)
    if role == 'share':
        if not shutil.which('exportfs'):
            raise ValueError('Install nfs-kernel-server on PiNAS first')
        if not (directory / 'PrivateMusic').is_dir():
            raise ValueError('Restore the NAS media snapshot first')
        target = Path('/etc/exports.d/atrium.exports')
        content = f'{directory} {peer}(rw,sync,no_subtree_check,root_squash)\n'
        if target.exists() and target.read_text() != content:
            raise ValueError('An Atrium export already exists with different settings')
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)
        subprocess.run(['exportfs', '-ra'], check=True)
    else:
        if not shutil.which('mount.nfs'):
            raise ValueError('Install nfs-common on pimedia first')
        export = location(export)
        source = f'{peer}:{export}'
        if directory.exists() and any(directory.iterdir()) and not os.path.ismount(directory):
            raise ValueError('Mount destination contains local files; choose an empty directory')
        directory.mkdir(parents=True, exist_ok=True)
        if os.path.ismount(directory):
            existing = subprocess.check_output(['findmnt', '-n', '-o', 'SOURCE', '--target', str(directory)], text=True).strip()
            if existing != source:
                raise ValueError('A different share is already mounted here')
        else:
            subprocess.run(['mount', '-t', 'nfs', '-o', 'rw,hard', source, str(directory)], check=True)
        if not (directory / 'PrivateMusic').is_dir():
            raise ValueError('Mounted share is not the restored Atrium media')
        fstab = Path('/etc/fstab')
        content = fstab.read_text()
        line = f'{source} {directory} nfs rw,hard,_netdev,x-systemd.automount 0 0'
        existing = [x for x in content.splitlines() if x.strip() and not x.lstrip().startswith('#') and len(x.split()) >= 2 and x.split()[1] == str(directory)]
        if existing and existing != [line]:
            raise ValueError('Existing fstab entry differs; left it unchanged')
        if not existing:
            backup = Path('/etc/fstab.atrium-before')
            if not backup.exists(): shutil.copy2(fstab, backup)
            with fstab.open('a') as output: output.write('\n' + line + '\n')
        subprocess.run(['systemctl', 'daemon-reload'], check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('role', choices=['share', 'mount'])
    parser.add_argument('--peer', required=True, help='pimedia host for share; PiNAS host for mount')
    parser.add_argument('--directory', required=True)
    parser.add_argument('--export', help='NAS export directory (mount only)')
    args = parser.parse_args()
    if args.role == 'mount' and not args.export: parser.error('--export is required for mount')
    try: configure(args.role, args.peer, args.directory, args.export)
    except ValueError as exc: parser.exit(1, f'{exc}\n')
