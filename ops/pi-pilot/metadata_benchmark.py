"""Synthetic metadata selection; no app lifespan, providers or real media."""
import argparse
import asyncio
from contextlib import closing
import importlib.util
import json
from pathlib import Path
import resource
import tempfile
import threading
import time
import tracemalloc
from types import SimpleNamespace
from unittest.mock import patch

from app.services.media import navidrome
from app.services.music import library_metadata


async def measure(module, root, state, mode, delay):
    settings = SimpleNamespace(app_user_data_dir=state, final_music_dir=root, music_private_root=None)
    module.get_settings = lambda: settings
    selected = []

    async def enrich(path, root, before_write=None):
        selected.append(str(path.relative_to(root)))
        return {"status": "done", "updated": False}

    async def forbidden_scan():
        raise AssertionError("Synthetic selection must not request a media scan")

    module.enrich = enrich
    with closing(module.connect()) as db:
        if mode != "fresh":
            db.executemany("INSERT INTO tracks VALUES (?,?,?,?,?)", (
                (str(path), module.revision(path), "done" if mode == "done" else "retry", time.time() + 3600, "{}")
                for path in module.library_files(root)
            ))
        db.commit()
    original_stat = Path.stat
    original_revision = module.revision
    loop_thread = threading.get_ident()
    counts = {"stat_calls": 0, "loop_stat_calls": 0}

    def stat(path, *args, **kwargs):
        counts["stat_calls"] += 1
        counts["loop_stat_calls"] += threading.get_ident() == loop_thread
        return original_stat(path, *args, **kwargs)

    def revision(path):
        if delay:
            time.sleep(delay)
        return original_revision(path)

    running = True
    gaps = []

    async def heartbeat():
        previous = time.perf_counter()
        while running:
            await asyncio.sleep(.005)
            now = time.perf_counter()
            gaps.append(max(0, now - previous - .005))
            previous = now

    ticker = asyncio.create_task(heartbeat())
    await asyncio.sleep(0)
    tracemalloc.start()
    started = time.perf_counter()
    with patch.object(Path, "stat", stat), patch.object(module, "revision", revision), patch.object(navidrome, "start_scan", forbidden_scan):
        result = await module.sync_once(limit=12, pause=0)
    elapsed = time.perf_counter() - started
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    running = False
    await ticker
    return {"mode": mode, "result": result, "selected": selected, **counts,
            "elapsed_ms": round(elapsed * 1000, 2), "python_peak_bytes": peak,
            "heartbeat_max_delay_ms": round(max(gaps, default=0) * 1000, 2),
            "process_maxrss_kib_linux": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--files", type=int, default=6000)
    parser.add_argument("--revision-delay", type=float, default=0)
    args = parser.parse_args()
    module = library_metadata
    if args.source:
        spec = importlib.util.spec_from_file_location("metadata_baseline", args.source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    with tempfile.TemporaryDirectory(prefix="atrium-metadata-benchmark-") as temporary:
        base = Path(temporary)
        root = base / "library"
        for number in range(args.files):
            folder = root / f"{number // 60:04}"
            folder.mkdir(parents=True, exist_ok=True)
            (folder / f"{number:06}.mp3").write_bytes(b"synthetic metadata fixture")
        results = [asyncio.run(measure(module, root, base / mode, mode, args.revision_delay))
                   for mode in ("fresh", "done", "retry")]
        print(json.dumps({"files": args.files, "revision_delay_seconds": args.revision_delay,
                          "samples": results}, indent=2))


if __name__ == "__main__":
    main()
