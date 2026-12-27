from __future__ import annotations

import chess
import chess.engine
from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from .. import services
from ..live_engine import LiveSession
from ..storage import get_storage, tree_for

router = APIRouter(prefix="/api", tags=["engine"])


class AnalyseRequest(BaseModel):
    fen: str
    depth: int = Field(18, ge=1, le=40)
    multipv: int = Field(3, ge=1, le=5)


@router.post("/engine/analyse")
def analyse(req: AnalyseRequest) -> dict:
    try:
        board = chess.Board(req.fen)
    except ValueError as exc:
        raise HTTPException(400, f"invalid FEN: {exc}") from exc
    if board.is_game_over():
        return {"fen": req.fen, "lines": [], "game_over": True}
    try:
        lines = services.engine().analyse(board, req.depth, req.multipv)
    except (FileNotFoundError, chess.engine.EngineError, chess.engine.EngineTerminatedError) as exc:
        raise HTTPException(503, f"Stockfish unavailable: {exc}") from exc
    return {"fen": req.fen, "lines": lines, "game_over": False}


class CheckRequest(BaseModel):
    depth: int = Field(18, ge=6, le=30)
    nodes: list[int] | None = None  # restrict to these node ids (e.g. one line)


@router.post("/repertoires/{rid}/check")
def start_check(rid: int, req: CheckRequest) -> dict:
    row = get_storage().get_repertoire(rid)
    if row is None:
        raise HTTPException(404, "repertoire not found")
    tree = tree_for(row)
    if req.nodes and any(n < 0 or n >= len(tree.nodes) for n in req.nodes):
        raise HTTPException(400, "unknown node id")
    job = services.checks().start(rid, tree, req.depth, req.nodes)
    return job.to_dict(with_results=False)


@router.get("/check-jobs/{job_id}")
def get_check(job_id: str) -> dict:
    job = services.checks().jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "job not found")
    return job.to_dict()


@router.delete("/check-jobs/{job_id}")
def cancel_check(job_id: str) -> dict:
    job = services.checks().jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "job not found")
    job.cancel.set()
    return {"ok": True}


@router.websocket("/engine/ws")
async def live_analysis(ws: WebSocket) -> None:
    """Streaming analysis: see app/live_engine.py for the message protocol."""
    await ws.accept()

    async def send(msg: dict) -> None:
        try:
            await ws.send_json(msg)
        except Exception:
            pass  # client went away; the receive loop below ends the session

    session = LiveSession(send)
    try:
        while True:
            msg = await ws.receive_json()
            kind = msg.get("type")
            if kind == "analyse":
                try:
                    await session.analyse(str(msg.get("fen", "")), int(msg.get("multipv", 3)), int(msg.get("max_depth", 99)))
                except FileNotFoundError as exc:
                    await send({"type": "error", "message": f"Stockfish unavailable: {exc}"})
            elif kind == "stop":
                await session.stop()
    except (WebSocketDisconnect, ValueError):
        pass
    finally:
        await session.close()
