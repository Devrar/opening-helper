"""Process-wide service singletons (engine, explorer, check jobs)."""

from __future__ import annotations

import threading

from .config import settings
from .engine import CheckManager, Engine
from .explorer.query import Explorer
from .storage import get_storage

_lock = threading.Lock()
_engine: Engine | None = None
_checks: CheckManager | None = None
_explorer: Explorer | None = None
_explorer_mtime: float | None = None


def engine() -> Engine:
    global _engine
    with _lock:
        if _engine is None:
            _engine = Engine()
        return _engine


def checks() -> CheckManager:
    global _checks
    with _lock:
        if _checks is None:
            _checks = CheckManager(get_storage())
        return _checks


def explorer() -> Explorer:
    """The explorer, reopened automatically when the index file is rebuilt."""
    global _explorer, _explorer_mtime
    path = settings.explorer_db
    mtime = path.stat().st_mtime if path.exists() else None
    with _lock:
        if _explorer is None or mtime != _explorer_mtime:
            if _explorer is not None:
                _explorer.close()
            _explorer = Explorer(path, settings.scid_bin, settings.scid_db)
            _explorer_mtime = mtime
        return _explorer


def shutdown() -> None:
    for svc in (_engine, _checks, _explorer):
        if svc is not None:
            try:
                svc.close()
            except Exception:
                pass
