#!/bin/sh
set -eu

DEMO_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec python3 "$DEMO_DIR/server.py" "$@"
