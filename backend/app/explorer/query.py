"""Read-side of the opening explorer: move stats, history and key games for a position."""

from __future__ import annotations

import io
import sqlite3
import threading
from pathlib import Path

import chess
import chess.pgn

from ..positions import HASH_SCHEME, position_key
from .build import decode_move
from .scid import GameServer, ScidError, db_signature


class ExplorerUnavailable(RuntimeError):
    pass


def _board(fen: str) -> chess.Board:
    try:
        return chess.Board(fen)
    except ValueError as exc:
        raise ValueError(f"invalid FEN: {fen}") from exc


def _san(board: chess.Board, uci: str) -> str:
    try:
        return board.san(chess.Move.from_uci(uci))
    except (ValueError, AssertionError):
        return uci


class Explorer:
    def __init__(self, index_path: Path, scid_bin: str, scid_db: Path) -> None:
        self.index_path = index_path
        self.scid_db = scid_db
        self._local = threading.local()
        self._games = GameServer(scid_bin, scid_db) if scid_db.with_suffix(".si5").exists() or scid_db.with_suffix(".si4").exists() else None
        self.meta: dict[str, str] = {}
        if index_path.exists():
            self.meta = dict(self._conn().execute("SELECT key, value FROM meta").fetchall())

    # ---- plumbing ------------------------------------------------------
    def _conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            if not self.index_path.exists():
                raise ExplorerUnavailable(
                    "explorer index not built yet: run `uv run python -m app.explorer.build` in backend/"
                )
            conn = sqlite3.connect(f"file:{self.index_path}?mode=ro", uri=True, check_same_thread=False)
            self._local.conn = conn
        return conn

    def status(self) -> dict:
        if not self.index_path.exists():
            return {"available": False, "reason": "index not built", "scid_db": str(self.scid_db)}
        meta = self.meta
        stale = False
        try:
            stale = db_signature(Path(meta.get("scid_db", ""))) != meta.get("signature")
        except OSError:
            pass
        return {
            "available": meta.get("hash_scheme") == HASH_SCHEME,
            "reason": None if meta.get("hash_scheme") == HASH_SCHEME else "index built with another hash scheme: rebuild it",
            "scid_db": meta.get("scid_db"),
            "games_indexed": int(meta.get("games_indexed", 0)),
            "max_ply": int(meta.get("max_ply", 0)),
            "min_games": int(meta.get("min_games", 0)),
            "built_at": int(meta.get("built_at", 0)),
            "stale": stale,
        }

    # ---- queries -------------------------------------------------------
    def moves(self, fen: str) -> dict:
        board = _board(fen)
        rows = self._conn().execute(
            "SELECT move, games, white, draws, black, avg_elo, first_year, last_year "
            "FROM moves WHERE hash = ? ORDER BY games DESC",
            (position_key(board),),
        ).fetchall()
        moves = []
        for move, games, w, d, b, elo, fy, ly in rows:
            uci = decode_move(move)
            moves.append({
                "uci": uci, "san": _san(board, uci), "games": games, "white": w, "draws": d,
                "black": b, "avg_elo": elo or None, "first_year": fy or None, "last_year": ly or None,
            })
        total = sum(m["games"] for m in moves)
        return {
            "fen": fen,
            "total": total,
            "white": sum(m["white"] for m in moves),
            "draws": sum(m["draws"] for m in moves),
            "black": sum(m["black"] for m in moves),
            "moves": moves,
        }

    def history(self, fen: str, top_moves: int = 6) -> dict:
        """Games per decade reaching this position, split by the move played next."""
        board = _board(fen)
        rows = self._conn().execute(
            "SELECT move, decade, games FROM move_decades WHERE hash = ? ORDER BY decade",
            (position_key(board),),
        ).fetchall()
        totals: dict[int, int] = {}
        for move, _, games in rows:
            totals[move] = totals.get(move, 0) + games
        main = sorted(totals, key=totals.get, reverse=True)[:top_moves]  # type: ignore[arg-type]
        main_san = {m: _san(board, decode_move(m)) for m in main}
        decades: dict[int, dict] = {}
        for move, decade, games in rows:
            entry = decades.setdefault(decade, {"decade": decade, "total": 0, "moves": {}})
            entry["total"] += games
            key = main_san.get(move, "other")
            entry["moves"][key] = entry["moves"].get(key, 0) + games
        return {
            "fen": fen,
            "moves": [main_san[m] for m in main] + (["other"] if len(totals) > len(main) else []),
            "decades": [decades[d] for d in sorted(decades)],
        }

    def games(self, fen: str) -> dict:
        board = _board(fen)
        rows = self._conn().execute(
            """
            SELECT t.kind, t.rank, t.move, g.id, g.white, g.black, g.white_elo, g.black_elo,
                   g.date, g.event, g.site, g.round, g.result, g.eco
            FROM top_games t JOIN games g ON g.id = t.game
            WHERE t.hash = ? ORDER BY t.kind, t.rank
            """,
            (position_key(board),),
        ).fetchall()
        out: dict[str, list] = {"top": [], "early": []}
        seen: dict[str, set] = {"top": set(), "early": set()}
        for kind, _, move, gid, white, black, welo, belo, date, event, site, rnd, result, eco in rows:
            if gid in seen[kind]:
                continue
            seen[kind].add(gid)
            out[kind].append({
                "id": gid, "white": white, "black": black, "white_elo": welo or None,
                "black_elo": belo or None, "date": date, "year": int(date[:4]) if date[:4].isdigit() else None,
                "event": event, "site": site, "round": rnd, "result": result, "eco": eco,
                "move": _san(board, decode_move(move)),
            })
        # Earliest games are most interesting in chronological order.
        out["early"].sort(key=lambda g: g["date"])
        return {"fen": fen, **out}

    def game(self, number: int) -> dict:
        if self._games is None:
            raise ExplorerUnavailable(f"SCID database not found at {self.scid_db}")
        try:
            pgn = self._games.get_pgn(number)
        except ScidError as exc:
            raise ExplorerUnavailable(str(exc)) from exc
        game = chess.pgn.read_game(io.StringIO(pgn))
        moves = []
        start_fen = chess.STARTING_FEN
        if game is not None:
            board = game.board()
            start_fen = board.fen()
            for node in game.mainline():
                san = board.san(node.move)
                board.push(node.move)
                moves.append({"san": san, "uci": node.move.uci(), "fen": board.fen(),
                              "comment": " ".join(node.comments).strip() or None})
        return {"id": number, "pgn": pgn, "headers": dict(game.headers) if game else {},
                "start_fen": start_fen, "moves": moves}

    def close(self) -> None:
        if self._games is not None:
            self._games.close()
