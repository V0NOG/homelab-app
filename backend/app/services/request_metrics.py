"""Small in-process request timing buffer for operational diagnostics."""
from __future__ import annotations

from collections import deque
from time import time

_MAX_EVENTS = 200
_events: deque[dict] = deque(maxlen=_MAX_EVENTS)


def record(method: str, path: str, status: int, duration_ms: float) -> None:
    if not path.startswith("/api/"):
        return
    _events.append({
        "ts": int(time()),
        "method": method,
        "path": path,
        "status": status,
        "duration_ms": round(duration_ms, 1),
    })


def summary(limit: int = 80) -> dict:
    rows = list(_events)[-max(1, min(limit, _MAX_EVENTS)):]
    slow = sorted(rows, key=lambda row: row["duration_ms"], reverse=True)[:12]
    average = round(sum(row["duration_ms"] for row in rows) / len(rows), 1) if rows else 0
    return {"count": len(rows), "average_ms": average, "slowest": slow, "recent": rows[-20:]}
