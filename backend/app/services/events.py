from __future__ import annotations

import asyncio
import json
import time
from itertools import count
from typing import Any

_loop: asyncio.AbstractEventLoop | None = None
_subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
_seq = count(1)


def set_loop(loop: asyncio.AbstractEventLoop | None) -> None:
    global _loop
    _loop = loop


def _event(kind: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "id": next(_seq),
        "kind": str(kind or "event")[:80],
        "ts": time.time(),
        "payload": payload or {},
    }


def _deliver(event: dict[str, Any]) -> None:
    dead: list[asyncio.Queue[dict[str, Any]]] = []
    for queue in list(_subscribers):
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:
            dead.append(queue)
    for queue in dead:
        _subscribers.discard(queue)


def publish(kind: str, payload: dict[str, Any] | None = None) -> None:
    event = _event(kind, payload)
    try:
        loop = _loop or asyncio.get_running_loop()
    except RuntimeError:
        return
    if loop.is_closed():
        return
    try:
        loop.call_soon_threadsafe(_deliver, event)
    except RuntimeError:
        pass


def format_sse(event: dict[str, Any], event_name: str | None = None) -> str:
    name = event_name or event.get("kind") or "message"
    return (
        f"id: {event.get('id', '')}\n"
        f"event: {name}\n"
        f"data: {json.dumps(event, separators=(',', ':'), ensure_ascii=False)}\n\n"
    )


async def subscribe() -> asyncio.Queue[dict[str, Any]]:
    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=100)
    _subscribers.add(queue)
    return queue


def unsubscribe(queue: asyncio.Queue[dict[str, Any]]) -> None:
    _subscribers.discard(queue)
