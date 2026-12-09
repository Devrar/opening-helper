from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from .. import services
from ..explorer.query import ExplorerUnavailable

router = APIRouter(prefix="/api/explorer", tags=["explorer"])


def _call(fn, *args):
    try:
        return fn(*args)
    except ExplorerUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/status")
def status() -> dict:
    return services.explorer().status()


@router.get("/moves")
def moves(fen: str = Query(...)) -> dict:
    return _call(services.explorer().moves, fen)


@router.get("/history")
def history(fen: str = Query(...)) -> dict:
    return _call(services.explorer().history, fen)


@router.get("/games")
def games(fen: str = Query(...)) -> dict:
    return _call(services.explorer().games, fen)


@router.get("/game/{number}")
def game(number: int) -> dict:
    return _call(services.explorer().game, number)
