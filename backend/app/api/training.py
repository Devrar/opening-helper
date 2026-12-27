from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ..storage import get_storage, tree_for
from ..training import candidates, pick

router = APIRouter(prefix="/api/training", tags=["training"])


class NextRequest(BaseModel):
    repertoire_ids: list[int] = Field(min_length=1)
    # "<repertoire id>|<line key>" of the last few lines played: not repeated right away.
    exclude: list[str] = []
    # Lines played perfectly in the current round: skipped until all lines are done.
    done: list[str] = []
    # Only lines going through this node (requires a single repertoire).
    through_node: int | None = None


class ResultRequest(BaseModel):
    repertoire_id: int
    line_key: str
    mistakes: int = Field(ge=0)


@router.post("/next")
def next_line(req: NextRequest) -> dict:
    storage = get_storage()
    if req.through_node is not None and len(req.repertoire_ids) != 1:
        raise HTTPException(400, "through_node needs exactly one repertoire")
    cands = []
    for rid in req.repertoire_ids:
        row = storage.get_repertoire(rid)
        if row is None:
            raise HTTPException(404, f"repertoire {rid} not found")
        cands += candidates(tree_for(row), rid, row["color"], storage.line_stats(rid), req.through_node)
    result = pick(cands, set(req.exclude), set(req.done))
    if result is None:
        raise HTTPException(404, "no trainable lines")
    chosen = result.candidate
    return {
        "repertoire_id": chosen.repertoire_id,
        "color": chosen.color,
        "line_key": chosen.line.key,
        "nodes": chosen.line.nodes,
        "pool_size": len(cands),
        "round_complete": result.round_complete,
        "remaining": result.remaining,
    }


@router.post("/result")
def record_result(req: ResultRequest) -> dict:
    storage = get_storage()
    if storage.get_repertoire(req.repertoire_id) is None:
        raise HTTPException(404, "repertoire not found")
    storage.record_attempt(req.repertoire_id, req.line_key, req.mistakes)
    return {"ok": True}
