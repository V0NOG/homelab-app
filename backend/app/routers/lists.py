from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from app.auth.deps import require_auth
from app.services import activity
from app.services import user_lists
from app.services.books import recommendations as book_recommendations

router = APIRouter()


def _owner(claims: dict) -> str:
    return user_lists.owner_key(claims)


async def _enrich_cover_items(owner: str, kind: str, lists_payload: list[dict], limit: int = 80) -> list[dict]:
    if kind not in {"books", "audiobooks"}:
        return lists_payload
    targets: list[dict] = []
    for lst in lists_payload:
        for item in lst.get("items", []):
            cover = str(item.get("coverUrl") or "")
            if item.get("title") and (not cover or "books.google." not in cover):
                targets.append(item)
                if len(targets) >= limit:
                    break
        if len(targets) >= limit:
            break
    if not targets:
        return lists_payload

    semaphore = asyncio.Semaphore(10)
    covers: dict[str, str] = {}

    async def find(item: dict) -> None:
        async with semaphore:
            cover = await book_recommendations.find_cover(
                item.get("title") or "",
                item.get("author") or "",
                item.get("isbn") or "",
            )
            if cover:
                item["coverUrl"] = cover
                covers[item["id"]] = cover

    await asyncio.gather(*(find(item) for item in targets), return_exceptions=True)
    user_lists.set_item_covers(owner, kind, covers)
    return lists_payload


@router.get("")
async def list_user_lists(kind: str, claims=Depends(require_auth)):
    owner = _owner(claims)
    try:
        # The workspace must not wait on third-party cover lookups. New items
        # are enriched when written; existing lists are returned immediately.
        return {"lists": user_lists.list_lists(owner, kind)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("")
async def create_user_list(body: dict, claims=Depends(require_auth)):
    try:
        return {"list": user_lists.create_list(_owner(claims), body.get("kind") or "", body.get("name") or "")}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/{kind}/{list_id}")
async def delete_user_list(kind: str, list_id: str, claims=Depends(require_auth)):
    if not user_lists.delete_list(_owner(claims), kind, list_id):
        raise HTTPException(status_code=404, detail="List not found")
    return {"success": True}


@router.post("/{kind}/{list_id}/rename")
async def rename_user_list(kind: str, list_id: str, body: dict, claims=Depends(require_auth)):
    try:
        lst = user_lists.rename_list(_owner(claims), kind, list_id, body.get("name") or "")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not lst:
        raise HTTPException(status_code=404, detail="List not found")
    return {"list": lst}


@router.post("/{kind}/{list_id}/items")
async def add_user_list_item(kind: str, list_id: str, body: dict, claims=Depends(require_auth)):
    owner = _owner(claims)
    try:
        lst = user_lists.add_item(
            owner,
            kind,
            list_id,
            body.get("item") if isinstance(body.get("item"), dict) else body,
            body.get("list_name") or "",
        )
        raw_item = body.get("item") if isinstance(body.get("item"), dict) else body
        source = str((raw_item if isinstance(raw_item, dict) else {}).get("source") or "")
        if source == "recommendation":
            activity.log_event(owner, "recommendations", "Added recommendation to list", lst.get("name") or kind, "ok")
        enriched = await _enrich_cover_items(owner, kind, [lst], limit=6)
        return {"list": enriched[0]}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/{kind}/{list_id}/items/{item_id}")
async def remove_user_list_item(kind: str, list_id: str, item_id: str, claims=Depends(require_auth)):
    lst = user_lists.remove_item(_owner(claims), kind, list_id, item_id)
    if not lst:
        raise HTTPException(status_code=404, detail="List item not found")
    return {"list": lst}


@router.post("/{kind}/{from_list_id}/items/{item_id}/move")
async def move_user_list_item(kind: str, from_list_id: str, item_id: str, body: dict, claims=Depends(require_auth)):
    to_list_id = str(body.get("to_list_id") or "")
    if not to_list_id:
        raise HTTPException(status_code=400, detail="to_list_id required")
    lst = user_lists.move_item(_owner(claims), kind, from_list_id, to_list_id, item_id)
    if not lst:
        raise HTTPException(status_code=404, detail="List item not found")
    return {"list": lst}


@router.post("/books/goodreads-import")
async def goodreads_import(
    file: UploadFile = File(...),
    list_name: str = Form("Goodreads"),
    claims=Depends(require_auth),
):
    name = (file.filename or "").lower()
    if not name.endswith(".csv"):
        raise HTTPException(status_code=400, detail="Upload the Goodreads CSV export file")
    raw = await file.read()
    if len(raw) > 5 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Goodreads CSV is too large")
    try:
        owner = _owner(claims)
        result = user_lists.import_goodreads_csv(owner, raw, list_name=list_name)
        activity.log_event(owner, "lists", "Goodreads list imported", f"{result.get('imported', 0)} books imported", "ok")
        enriched = await _enrich_cover_items(owner, "books", [result["list"]], limit=300)
        result["list"] = enriched[0]
        return result
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not import Goodreads CSV: {exc}")
