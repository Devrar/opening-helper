from __future__ import annotations

from pathlib import Path
from typing import Literal

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from ..pgn_tree import PgnError, parse_pgn, tree_to_pgn
from ..storage import get_storage, tree_for

router = APIRouter(prefix="/api/repertoires", tags=["repertoires"])

Color = Literal["white", "black"]


def _summary(row, stats: dict | None = None) -> dict:
    tree = tree_for(row)
    lines = tree.lines()
    stats = stats if stats is not None else get_storage().line_stats(row["id"])
    keys = {l.key for l in lines}
    seen = [s for k, s in stats.items() if k in keys and s["attempts"] > 0]
    return {
        "id": row["id"],
        "name": row["name"],
        "filename": row["filename"],
        "color": row["color"],
        "created_at": row["created_at"],
        "lines": len(lines),
        "positions": len(tree.nodes),
        "lines_seen": len(seen),
        "lines_mastered": sum(1 for s in seen if s["streak"] >= 3),
        "attempts": sum(s["attempts"] for s in seen),
    }


def _get_row(rid: int):
    row = get_storage().get_repertoire(rid)
    if row is None:
        raise HTTPException(404, "repertoire not found")
    return row


@router.get("")
def list_repertoires() -> list[dict]:
    return [_summary(r) for r in get_storage().list_repertoires()]


@router.post("")
async def upload(
    files: list[UploadFile] = File(...),
    color: Color | None = Form(None),
) -> dict:
    created, errors = [], []
    storage = get_storage()
    for f in files:
        raw = await f.read()
        text = raw.decode("utf-8", errors="replace").lstrip("﻿")
        try:
            tree = parse_pgn(text)
        except PgnError as exc:
            errors.append({"filename": f.filename, "error": str(exc)})
            continue
        name = Path(f.filename or "Repertoire").stem.replace("_", " ")
        rid = storage.add_repertoire(name, f.filename, color or tree.guess_color(), text)
        created.append({**_summary(storage.get_repertoire(rid)), "warnings": tree.warnings})
    if not created and errors:
        raise HTTPException(400, {"errors": errors})
    return {"created": created, "errors": errors}


class NewRepertoire(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    color: Color


@router.post("/new")
def create_empty(req: NewRepertoire) -> dict:
    """A repertoire with no moves yet, to be built on the board."""
    storage = get_storage()
    name = req.name.strip()
    pgn = tree_to_pgn({"roots": []}, name)
    rid = storage.add_repertoire(name, f"{name}.pgn", req.color, pgn)
    return _summary(storage.get_repertoire(rid))


class TreePayload(BaseModel):
    roots: list[dict]


@router.put("/{rid}/tree")
def save_tree(rid: int, payload: TreePayload) -> dict:
    """Replace the repertoire's moves with an edited tree (regenerates its PGN).

    Training stats are keyed by move sequence, so lines that still exist keep them.
    """
    row = _get_row(rid)
    try:
        pgn = tree_to_pgn(payload.model_dump(), row["name"])
    except PgnError as exc:
        raise HTTPException(400, str(exc)) from exc
    get_storage().set_pgn(rid, pgn)
    return get_repertoire(rid)


@router.get("/{rid}")
def get_repertoire(rid: int) -> dict:
    row = _get_row(rid)
    stats = get_storage().line_stats(rid)
    tree = tree_for(row)
    return {
        **_summary(row, stats),
        "tree": tree.to_dict(),
        "line_stats": {
            k: {"attempts": s["attempts"], "perfect": s["perfect"], "mistakes": s["mistakes"],
                "streak": s["streak"], "last_seen": s["last_seen"]}
            for k, s in stats.items()
        },
    }


class RepertoirePatch(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    color: Color | None = None


def _pgn_tag(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


@router.patch("/{rid}")
def update_repertoire(rid: int, patch: RepertoirePatch) -> dict:
    row = _get_row(rid)
    storage = get_storage()
    name = None
    if patch.name is not None:
        name = patch.name.strip()
        if not name:
            raise HTTPException(400, "Name cannot be empty")
        # Keep the PGN's Event tag in step when it was the old name.
        old_tag = f'[Event "{_pgn_tag(row["name"])}"]'
        if old_tag in row["pgn"]:
            storage.set_pgn(rid, row["pgn"].replace(old_tag, f'[Event "{_pgn_tag(name)}"]'))
    storage.update_repertoire(rid, name, patch.color)
    return _summary(_get_row(rid))


@router.delete("/{rid}")
def delete_repertoire(rid: int) -> dict:
    _get_row(rid)
    get_storage().delete_repertoire(rid)
    return {"ok": True}


@router.post("/{rid}/reset-stats")
def reset_stats(rid: int) -> dict:
    _get_row(rid)
    get_storage().reset_stats(rid)
    return {"ok": True}


@router.get("/{rid}/pgn", response_class=PlainTextResponse)
def download_pgn(rid: int) -> str:
    return _get_row(rid)["pgn"]
