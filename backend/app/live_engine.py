"""Live (streaming) Stockfish analysis over a WebSocket, like the analysis board on Lichess.

Each browser connection gets its own Stockfish process. The client sends the
position to analyse; the engine searches without a fixed depth and the server
streams the current best lines several times a second as the search deepens.
Sending a new position stops the current search at once and starts the next.

Protocol (JSON messages):
    client -> {"type": "analyse", "fen": str, "multipv": 1-5, "max_depth": int}
    client -> {"type": "stop"}
    server -> {"type": "info", "fen", "depth", "seldepth", "nodes", "nps", "time",
               "done": bool, "lines": [{"cp", "mate", "depth", "pv_uci", "pv_san"}]}
    server -> {"type": "error", "message": str}
"""

from __future__ import annotations

import asyncio
import time

import chess
import chess.engine

from .config import settings

UPDATE_INTERVAL = 0.2  # seconds between streamed updates
MAX_DEPTH_CAP = 99


def _line(board: chess.Board, info: dict) -> dict | None:
    pv = info.get("pv")
    score = info.get("score")
    if not pv or score is None:
        return None
    b = board.copy(stack=False)
    sans = []
    for mv in pv[:16]:
        if not b.is_legal(mv):
            break
        sans.append(b.san(mv))
        b.push(mv)
    white = score.white()
    return {
        "cp": white.score(),
        "mate": white.mate(),
        "depth": info.get("depth"),
        "pv_uci": [m.uci() for m in pv[: len(sans)]],
        "pv_san": sans,
    }


class LiveSession:
    def __init__(self, send) -> None:
        self._send = send  # async callable taking a dict
        self._engine: chess.engine.UciProtocol | None = None
        self._transport: asyncio.SubprocessTransport | None = None
        self._task: asyncio.Task | None = None
        self._analysis: chess.engine.AnalysisResult | None = None
        self._lock = asyncio.Lock()

    async def _ensure_engine(self) -> chess.engine.UciProtocol:
        if self._engine is None:
            self._transport, self._engine = await chess.engine.popen_uci(settings.stockfish_bin)
            await self._engine.configure({"Threads": settings.engine_threads, "Hash": settings.engine_hash_mb})
        return self._engine

    async def analyse(self, fen: str, multipv: int, max_depth: int) -> None:
        async with self._lock:
            await self._stop_current()
            try:
                board = chess.Board(fen)
            except ValueError:
                await self._send({"type": "error", "message": f"invalid FEN: {fen}"})
                return
            if board.is_game_over():
                await self._send({"type": "info", "fen": fen, "depth": 0, "done": True, "lines": [], "game_over": True})
                return
            engine = await self._ensure_engine()
            multipv = max(1, min(5, multipv, board.legal_moves.count()))
            limit = chess.engine.Limit(depth=max(1, min(max_depth, MAX_DEPTH_CAP)))
            self._analysis = await engine.analysis(board, limit, multipv=multipv)
            self._task = asyncio.create_task(self._stream(board, fen, self._analysis))

    async def _stream(self, board: chess.Board, fen: str, analysis: chess.engine.AnalysisResult) -> None:
        last_sent = 0.0
        last_depth = 0
        try:
            async for info in analysis:
                if "pv" not in info:
                    continue
                now = time.monotonic()
                depth = info.get("depth", 0)
                # Throttle, but always report as soon as a new depth is complete.
                if now - last_sent < UPDATE_INTERVAL and depth <= last_depth:
                    continue
                await self._send(self._message(board, fen, analysis, done=False))
                last_sent, last_depth = now, max(last_depth, depth)
            # Search finished (max depth reached): send the final state.
            await self._send(self._message(board, fen, analysis, done=True))
        except (asyncio.CancelledError, chess.engine.AnalysisComplete):
            pass
        except chess.engine.EngineTerminatedError:
            self._engine = None
            await self._send({"type": "error", "message": "Stockfish stopped unexpectedly"})

    def _message(self, board: chess.Board, fen: str, analysis: chess.engine.AnalysisResult, done: bool) -> dict:
        lines = [l for l in (_line(board, info) for info in analysis.multipv) if l]
        main = analysis.info
        return {
            "type": "info",
            "fen": fen,
            "depth": main.get("depth"),
            "seldepth": main.get("seldepth"),
            "nodes": main.get("nodes"),
            "nps": main.get("nps"),
            "time": main.get("time"),
            "done": done,
            "lines": lines,
        }

    async def _stop_current(self) -> None:
        if self._analysis is not None:
            self._analysis.stop()
        if self._task is not None:
            try:
                await asyncio.wait_for(self._task, timeout=2)
            except (asyncio.TimeoutError, asyncio.CancelledError):
                self._task.cancel()
        self._analysis = None
        self._task = None

    async def stop(self) -> None:
        async with self._lock:
            await self._stop_current()

    async def close(self) -> None:
        await self.stop()
        if self._engine is not None:
            try:
                await asyncio.wait_for(self._engine.quit(), timeout=2)
            except Exception:
                if self._transport is not None:
                    self._transport.close()
            self._engine = None
