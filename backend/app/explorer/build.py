"""Build the opening explorer index from a SCID database.

    uv run python -m app.explorer.build [--max-ply 30] [--min-games 2] [--workers 11] [--limit N]

Pipeline:
1. ``scid`` streams every game as PGN (see ``tcl/export_games.tcl``).
2. Worker processes replay the first ``max_ply`` moves of each game and emit
   one compact row per move: (position hash, move, year, result, avg elo, game).
   Rows are appended to 16 bucket files split by hash, so each bucket can be
   aggregated in memory on its own.
3. Each bucket is sorted with numpy and aggregated into:
   - ``moves``         per position+move: games, W/D/L, avg elo, first/last year
   - ``move_decades``  per position+move+decade: games (for the history charts)
   - ``top_games``     per position: highest rated games and earliest games
4. Headers of every referenced game go to ``games``; full PGN is fetched
   from SCID on demand.

Positions reached by fewer than ``min_games`` games are dropped: most deep
positions are unique to a single game and would make the index huge.
"""

from __future__ import annotations

import argparse
import multiprocessing as mp
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

import chess
import numpy as np

from ..config import settings
from ..positions import HASH_SCHEME, position_hash
from .scid import db_signature, iter_exported_games

ROW = np.dtype(
    [("hash", "<u8"), ("move", "<u2"), ("year", "<u2"), ("result", "u1"), ("elo", "<u2"), ("game", "<u4")]
)
N_BUCKETS = 16
TOP_K = 12
EARLY_K = 5
CHUNK = 2000
ENGINE_ELO = 3000  # no human has ever been rated this high

RESULT_CODE = {"1-0": 0, "1/2-1/2": 1, "0-1": 2}
START_FEN = chess.STARTING_FEN
TAG_RE = re.compile(r'^\[(\w+)\s+"(.*)"\]\s*$')
MOVENUM_RE = re.compile(r"^\d+\.+")
PROMO_CODE = {None: 0, chess.KNIGHT: 1, chess.BISHOP: 2, chess.ROOK: 3, chess.QUEEN: 4}
PROMO_PIECE = {v: k for k, v in PROMO_CODE.items()}


def encode_move(m: chess.Move) -> int:
    return m.from_square | (m.to_square << 6) | (PROMO_CODE[m.promotion] << 12)


def decode_move(code: int) -> str:
    m = chess.Move(code & 63, (code >> 6) & 63, PROMO_PIECE[(code >> 12) & 7])
    return m.uci()


# ---------------------------------------------------------------- worker side
_MAX_PLY = 30
# Per-worker cache of the opening tree: most games share their first moves,
# so replaying them through python-chess again and again is wasted work.
CACHE_PLY = 16
CACHE_MAX_NODES = 250_000
_cache: dict[tuple[int, str], tuple[int, int]] = {}  # (node, san) -> (child node, move code)
_node_board: list[chess.Board] = []
_node_hash: list[int] = []


def _init_worker(max_ply: int) -> None:
    global _MAX_PLY
    _MAX_PLY = max_ply
    _cache.clear()
    _node_board.clear()
    _node_hash.clear()
    start = chess.Board()
    _node_board.append(start)
    _node_hash.append(position_hash(start))


def _int(s: str) -> int:
    try:
        return int(s)
    except ValueError:
        return 0


def parse_game(number: int, text: str, max_ply: int) -> tuple[list[tuple], tuple] | None:
    tags: dict[str, str] = {}
    moves_text = []
    for line in text.splitlines():
        if line.startswith("["):
            m = TAG_RE.match(line)
            if m:
                tags[m.group(1)] = m.group(2)
        elif line.strip():
            moves_text.append(line)
    fen = tags.get("FEN")
    if fen and fen != START_FEN:
        return None
    date = tags.get("Date", "????.??.??")
    year = _int(date[:4])
    welo, belo = _int(tags.get("WhiteElo", "0")), _int(tags.get("BlackElo", "0"))
    if max(welo, belo) >= ENGINE_ELO:
        return None  # engine games (TCEC etc.) slip into OTB databases and would top every list
    elos = [e for e in (welo, belo) if e > 0]
    elo = sum(elos) // len(elos) if elos else 0
    result = RESULT_CODE.get(tags.get("Result", "*"), 3)

    rows = []
    if not _node_board:
        _init_worker(max_ply)
    node: int | None = 0  # current node in the cached opening tree, None once we left it
    board: chess.Board | None = None
    ply = 0
    for tok in " ".join(moves_text).split():
        if ply >= max_ply:
            break
        tok = MOVENUM_RE.sub("", tok)
        if not tok or tok in ("1-0", "0-1", "1/2-1/2", "*"):
            continue
        if node is not None:
            hit = _cache.get((node, tok))
            if hit is not None:
                rows.append((_node_hash[node], hit[1], year, result, elo, number))
                node = hit[0]
                ply += 1
                continue
            board = _node_board[node].copy(stack=False)
            h = _node_hash[node]
        else:
            h = position_hash(board)  # type: ignore[arg-type]
        try:
            move = board.push_san(tok)  # type: ignore[union-attr]
        except ValueError:
            break
        code = encode_move(move)
        rows.append((h, code, year, result, elo, number))
        ply += 1
        if node is not None and ply <= CACHE_PLY and len(_node_board) < CACHE_MAX_NODES:
            child = len(_node_board)
            _node_board.append(board.copy(stack=False))  # type: ignore[union-attr]
            _node_hash.append(position_hash(board))  # type: ignore[arg-type]
            _cache[(node, tok)] = (child, code)
            node = child
        else:
            node = None
    header = (
        number,
        tags.get("White", "?"),
        tags.get("Black", "?"),
        welo,
        belo,
        date,
        tags.get("Event", "?"),
        tags.get("Site", "?"),
        tags.get("Round", "?"),
        tags.get("Result", "*"),
        tags.get("ECO", ""),
    )
    return rows, header


def process_chunk(chunk: list[tuple[int, str]]) -> tuple[bytes, list[tuple]]:
    all_rows: list[tuple] = []
    headers = []
    for number, text in chunk:
        parsed = parse_game(number, text, _MAX_PLY)
        if parsed is None:
            continue
        rows, header = parsed
        all_rows.extend(rows)
        headers.append(header)
    arr = np.array(all_rows, dtype=ROW) if all_rows else np.zeros(0, dtype=ROW)
    return arr.tobytes(), headers


# ---------------------------------------------------------------- main side
SCHEMA = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE all_games (
    id INTEGER PRIMARY KEY, white TEXT, black TEXT, white_elo INTEGER, black_elo INTEGER,
    date TEXT, event TEXT, site TEXT, round TEXT, result TEXT, eco TEXT
);
CREATE TABLE moves (
    hash INTEGER NOT NULL, move INTEGER NOT NULL,
    games INTEGER NOT NULL, white INTEGER NOT NULL, draws INTEGER NOT NULL, black INTEGER NOT NULL,
    avg_elo INTEGER, first_year INTEGER, last_year INTEGER,
    PRIMARY KEY (hash, move)
) WITHOUT ROWID;
CREATE TABLE move_decades (
    hash INTEGER NOT NULL, move INTEGER NOT NULL, decade INTEGER NOT NULL, games INTEGER NOT NULL,
    PRIMARY KEY (hash, move, decade)
) WITHOUT ROWID;
CREATE TABLE top_games (
    hash INTEGER NOT NULL, kind TEXT NOT NULL, rank INTEGER NOT NULL, game INTEGER NOT NULL, move INTEGER NOT NULL,
    PRIMARY KEY (hash, kind, rank)
) WITHOUT ROWID;
"""


def _group_starts(*keys: np.ndarray) -> np.ndarray:
    """Indices where any of the (already sorted) key arrays changes value."""
    n = len(keys[0])
    if n == 0:
        return np.zeros(0, dtype=np.int64)
    change = np.zeros(n, dtype=bool)
    change[0] = True
    for k in keys:
        change[1:] |= k[1:] != k[:-1]
    return np.flatnonzero(change)


def aggregate_bucket(path: Path, conn: sqlite3.Connection, min_games: int) -> int:
    data = np.fromfile(path, dtype=ROW)
    if len(data) == 0:
        return 0
    decade = np.where(data["year"] > 0, (data["year"] // 10) * 10, 0).astype(np.uint16)
    order = np.lexsort((decade, data["move"], data["hash"]))
    data, decade = data[order], decade[order]

    # keep only positions with enough games
    pstarts = _group_starts(data["hash"])
    pcounts = np.diff(np.append(pstarts, len(data)))
    keep = np.repeat(pcounts >= min_games, pcounts)
    data, decade = data[keep], decade[keep]
    kept_counts = pcounts[pcounts >= min_games]
    pos_size = np.repeat(kept_counts, kept_counts)  # games reaching this row's position
    if len(data) == 0:
        return 0
    h = data["hash"].view(np.int64)
    mv = data["move"].astype(np.int64)
    year = data["year"].astype(np.int64)
    elo = data["elo"].astype(np.int64)
    res = data["result"]

    # ---- moves
    ms = _group_starts(data["hash"], data["move"])
    cnt = np.diff(np.append(ms, len(data)))
    w = np.add.reduceat((res == 0).astype(np.int64), ms)
    d = np.add.reduceat((res == 1).astype(np.int64), ms)
    b = np.add.reduceat((res == 2).astype(np.int64), ms)
    elo_sum = np.add.reduceat(elo, ms)
    elo_n = np.add.reduceat((elo > 0).astype(np.int64), ms)
    avg_elo = np.where(elo_n > 0, elo_sum // np.maximum(elo_n, 1), 0)
    y_known = np.where(year > 0, year, 9999)
    first_year = np.minimum.reduceat(y_known, ms)
    last_year = np.maximum.reduceat(year, ms)
    first_year = np.where(first_year == 9999, 0, first_year)
    conn.executemany(
        "INSERT INTO moves VALUES (?,?,?,?,?,?,?,?,?)",
        zip(
            h[ms].tolist(), mv[ms].tolist(), cnt.tolist(), w.tolist(), d.tolist(), b.tolist(),
            avg_elo.tolist(), first_year.tolist(), last_year.tolist(),
        ),
    )

    # ---- decades (games with an unknown year are left out)
    ds = _group_starts(data["hash"], data["move"], decade)
    dcnt = np.diff(np.append(ds, len(data)))
    dmask = decade[ds] > 0
    conn.executemany(
        "INSERT INTO move_decades VALUES (?,?,?,?)",
        zip(h[ds][dmask].tolist(), mv[ds][dmask].tolist(), decade[ds][dmask].astype(np.int64).tolist(),
            dcnt[dmask].tolist()),
    )

    # ---- top games: highest average elo, then earliest known year
    def first_k_per_position(order: np.ndarray, k: int, kind: str, valid: np.ndarray) -> None:
        hs = h[order]
        starts = _group_starts(hs)
        sizes = np.diff(np.append(starts, len(hs)))
        rank = np.arange(len(hs)) - np.repeat(starts, sizes)
        sel = (rank < k) & valid[order]
        idx = order[sel]
        conn.executemany(
            "INSERT OR IGNORE INTO top_games VALUES (?,?,?,?,?)",
            zip(h[idx].tolist(), [kind] * len(idx), rank[sel].tolist(),
                data["game"][idx].astype(np.int64).tolist(), mv[idx].tolist()),
        )

    first_k_per_position(np.lexsort((-elo, h)), TOP_K, "top", np.ones(len(h), dtype=bool))
    # For small positions the "top" list already holds (nearly) every game.
    first_k_per_position(np.lexsort((y_known, h)), EARLY_K, "early", (year > 0) & (pos_size > TOP_K))
    return len(ms)


def build(max_ply: int, min_games: int, workers: int, limit: int) -> None:
    db = settings.scid_db
    out = settings.explorer_db
    tmp_dir = settings.data_dir / "explorer-build"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    tmp_db = out.with_suffix(".db.building")
    tmp_db.unlink(missing_ok=True)

    conn = sqlite3.connect(tmp_db)
    conn.executescript("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-1000000;")
    conn.executescript(SCHEMA)

    bucket_paths = [tmp_dir / f"bucket{i:02d}.bin" for i in range(N_BUCKETS)]
    buckets = [open(p, "wb") for p in bucket_paths]

    def chunks():
        it = iter_exported_games(settings.scid_bin, db, 1, limit)
        batch: list[tuple[int, str]] = []
        for number, text in it:
            if number == 0:
                if not limit:
                    total_hint[0] = int(text)
                continue
            batch.append((number, text))
            if len(batch) >= CHUNK:
                yield batch
                batch = []
        if batch:
            yield batch

    t0 = time.time()
    total_hint = [limit or 0]
    done = 0
    print(f"Indexing {db} (first {max_ply} plies, {workers} workers)…", flush=True)
    with mp.Pool(workers, initializer=_init_worker, initargs=(max_ply,)) as pool:
        for raw, headers in pool.imap_unordered(process_chunk, chunks(), chunksize=1):
            arr = np.frombuffer(raw, dtype=ROW)
            if len(arr):
                bucket_ids = (arr["hash"] >> np.uint64(60)).astype(np.int64) % N_BUCKETS
                for i in range(N_BUCKETS):
                    part = arr[bucket_ids == i]
                    if len(part):
                        buckets[i].write(part.tobytes())
            conn.executemany("INSERT OR IGNORE INTO all_games VALUES (?,?,?,?,?,?,?,?,?,?,?)", headers)
            done += len(headers)
            if done % 100_000 < CHUNK:
                rate = done / (time.time() - t0)
                eta = f", ~{(total_hint[0] - done) / rate / 60:.0f} min left" if total_hint[0] else ""
                print(f"  {done:>10,} games  {rate:,.0f} games/s{eta}", flush=True)
    for f in buckets:
        f.close()
    conn.commit()
    print(f"Parsed {done:,} games in {(time.time() - t0) / 60:.1f} min. Aggregating…", flush=True)

    pairs = 0
    for i, p in enumerate(bucket_paths):
        pairs += aggregate_bucket(p, conn, min_games)
        conn.commit()
        p.unlink()
        print(f"  bucket {i + 1}/{N_BUCKETS}: {pairs:,} position/move pairs so far", flush=True)

    print("Keeping headers of referenced games…", flush=True)
    conn.executescript(
        """
        CREATE TABLE games AS SELECT * FROM all_games WHERE id IN (SELECT DISTINCT game FROM top_games);
        CREATE UNIQUE INDEX games_id ON games(id);
        DROP TABLE all_games;
        """
    )
    meta = {
        "scid_db": str(db),
        "signature": db_signature(db),
        "hash_scheme": HASH_SCHEME,
        "max_ply": str(max_ply),
        "min_games": str(min_games),
        "games_indexed": str(done),
        "built_at": str(int(time.time())),
    }
    conn.executemany("INSERT INTO meta VALUES (?,?)", meta.items())
    conn.commit()
    conn.execute("VACUUM")
    conn.close()
    os.replace(tmp_db, out)
    try:
        tmp_dir.rmdir()
    except OSError:
        pass
    print(f"Done in {(time.time() - t0) / 60:.1f} min → {out} ({out.stat().st_size / 1e9:.2f} GB)")


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--max-ply", type=int, default=30, help="index the first N half-moves of each game")
    ap.add_argument("--min-games", type=int, default=2, help="drop positions reached by fewer games")
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    ap.add_argument("--limit", type=int, default=0, help="only index the first N games (for testing)")
    args = ap.parse_args(argv)
    if not settings.scid_db.with_suffix(".si5").exists() and not settings.scid_db.with_suffix(".si4").exists():
        sys.exit(f"SCID database not found: {settings.scid_db} (set OH_SCID_DB)")
    build(args.max_ply, args.min_games, args.workers, args.limit)


if __name__ == "__main__":
    main()
