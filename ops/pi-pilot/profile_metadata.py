"""Synthetic scan profiling. Run inside the existing network-disabled pilot runner.

Each sample gets a new process. Timings include instrumentation overhead; operation
timings are inclusive and must not be added together. No app lifespan is started.
"""
import argparse
import asyncio
from collections import defaultdict
from contextlib import closing, ExitStack
import hashlib
import importlib.metadata
import json
import platform
from pathlib import Path
import resource
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import tracemalloc
from types import SimpleNamespace
from unittest.mock import patch

from app.services.media import navidrome
from app.services.music import library_metadata as module


async def sample(args, base):
    root = base / 'library'
    for number in range(args.files):
        folder = root / f'{number // 60:04}'
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f'{number:06}.mp3').write_bytes(b'synthetic fixture')
    module.get_settings = lambda: SimpleNamespace(
        app_user_data_dir=base / 'state', final_music_dir=root, music_private_root=None)
    with closing(module.connect()) as db:
        if args.mode != 'fresh':
            db.executemany('INSERT INTO tracks VALUES (?,?,?,?,?)', (
                (str(p), module.revision(p), args.mode, time.time() + 3600, '{}')
                for p in module.library_files(root)))
        db.commit()
    selected = []

    async def enrich(path, root, before_write=None):
        selected.append(str(path.relative_to(root)))
        return {'status': 'done', 'updated': False}

    def forbidden(*args, **kwargs):
        raise AssertionError('Network and provider calls forbidden')

    metrics = defaultdict(lambda: {'calls': 0, 'wall_ms': 0., 'thread_cpu_ms': 0., 'loop_calls': 0})
    loop_thread = threading.get_ident()
    def timed(name, function, *pos, **kw):
        wall, cpu = time.perf_counter(), time.thread_time()
        try:
            return function(*pos, **kw)
        finally:
            elapsed, used = time.perf_counter() - wall, time.thread_time() - cpu
            row = metrics[name]
            row['calls'] += 1
            row['wall_ms'] += elapsed * 1000
            row['thread_cpu_ms'] += used * 1000
            row['loop_calls'] += threading.get_ident() == loop_thread

    class Cursor(sqlite3.Cursor):
        def fetchone(self):
            return timed('sqlite_fetchone', super().fetchone)

    class Connection(sqlite3.Connection):
        def execute(self, *pos, **kw):
            return timed('sqlite_execute', self.cursor(factory=Cursor).execute, *pos, **kw)
        def commit(self):
            return timed('sqlite_commit', super().commit)
        def close(self):
            return timed('sqlite_close', super().close)

    original_connect, original_stat = sqlite3.connect, Path.stat
    original_files, original_revision = module.library_files, module.revision
    def connect(*pos, **kw):
        return timed('sqlite_connect', original_connect, *pos, factory=Connection, **kw)
    def stat(path, *pos, **kw):
        return timed('path_stat', original_stat, path, *pos, **kw)
    def files(root):
        iterator = original_files(root)
        while True:
            path = timed('enumeration_next', next, iterator, None)
            if path is None:
                return
            yield path
    def revision(path):
        def read():
            if args.revision_delay:
                time.sleep(args.revision_delay)
            return original_revision(path)
        return timed('revision', read)

    # An intentional local SQLite exclusive lock isolates lock waiting from CPU.
    ready = threading.Event()
    holder = None
    if args.sqlite_lock_ms:
        def hold():
            with closing(original_connect(module.state_dir() / 'progress.sqlite3')) as db:
                db.execute('BEGIN EXCLUSIVE')
                ready.set()
                time.sleep(args.sqlite_lock_ms / 1000)
                db.rollback()
        holder = threading.Thread(target=hold)
        holder.start()
        if not ready.wait(5):
            raise RuntimeError('Lock fixture did not become ready')

    running, gaps = True, []
    async def heartbeat():
        previous = time.perf_counter()
        while running:
            await asyncio.sleep(.005)
            now = time.perf_counter()
            gaps.append(max(0, now - previous - .005) * 1000)
            previous = now
    ticker = asyncio.create_task(heartbeat())
    await asyncio.sleep(0)
    rss_before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if args.trace:
        tracemalloc.start()
    started, cpu = time.perf_counter(), time.process_time()
    with ExitStack() as stack:
        for owner, name, replacement in (
            (module, 'enrich', enrich), (navidrome, 'start_scan', forbidden),
            (socket.socket, 'connect', forbidden), (socket.socket, 'connect_ex', forbidden),
            (sqlite3, 'connect', connect), (Path, 'stat', stat),
            (module, 'library_files', files), (module, 'revision', revision)):
            stack.enter_context(patch.object(owner, name, replacement))
        result = await module.sync_once(limit=12, pause=0)
    wall_ms, cpu_ms = (time.perf_counter() - started) * 1000, (time.process_time() - cpu) * 1000
    peak = tracemalloc.get_traced_memory()[1] if args.trace else None
    if args.trace:
        tracemalloc.stop()
    rss_after = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    running = False
    await ticker
    if holder:
        holder.join()
    assert result == {'checked': min(12, args.files) if args.mode == 'fresh' else 0,
                      'updated': 0, 'scan_requested': False}, result
    expected = [f'{n // 60:04}/{n:06}.mp3' for n in range(min(12, args.files))] if args.mode == 'fresh' else []
    assert selected == expected, selected
    rss_unit = 1 if sys.platform == 'darwin' else 1024
    return {'mode': args.mode, 'trace': args.trace, 'revision_delay_s': args.revision_delay,
            'sqlite_lock_ms': args.sqlite_lock_ms, 'files': args.files, 'result': result,
            'selected': selected, 'wall_ms': wall_ms, 'cpu_ms': cpu_ms,
            'wall_minus_cpu_ms': wall_ms - cpu_ms,
            'rss_process_peak_bytes': None if args.trace else rss_after * rss_unit,
            'rss_pre_scan_highwater_bytes': None if args.trace else rss_before * rss_unit,
            'python_traced_peak_bytes': peak, 'loop_max_lag_ms': max(gaps, default=0),
            'loop_samples': len(gaps), 'operations': dict(metrics)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--suite', action='store_true')
    parser.add_argument('--mode', choices=['fresh', 'done', 'retry'], default='fresh')
    parser.add_argument('--files', type=int, default=6000)
    parser.add_argument('--repeats', type=int, default=3)
    parser.add_argument('--trace', action='store_true')
    parser.add_argument('--revision-delay', type=float, default=0)
    parser.add_argument('--sqlite-lock-ms', type=float, default=0)
    parser.add_argument('--sample-timeout', type=float, default=60)
    args = parser.parse_args()
    if args.files < 1 or args.repeats < 1 or min(args.revision_delay, args.sqlite_lock_ms) < 0:
        parser.error('Require positive files/repeats and nonnegative waits')
    if not args.suite:
        with tempfile.TemporaryDirectory(prefix='atrium-profile-') as temporary:
            print(json.dumps(asyncio.run(sample(args, Path(temporary)))))
        return
    samples, commands = [], []
    for trace, delay, lock, repeats in [(False, 0, 0, args.repeats),
                                       (False, .0002, 0, args.repeats),
                                       (False, 0, 100, args.repeats), (True, 0, 0, 1)]:
        for repeat in range(repeats):
            for mode in ('fresh', 'done', 'retry'):
                command = [sys.executable, __file__, '--mode', mode, '--files', str(args.files),
                           '--revision-delay', str(delay), '--sqlite-lock-ms', str(lock)]
                if trace:
                    command.append('--trace')
                commands.append(command)
                print(f'Start sample {len(commands)}: {mode}, trace={trace}, delay={delay}, lock={lock}', file=sys.stderr, flush=True)
                row = json.loads(subprocess.check_output(command, text=True, timeout=args.sample_timeout))
                row['repeat'] = repeat + 1
                samples.append(row)
                print(json.dumps({'checkpoint': row}), file=sys.stderr, flush=True)
    print(json.dumps({'python': sys.version, 'platform': platform.platform(),
                      'sqlite': sqlite3.sqlite_version,
                      'packages': {d.metadata['Name']: d.version for d in importlib.metadata.distributions()},
                      'module_sha256': hashlib.sha256(Path(module.__file__).read_bytes()).hexdigest(),
                      'harness_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                      'cgroup': {p: Path('/sys/fs/cgroup', p).read_text().strip()
                                 for p in ('cpu.max', 'memory.max', 'memory.swap.max')},
                      'commands': commands, 'samples': samples}, indent=2))


if __name__ == '__main__':
    main()
