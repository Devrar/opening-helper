# Opening Helper

A local web app for studying chess openings:

- **Train** — upload your repertoire PGN files; the app picks a random line, plays the
  opponent's moves and you have to find yours. Lines you get wrong come back more often,
  lines you know (3 perfect attempts in a row) come back less.
- **Database** — for any position: the moves masters played, results, average Elo, how the
  position and the move choice evolved decade by decade, and the strongest and earliest
  games (opened in a viewer straight from your SCID database).
- **Stockfish** — live analysis of any position, plus a repertoire check that evaluates every
  position in a file and flags your inaccuracies, mistakes and blunders.

## Requirements

- Python ≥ 3.11 with [uv](https://docs.astral.sh/uv/)
- Node ≥ 20 (to build the frontend)
- `stockfish` on the `PATH`
- `scid` on the `PATH` and a SCID database (`.si5` or `.si4`) for the explorer

## First-time setup

```sh
cd backend && uv sync
cd ../frontend && npm install && npm run build
```

Build the explorer index once (≈ 60–90 min for ~10M games on a 6-core laptop;
the result is a few GB in `data/explorer.db`):

```sh
cd backend
uv run python -m app.explorer.build            # options: --max-ply 30 --min-games 2 --workers N --limit N
```

The index covers the first `--max-ply` half-moves of every game (default 30 = 15 moves).
Positions reached by fewer than `--min-games` games are dropped to keep the index small.
Rebuild it when the SCID database changes (the UI shows "index outdated").

## Run

```sh
cd backend && uv run uvicorn app.main:app --port 8000
```

Open http://localhost:8000. For frontend development with hot reload run `npm run dev`
in `frontend/` (http://localhost:5173, API calls are proxied to port 8000).

## Configuration

Environment variables (all optional):

| Variable            | Default                                         |
|---------------------|-------------------------------------------------|
| `OH_SCID_DB`        | `~/Chess/Databases/LumbrasGigaBase_OTB` (no extension) |
| `OH_SCID_BIN`       | `scid`                                          |
| `OH_STOCKFISH`      | `stockfish`                                     |
| `OH_ENGINE_THREADS` | `4`                                             |
| `OH_ENGINE_HASH`    | `256` (MB)                                      |
| `OH_DATA_DIR`       | `<repo>/data`                                   |

## Repertoire files

- One side's repertoire per file. The side is auto-detected (the opponent's moves are
  the ones that branch) and can be switched on the repertoire card.
- Several chapters (games) in one file are merged into one tree.
- Variations, comments and NAGs (`!`, `?!`, …) are kept; comments are shown during training.
- Illegal moves in a variation are reported on upload (that variation is cut at that point).

## Layout

```
backend/                 FastAPI + python-chess
  app/pgn_tree.py        PGN → merged move tree → lines
  app/training.py        weighted random line selection
  app/engine.py          Stockfish analysis + repertoire check jobs
  app/explorer/build.py  SCID → SQLite explorer index (multiprocess + numpy)
  app/explorer/query.py  moves / history / key games for a position
  app/explorer/scid.py   drives `scid` with Tcl scripts (tcl/) to read the database
  app/api/               REST endpoints
  tests/
frontend/                React + TypeScript (Vite), react-chessboard, chess.js, Recharts
  src/pages/             Repertoires, Train, Repertoire browser, Explore
  src/components/        Board, ExplorerPanel, HistoryChart, GameViewer, EnginePanel, MoveTree
```

Run the backend tests with `cd backend && uv run pytest`.
