from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from app.auth.jwt import verify_token
from app.services import events

router = APIRouter()


def _claims_from_request(req: Request) -> dict:
    auth = (req.headers.get("Authorization") or "").strip()
    token = ""
    if auth.lower().startswith("bearer "):
        token = auth[7:].strip()
    if not token:
        token = (req.query_params.get("token") or "").strip()
    claims = verify_token(token)
    if not claims:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return claims


@router.get("/stream")
async def stream(req: Request):
    claims = _claims_from_request(req)
    owner = str(claims.get("jellyfin_id") or claims.get("sub") or "")

    async def gen():
        queue = await events.subscribe()
        try:
            yield events.format_sse({
                "id": 0,
                "kind": "hello",
                "ts": 0,
                "payload": {"owner": owner, "interval": 25},
            }, "hello")
            while True:
                if await req.is_disconnected():
                    break
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=25)
                    yield events.format_sse(event)
                except asyncio.TimeoutError:
                    yield ": heartbeat\n\n"
        finally:
            events.unsubscribe(queue)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
