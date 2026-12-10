"""SQLite storage for the user's own data: repertoires, training stats, engine evals."""

from __future__ import annotations

import sqlite3
import threading
import time
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
from typing import Iterator

from .config import settings
from .pgn_tree import RepertoireTree, parse_pgn

SCHEMA = """
CREATE TABLE IF NOT EXISTS repertoires (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    filename    TEXT,
    color       TEXT NOT NULL CHECK (color IN ('white', 'black')),
    pgn         TEXT NOT NULL,
    created_at  REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS line_stats (
    repertoire_id INTEGER NOT NULL REFERENCES repertoires(id) ON DELETE CASCADE,
    line_key      TEXT NOT NULL,
    attempts      INTEGER NOT NULL DEFAULT 0,
    perfect       INTEGER NOT NULL DEFAULT 0,  -- attempts completed with no mistakes
    mistakes      INTEGER NOT NULL DEFAULT 0,  -- total wrong moves over all attempts
    streak        INTEGER NOT NULL DEFAULT 0,  -- consecutive perfect attempts
    last_seen     REAL,
    PRIMARY KEY (repertoire_id, line_key)
);
CREATE TABLE IF NOT EXISTS engine_evals (
    epd       TEXT PRIMARY KEY,
    depth     INTEGER NOT NULL,
    cp        INTEGER,          -- from White's point of view
    mate      INTEGER,          -- from White's point of view
    best_uci  TEXT,
    pv        TEXT              -- space separated UCI
);
"""


class Storage:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA foreign_keys = ON")
        self._conn.execute("PRAGMA journal_mode = WAL")
        self._conn.executescript(SCHEMA)
        self._lock = threading.Lock()

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            try:
                yield self._conn
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise

    # ---- repertoires ---------------------------------------------------
    def add_repertoire(self, name: str, filename: str | None, color: str, pgn: str) -> int:
        with self.tx() as c:
            cur = c.execute(
                "INSERT INTO repertoires (name, filename, color, pgn, created_at) VALUES (?,?,?,?,?)",
                (name, filename, color, pgn, time.time()),
            )
            return int(cur.lastrowid)  # type: ignore[arg-type]

    def list_repertoires(self) -> list[sqlite3.Row]:
        with self.tx() as c:
            return c.execute(
                "SELECT id, name, filename, color, pgn, created_at FROM repertoires ORDER BY name"
            ).fetchall()

    def get_repertoire(self, rid: int) -> sqlite3.Row | None:
        with self.tx() as c:
            return c.execute("SELECT * FROM repertoires WHERE id = ?", (rid,)).fetchone()

    def update_repertoire(self, rid: int, name: str | None, color: str | None) -> None:
        with self.tx() as c:
            if name is not None:
                c.execute("UPDATE repertoires SET name = ? WHERE id = ?", (name, rid))
            if color is not None:
                c.execute("UPDATE repertoires SET color = ? WHERE id = ?", (color, rid))

    def set_pgn(self, rid: int, pgn: str) -> None:
        with self.tx() as c:
            c.execute("UPDATE repertoires SET pgn = ? WHERE id = ?", (pgn, rid))

    def delete_repertoire(self, rid: int) -> None:
        with self.tx() as c:
            c.execute("DELETE FROM repertoires WHERE id = ?", (rid,))

    # ---- training stats --------------------------------------------------
    def line_stats(self, rid: int) -> dict[str, sqlite3.Row]:
        with self.tx() as c:
            rows = c.execute("SELECT * FROM line_stats WHERE repertoire_id = ?", (rid,)).fetchall()
        return {r["line_key"]: r for r in rows}

    def record_attempt(self, rid: int, line_key: str, mistakes: int) -> None:
        perfect = 1 if mistakes == 0 else 0
        with self.tx() as c:
            c.execute(
                """
                INSERT INTO line_stats (repertoire_id, line_key, attempts, perfect, mistakes, streak, last_seen)
                VALUES (?, ?, 1, ?, ?, ?, ?)
                ON CONFLICT (repertoire_id, line_key) DO UPDATE SET
                    attempts = attempts + 1,
                    perfect = perfect + excluded.perfect,
                    mistakes = mistakes + excluded.mistakes,
                    streak = CASE WHEN excluded.perfect = 1 THEN streak + 1 ELSE 0 END,
                    last_seen = excluded.last_seen
                """,
                (rid, line_key, perfect, mistakes, perfect, time.time()),
            )

    def reset_stats(self, rid: int) -> None:
        with self.tx() as c:
            c.execute("DELETE FROM line_stats WHERE repertoire_id = ?", (rid,))

    # ---- engine cache -------------------------------------------------------
    def get_eval(self, epd: str, min_depth: int) -> sqlite3.Row | None:
        with self.tx() as c:
            return c.execute(
                "SELECT * FROM engine_evals WHERE epd = ? AND depth >= ?", (epd, min_depth)
            ).fetchone()

    def put_eval(self, epd: str, depth: int, cp: int | None, mate: int | None, best: str | None, pv: str) -> None:
        with self.tx() as c:
            c.execute(
                """
                INSERT INTO engine_evals (epd, depth, cp, mate, best_uci, pv) VALUES (?,?,?,?,?,?)
                ON CONFLICT (epd) DO UPDATE SET depth = excluded.depth, cp = excluded.cp,
                    mate = excluded.mate, best_uci = excluded.best_uci, pv = excluded.pv
                WHERE excluded.depth >= engine_evals.depth
                """,
                (epd, depth, cp, mate, best, pv),
            )


@lru_cache(maxsize=64)
def _parse_cached(pgn: str) -> RepertoireTree:
    return parse_pgn(pgn, allow_empty=True)


def tree_for(row: sqlite3.Row) -> RepertoireTree:
    return _parse_cached(row["pgn"])


_storage: Storage | None = None


def get_storage() -> Storage:
    global _storage
    if _storage is None:
        _storage = Storage(settings.app_db)
    return _storage
