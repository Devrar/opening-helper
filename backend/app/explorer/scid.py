"""Access to a SCID database through SCID's own Tcl interpreter (``scid script.tcl``).

SCID's binary formats (.si4/.si5) are not documented for third parties, so
instead of parsing them we drive the ``scid`` executable with small Tcl
scripts that use its built-in ``sc_*`` commands.
"""

from __future__ import annotations

import subprocess
import threading
from pathlib import Path
from typing import Iterator

TCL_DIR = Path(__file__).parent / "tcl"


class ScidError(RuntimeError):
    pass


def codec_for(db: Path) -> str:
    if db.with_suffix(".si5").exists():
        return "SCID5"
    if db.with_suffix(".si4").exists():
        return "SCID4"
    raise ScidError(f"no SCID database found at {db} (.si5 or .si4)")


def db_signature(db: Path) -> str:
    """Changes whenever the database files change (used to detect a stale index)."""
    parts = []
    for ext in (".si5", ".sg5", ".si4", ".sg4"):
        p = db.with_suffix(ext)
        if p.exists():
            st = p.stat()
            parts.append(f"{ext}:{st.st_size}:{int(st.st_mtime)}")
    return "|".join(parts)


def iter_exported_games(scid_bin: str, db: Path, first: int = 1, last: int = 0) -> Iterator[tuple[int, str]]:
    """Yield ``(game_number, pgn_text)`` for games ``first..last`` (no comments/variations).

    The first yielded item is ``(0, "<total number of games>")``.
    """
    cmd = [scid_bin, str(TCL_DIR / "export_games.tcl"), codec_for(db), str(db), str(first), str(last)]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=1 << 20)
    assert proc.stdout is not None
    try:
        number = None
        buf: list[str] = []
        for raw in proc.stdout:
            line = raw.decode("utf-8", errors="replace")
            if line.startswith("%%GAME "):
                if number is not None:
                    yield number, "".join(buf)
                number = int(line[7:])
                buf = []
            elif line.startswith("%%COUNT "):
                yield 0, line[8:].strip()
            elif number is not None:
                buf.append(line)
        if number is not None:
            yield number, "".join(buf)
    finally:
        proc.stdout.close()
        proc.kill()
        proc.wait()
    if proc.returncode not in (0, -9) and proc.stderr is not None:
        err = proc.stderr.read().decode(errors="replace")
        if err.strip():
            raise ScidError(err.strip())


class GameServer:
    """A long-running ``scid`` process that returns full PGN for a game number."""

    def __init__(self, scid_bin: str, db: Path) -> None:
        self._cmd = [scid_bin, str(TCL_DIR / "game_server.tcl"), codec_for(db), str(db)]
        self._proc: subprocess.Popen | None = None
        self._lock = threading.Lock()
        self.num_games = 0

    def _ensure(self) -> subprocess.Popen:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        proc = subprocess.Popen(
            self._cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True
        )
        assert proc.stdout is not None
        first = proc.stdout.readline().strip()
        if not first.startswith("%%READY"):
            proc.kill()
            raise ScidError(f"scid game server failed to start: {first or 'no output'}")
        self.num_games = int(first.split()[1])
        self._proc = proc
        return proc

    def get_pgn(self, number: int) -> str:
        with self._lock:
            proc = self._ensure()
            assert proc.stdin is not None and proc.stdout is not None
            proc.stdin.write(f"{int(number)}\n")
            proc.stdin.flush()
            lines = []
            for line in proc.stdout:
                if line.startswith("%%END"):
                    break
                lines.append(line)
            else:
                self._proc = None
                raise ScidError("scid game server exited unexpectedly")
        text = "".join(lines)
        if text.startswith("%%ERR"):
            raise ScidError(text[6:].strip())
        return text

    def close(self) -> None:
        if self._proc is not None:
            self._proc.kill()
            self._proc = None
