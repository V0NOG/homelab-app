"""Run sequential, identical baseline/current fixtures in the isolated container."""
import argparse
import json
from pathlib import Path
import statistics
import subprocess
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", default="203e944")
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--files", type=int, default=6000)
    parser.add_argument("--revision-delay", type=float, default=.0002)
    args = parser.parse_args()
    if args.repeats < 1 or args.files < 1 or args.revision_delay < 0:
        parser.error("Require positive repeats/files and nonnegative delay")
    repo = Path(__file__).resolve().parents[2]
    baseline = subprocess.check_output(
        ["git", "show", f"{args.baseline}:backend/app/services/music/library_metadata.py"], cwd=repo)
    samples = {"baseline": [], "current": []}
    with tempfile.TemporaryDirectory(prefix="atrium-pilot-", dir="/tmp") as temporary:
        Path(temporary, "baseline.py").write_bytes(baseline)
        for _ in range(args.repeats):
            for label in samples:
                command = ["docker", "compose", "-f", "ops/pi-pilot/compose.yml", "run", "--rm",
                           "--volume", f"{temporary}:/baseline:ro", "tests",
                           "ops/pi-pilot/metadata_benchmark.py", "--files", str(args.files),
                           "--revision-delay", str(args.revision_delay)]
                if label == "baseline":
                    command.extend(["--source", "/baseline/baseline.py"])
                samples[label].append(json.loads(subprocess.check_output(command, cwd=repo)))
            for before, after in zip(samples["baseline"][-1]["samples"], samples["current"][-1]["samples"]):
                assert before["result"] == after["result"]
                assert before["selected"] == after["selected"]
    medians = {}
    for label, runs in samples.items():
        medians[label] = {}
        for index, mode in enumerate(("fresh", "done", "retry")):
            medians[label][mode] = {
                metric: statistics.median(run["samples"][index][metric] for run in runs)
                for metric in ("stat_calls", "loop_stat_calls", "elapsed_ms", "python_peak_bytes", "heartbeat_max_delay_ms")
            }
    print(json.dumps({"baseline_ref": args.baseline, "equivalent": True,
                      "medians": medians, "runs": samples}, indent=2))


if __name__ == "__main__":
    main()
