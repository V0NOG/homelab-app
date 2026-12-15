"""Offline rehearsal models, not production guards or a hardware benchmark.

Run: python3 -B ops/pi-pilot/three_pi_rehearsal.py
Standard library only. No application imports, paths, sockets, subprocesses,
environment reads, mounts, device access, or disk-backed databases.
"""

import math
import sqlite3
import unittest
from collections import Counter
from dataclasses import dataclass, replace


def finite_nonnegative(*values):
    return all(math.isfinite(v) and v >= 0 for v in values)


def capacity_ok(peak_mbps, background_mb_s, measured_mb_s):
    """Decimal units; throughput must be measured with background load active."""
    if not finite_nonnegative(*peak_mbps, background_mb_s, measured_mb_s):
        return False
    demand = sum(peak_mbps) / 8 + background_mb_s
    return measured_mb_s > 0 and measured_mb_s >= 1.5 * demand


def memory_ok(total_mib, reserve_mib, limits_mib):
    values = (total_mib, reserve_mib, *limits_mib)
    return (finite_nonnegative(*values) and total_mib > 0
            and reserve_mib > 0 and all(v > 0 for v in limits_mib)
            and sum(limits_mib) + reserve_mib <= total_mib)


@dataclass(frozen=True)
class Mount:
    source: str
    target: str
    fs_type: str
    writable: bool


def mount_ok(expected, observed):
    # Exact tuple, not merely "directory exists" or an NFS-looking pathname.
    return (bool(expected.source) and bool(expected.target)
            and expected.fs_type in {'nfs', 'nfs4'} and observed == expected)


def local_state_ok(fs_types):
    # Deliberately restrictive model; unknown types need an explicit review.
    return bool(fs_types) and all(t in {'ext4', 'xfs', 'btrfs'} for t in fs_types)


def one_owner_per_job(required_jobs, owners):
    # Count (job, instance) entries across both old and candidate deployments.
    counts = Counter(job for job, _instance in owners)
    return set(counts) == set(required_jobs) and all(n == 1 for n in counts.values())


def roles_ok(placements):
    return (placements.get('media') == 'PiNAS'
            and placements.get('atrium') == 'PiMedia'
            and placements.get('home-assistant') == 'HA'
            and all(host != 'HA' for service, host in placements.items()
                    if service != 'home-assistant'))


def image_ok(platform, digest, exact_release_tested):
    prefix = 'sha256:'
    suffix = digest.removeprefix(prefix)
    return (platform == 'linux/arm64' and digest.startswith(prefix)
            and len(suffix) == 64 and all(c in '0123456789abcdef' for c in suffix)
            and exact_release_tested is True)


def rollback_ok(new_writers_stopped, delta_preserved, delta_reconciled,
                restore_verified, old_release_available):
    return all(v is True for v in (new_writers_stopped, delta_preserved,
                                   delta_reconciled, restore_verified,
                                   old_release_available))


class RehearsalChecks(unittest.TestCase):
    def test_r01_nfs_headroom_boundary(self):
        # Two 100 Mbps streams plus 40 MB/s background = 65 MB/s; gate 97.5.
        self.assertTrue(capacity_ok([100, 100], 40, 97.5))
        self.assertFalse(capacity_ok([100, 100], 40, 97.49))

    def test_r02_slow_link_and_scan_overlap_fail(self):
        self.assertFalse(capacity_ok([100, 100], 0, 12.5))
        self.assertTrue(capacity_ok([100, 100], 0, 50))
        self.assertFalse(capacity_ok([100, 100], 40, 50))

    def test_r03_missing_or_invalid_capacity_fails(self):
        for value in (0, -1, float('nan'), float('inf')):
            self.assertFalse(capacity_ok([100], 0, value))
        self.assertFalse(capacity_ok([-100], 0, 100))

    def test_r04_memory_reserve_and_overcommit(self):
        core = [1024, 1536, 384, 512, 256, 128, 768]
        self.assertEqual(sum(core), 4608)
        self.assertTrue(memory_ok(8192, 2048, core))
        self.assertFalse(memory_ok(8192, 2048, core + [2048, 1536, 1024, 256]))
        self.assertFalse(memory_ok(8192, 0, core))
        self.assertFalse(memory_ok(8192, 2048, [float('nan')]))

    def test_r05_mount_identity_exact_match(self):
        expected = Mount('fixture-nas:/media', '/fixture/media', 'nfs4', False)
        self.assertTrue(mount_ok(expected, expected))
        for observed in (None, replace(expected, source='other:/media'),
                         replace(expected, target='/fixture/fallback'),
                         replace(expected, fs_type='ext4'),
                         replace(expected, writable=True)):
            self.assertFalse(mount_ok(expected, observed))

    def test_r06_sqlite_local_only(self):
        self.assertTrue(local_state_ok(['ext4', 'ext4']))
        for types in ([], ['unknown'], ['nfs4'], ['ext4', 'cifs'], ['nfs']):
            self.assertFalse(local_state_ok(types))

    def test_r07_exactly_one_job_owner(self):
        jobs = ['torrent', 'music', 'metadata', 'reconcile', 'jam', 'library',
                'tv', 'kobo', 'automation', 'manga', 'auto-move']
        owners = [(job, 'candidate') for job in jobs]
        self.assertTrue(one_owner_per_job(jobs, owners))
        self.assertFalse(one_owner_per_job(jobs, owners + [('music', 'old')]))
        self.assertFalse(one_owner_per_job(jobs, owners[:-1]))
        self.assertFalse(one_owner_per_job(jobs, owners + [('unknown', 'old')]))

    def test_r08_home_assistant_independent(self):
        roles = {'media': 'PiNAS', 'atrium': 'PiMedia', 'home-assistant': 'HA'}
        self.assertTrue(roles_ok(roles))
        self.assertFalse(roles_ok(dict(roles, immich='HA')))
        self.assertFalse(roles_ok(dict(roles, atrium='PiNAS')))

    def test_r09_image_evidence_requires_exact_arm64_release(self):
        digest = 'sha256:' + 'a' * 64  # Synthetic identifier, not a real image.
        self.assertTrue(image_ok('linux/arm64', digest, True))
        self.assertFalse(image_ok('linux/amd64', digest, True))
        self.assertFalse(image_ok('linux/arm64', 'latest', True))
        self.assertFalse(image_ok('linux/arm64', digest, False))

    def test_r10_rollback_requires_stop_and_delta_reconciliation(self):
        self.assertTrue(rollback_ok(True, True, True, True, True))
        for missing in range(5):
            gates = [True] * 5
            gates[missing] = False
            self.assertFalse(rollback_ok(*gates))

    def test_r11_sqlite_backup_restore_and_user_progress(self):
        # Exercises SQLite's backup API on fictional, memory-only data. It does
        # not test WAL sidecars, filesystem locking or any application service.
        source = sqlite3.connect(':memory:')
        backup = sqlite3.connect(':memory:')
        restored = sqlite3.connect(':memory:')
        try:
            source.execute('CREATE TABLE progress (viewer TEXT, title TEXT, seconds INT)')
            source.executemany('INSERT INTO progress VALUES (?, ?, ?)',
                               [('alice', 'fixture-film', 123), ('bob', 'fixture-film', 9)])
            source.commit()
            source.backup(backup)
            source.execute("UPDATE progress SET seconds=140 WHERE viewer='alice'")
            source.commit()
            backup.backup(restored)
            self.assertEqual(restored.execute('PRAGMA integrity_check').fetchone(), ('ok',))
            self.assertEqual(restored.execute('SELECT * FROM progress ORDER BY viewer').fetchall(),
                             [('alice', 'fixture-film', 123), ('bob', 'fixture-film', 9)])
            # A restored snapshot loses later writes without explicit delta handling.
            self.assertEqual(source.execute("SELECT seconds FROM progress WHERE viewer='alice'").fetchone(), (140,))
        finally:
            restored.close()
            backup.close()
            source.close()


if __name__ == '__main__':
    unittest.main(verbosity=2)
