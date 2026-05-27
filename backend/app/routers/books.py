"""
Books router — Anna's Archive (default) and Libgen search.
"""
import logging
from dataclasses import asdict

from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth.deps import require_auth
from app.services.books import anna, libgen

logger = logging.getLogger("routers.books")
router = APIRouter()


@router.get("/search")
async def books_search(
    q: str = Query("", max_length=200),
    limit: int = Query(25, ge=1, le=100),
    source: str = Query("anna"),
    _user=Depends(require_auth),
):
    q = q.strip()
    if not q:
        raise HTTPException(status_code=400, detail="Query required")
    if source == "libgen":
        results = await libgen.search(q, limit=limit)
    else:
        results = await anna.search(q, limit=limit)
    return {
        "results": [asdict(r) for r in results],
        "count": len(results),
        "query": q,
        "source": source,
    }
