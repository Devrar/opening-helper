"""Stockfish analysis: live position analysis and repertoire checks.

Scores are always reported from White's point of view, in centipawns, or as
mate-in-N (positive: White mates). Single-PV evaluations are cached in the
app database so re-checking a repertoire is fast.
"""

from __future__ import annotations

import threading
import time
import uuid
from dataclasses import dataclass, field

import chess
import chess.engine

from .config import settings
from .pgn_tree import RepertoireTree
from .storage import Storage

MATE_CP = 10_000

# Thresholds (centipawn loss for the side that moved), same spirit as Lichess.
FLAGS = [(300, "blunder"), (100, "mistake"), (50, "inaccuracy")]


def _open_engine() -> chess.engine.SimpleEngine:
    engine = chess.engine.SimpleEngine.popen_uci(settings.stockfish_bin)
    engine.configure({"Threads": settings.engine_threads, "Hash": settings.engine_hash_mb})
    return engine


def score_dict(score: chess.engine.PovScore) -> dict:
    white = score.white()
    return {"cp": white.score(), "mate": white.mate()}


def as_cp(cp: int | None, mate: int | None) -> int:
    """Single number for comparing scores (White's view); mates map to ±MATE_CP."""
    if mate is not None:
        return MATE_CP - abs(mate) if mate > 0 else -MATE_CP + abs(mate)
    return cp or 0


class Engine:
    """A Stockfish process guarded by a lock (one search at a time)."""

    def __init__(self) -> None:
        self._engine: chess.engine.SimpleEngine | None = None
        self._lock = threading.Lock()

    def _get(self) -> chess.engine.SimpleEngine:
        if self._engine is None:
            self._engine = _open_engine()
        return self._engine

    def analyse(self, board: chess.Board, depth: int, multipv: int = 1) -> list[dict]:
        with self._lock:
            try:
                infos = self._get().analyse(board, chess.engine.Limit(depth=depth), multipv=multipv)
            except chess.engine.EngineTerminatedError:
                self._engine = None
                raise
        lines = []
        for info in infos:
            pv = info.get("pv", [])
            b = board.copy(stack=False)
            pv_san = []
            for mv in pv:
                pv_san.append(b.san(mv))
                b.push(mv)
            lines.append({
                **score_dict(info["score"]),
                "depth": info.get("depth"),
                "pv_uci": [m.uci() for m in pv],
                "pv_san": pv_san,
            })
        return lines

    def close(self) -> None:
        if self._engine is not None:
            self._engine.quit()
            self._engine = None


def cached_eval(engine: Engine, storage: Storage, board: chess.Board, depth: int) -> dict:
    epd = board.epd()
    row = storage.get_eval(epd, depth)
    if row is not None:
        return {"cp": row["cp"], "mate": row["mate"], "best_uci": row["best_uci"], "depth": row["depth"]}
    if board.is_game_over():
        outcome = board.outcome()
        cp = 0
        if outcome is not None and outcome.winner is not None:
            cp = MATE_CP if outcome.winner == chess.WHITE else -MATE_CP
        return {"cp": cp, "mate": None, "best_uci": None, "depth": depth}
    line = engine.analyse(board, depth)[0]
    best = line["pv_uci"][0] if line["pv_uci"] else None
    storage.put_eval(epd, depth, line["cp"], line["mate"], best, " ".join(line["pv_uci"]))
    return {"cp": line["cp"], "mate": line["mate"], "best_uci": best, "depth": depth}


def classify(loss: int) -> str | None:
    for threshold, name in FLAGS:
        if loss >= threshold:
            return name
    return None


# ---------------------------------------------------------------- check jobs
@dataclass
class CheckJob:
    id: str
    repertoire_id: int
    depth: int
    total: int
    done: int = 0
    status: str = "running"  # running | done | cancelled | error
    error: str | None = None
    results: dict[int, dict] = field(default_factory=dict)  # node id -> eval/verdict
    started: float = field(default_factory=time.time)
    cancel: threading.Event = field(default_factory=threading.Event)

    def to_dict(self, with_results: bool = True) -> dict:
        d = {
            "id": self.id, "repertoire_id": self.repertoire_id, "depth": self.depth,
            "total": self.total, "done": self.done, "status": self.status, "error": self.error,
        }
        if with_results:
            d["results"] = dict(self.results)  # copy: the worker thread keeps adding entries
        return d


class CheckManager:
    def __init__(self, storage: Storage) -> None:
        self.storage = storage
        self.jobs: dict[str, CheckJob] = {}
        self._engine = Engine()  # separate from the live-analysis engine
        self._run_lock = threading.Lock()

    def start(self, repertoire_id: int, tree: RepertoireTree, depth: int, node_ids: list[int] | None) -> CheckJob:
        ids = node_ids if node_ids else list(range(len(tree.nodes)))
        job = CheckJob(id=uuid.uuid4().hex[:12], repertoire_id=repertoire_id, depth=depth, total=len(ids))
        self.jobs[job.id] = job
        threading.Thread(target=self._run, args=(job, tree, ids), daemon=True).start()
        return job

    def _run(self, job: CheckJob, tree: RepertoireTree, ids: list[int]) -> None:
        with self._run_lock:  # one check at a time; others queue up
            try:
                evals: dict[int, dict] = {}

                def ev(nid: int) -> dict:
                    if nid not in evals:
                        evals[nid] = cached_eval(self._engine, self.storage, chess.Board(tree.nodes[nid].fen), job.depth)
                    return evals[nid]

                # parents first, so a node's verdict can use its parent's eval
                for nid in sorted(ids, key=lambda i: tree.nodes[i].ply):
                    if job.cancel.is_set():
                        job.status = "cancelled"
                        return
                    node = tree.nodes[nid]
                    after = ev(nid)
                    result = {"cp": after["cp"], "mate": after["mate"], "best_uci": after["best_uci"]}
                    if node.parent is not None:
                        before = ev(node.parent)
                        parent_board = chess.Board(tree.nodes[node.parent].fen)
                        mover_white = parent_board.turn == chess.WHITE
                        sign = 1 if mover_white else -1
                        loss = sign * (as_cp(before["cp"], before["mate"]) - as_cp(after["cp"], after["mate"]))
                        loss = max(0, loss)
                        best_san = None
                        if before["best_uci"]:
                            try:
                                best_san = parent_board.san(chess.Move.from_uci(before["best_uci"]))
                            except (ValueError, AssertionError):
                                best_san = None
                        played_best = before["best_uci"] == node.uci
                        result.update({
                            "loss": 0 if played_best else loss,
                            "flag": None if played_best else classify(loss),
                            "best_san": best_san,
                            "mover": "white" if mover_white else "black",
                        })
                    job.results[nid] = result
                    job.done += 1
                job.status = "done"
            except Exception as exc:  # engine missing/crashed
                job.status = "error"
                job.error = str(exc)

    def close(self) -> None:
        for job in self.jobs.values():
            job.cancel.set()
        self._engine.close()
