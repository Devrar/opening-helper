"""Application settings, read from environment variables (prefix ``OH_``)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def _env(name: str, default: str) -> str:
    return os.environ.get(f"OH_{name}", default)


@dataclass(frozen=True)
class Settings:
    data_dir: Path = field(default_factory=lambda: Path(_env("DATA_DIR", str(REPO_ROOT / "data"))))
    # SCID database path without extension (.si5/.sg5/.sn5 are next to it).
    scid_db: Path = field(
        default_factory=lambda: Path(
            _env("SCID_DB", str(Path.home() / "Chess/Databases/LumbrasGigaBase_OTB"))
        ).expanduser()
    )
    scid_bin: str = field(default_factory=lambda: _env("SCID_BIN", "scid"))
    stockfish_bin: str = field(default_factory=lambda: _env("STOCKFISH", "stockfish"))
    engine_threads: int = field(default_factory=lambda: int(_env("ENGINE_THREADS", "4")))
    engine_hash_mb: int = field(default_factory=lambda: int(_env("ENGINE_HASH", "256")))

    @property
    def app_db(self) -> Path:
        return self.data_dir / "app.db"

    @property
    def explorer_db(self) -> Path:
        return self.data_dir / "explorer.db"


settings = Settings()
