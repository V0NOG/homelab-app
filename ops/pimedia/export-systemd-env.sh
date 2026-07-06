#!/usr/bin/env bash
set -euo pipefail

SERVICE="${1:-torrent-api-py.service}"
OUT="${2:-/home/von/homelab-app/.env.docker}"

umask 077
python3 - "$SERVICE" "$OUT" <<'PY'
import shlex
import subprocess
import sys
from pathlib import Path

service = sys.argv[1]
out = Path(sys.argv[2])

raw = subprocess.check_output(
    ["systemctl", "show", service, "-p", "Environment", "--value"],
    text=True,
)

items = []
for token in shlex.split(raw):
    if "=" not in token:
        continue
    key, value = token.split("=", 1)
    if not key or key.startswith("_"):
        continue
    items.append((key, value))

if not items:
    raise SystemExit(f"No Environment values found for {service}")

out.parent.mkdir(parents=True, exist_ok=True)
tmp = out.with_suffix(out.suffix + ".tmp")
with tmp.open("w", encoding="utf-8") as fh:
    fh.write("# Generated from systemd. Do not commit.\n")
    for key, value in items:
        value = value.replace("\\", "\\\\").replace("\n", "\\n")
        fh.write(f"{key}={value}\n")
tmp.replace(out)
out.chmod(0o600)
print(f"Wrote {out} with {len(items)} variables")
PY
