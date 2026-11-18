# Move Atrium from the Mac to PiNAS + pimedia

The transfer keeps accounts, service databases, media, settings and private
library assignments. Navidrome/Jellyfin/Immich/Audiobookshelf/Transmission run
on PiNAS. Atrium, OctaRep and the optional book browser run on pimedia. It uses
fresh deployment directories and leaves the old installations untouched.

The Pis are currently offline. The scripts are prepared and tested locally;
no Pi deployment has been attempted. Hardware, ARM image availability and the
actual NAS export must be checked when the machines are available.

## Prepare now

```sh
python3 ops/portable/transfer.py prepare ~/Documents/Atrium-Portable-Source
```

This copies the current working source, including local fixes, and excludes
credentials, signing keys and generated binaries. This is not a data backup.

## Capture the current system when ready to move

Use a destination with space for the full media collection and service state:

```sh
python3 ops/portable/transfer.py export /Volumes/Transfer/Atrium-Snapshot
```

The export pauses the Mac's media writers, copies their state and mounted
media, exports Immich's PostgreSQL database logically, then restarts the
services even if copying fails. Expect downtime for the copy. The snapshot
contains credentials: keep it on private/encrypted storage. Only a completed
snapshot gets a `snapshot.json` completion marker. Never commit it.

Export and restore preserve hard links within the private music tree, so users
share audio storage while retaining separate library paths. Use a transfer
filesystem that supports hard links (such as APFS, ext4 or Btrfs); an unsupported
filesystem stops the transfer instead of silently expanding shared music into
duplicate copies. Copying the snapshot between drives must also preserve hard
links, for example with `rsync -aH`.

## Restore on PiNAS

Install Docker with Compose v2 and Python 3.10+. Copy the whole snapshot to
PiNAS. Choose **new** data and media paths with enough space; use the UID/GID
that owns your NAS files. This command restores and starts the services:

```sh
sudo python3 Atrium-Snapshot/source/ops/portable/transfer.py restore Atrium-Snapshot \
  --role nas --data /srv/atrium --media /srv/atrium-media \
  --nas-host pinas.local --uid 1000 --gid 1000 --start
```

The restore refuses an existing media directory or portable Immich database.
Existing services on the same ports must be stopped before starting this new
stack. Do not delete their data. Omitting `--start` stages files and validates
Compose; run Compose manually only after restoring the Immich dump as well.

## Restore on pimedia

The included storage helper creates the restricted NFS export and persistent
mount automatically. Install `nfs-kernel-server` on PiNAS and `nfs-common` on
pimedia first. Supply their actual LAN names or addresses when available.

On PiNAS, after restoring:

```sh
sudo python3 /srv/atrium/source/ops/portable/storage.py share \
  --peer pimedia.local --directory /srv/atrium-media
```

On pimedia:

```sh
sudo python3 Atrium-Snapshot/source/ops/portable/storage.py mount \
  --peer pinas.local --export /srv/atrium-media --directory /mnt/media
```

The helper preserves existing exports/fstab entries and refuses conflicting
mounts. App restore also verifies the path is a mounted restored media share;
it never silently writes downloads to the Pi's SD card.

```sh
sudo python3 Atrium-Snapshot/source/ops/portable/transfer.py restore Atrium-Snapshot \
  --role app --data /srv/atrium --media /mnt/media \
  --nas-host pinas.local --uid 1000 --gid 1000 --start
```

Atrium builds from the included source; service addresses and storage paths
are rewritten automatically. The original Jellyfin accounts and Navidrome
links continue to work. New Atrium users automatically receive a private
Navidrome library and non-admin listening account. Administrator playback uses
a separate listener. Credentials for the service administrator stay separate.

Open `http://pimedia.local:8009`, then update the server address in the iOS and
Android apps. Check one existing and one new user's library before retiring
the Mac. The source deployment and snapshot remain available for rollback.
OctaRep starts fresh on this layout because the current Mac stack has no
OctaRep database. Original Pi-only OctaRep data is not included in a Mac export.
