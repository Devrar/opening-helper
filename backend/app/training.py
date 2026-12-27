"""Choosing which line to train next.

Two mechanisms:

* Within a session, training goes in rounds: a line played perfectly is set
  aside until every other line has been played (the client sends those as
  ``done``). Lines with mistakes stay in the round and come back soon, but
  never immediately (``recent``).
* Across sessions, a spaced-repetition weight: every perfect streak earns a
  longer interval (12h, 1d, 2d, 4d, ...). A line that is not due yet is much
  less likely to be picked; unseen and failed lines come first.
"""

from __future__ import annotations

import random
import sqlite3
import time
from dataclasses import dataclass

from .pgn_tree import Line, RepertoireTree, user_moves_in_line


@dataclass
class Candidate:
    repertoire_id: int
    color: str
    line: Line
    weight: float


UNSEEN_WEIGHT = 4.0
BASE_INTERVAL_H = 12.0
MAX_STREAK_DOUBLINGS = 8  # longest interval: 12h * 2^7 = 64 days


def interval_hours(streak: int) -> float:
    """How long a line rests after `streak` consecutive perfect attempts."""
    return BASE_INTERVAL_H * 2 ** (min(streak, MAX_STREAK_DOUBLINGS) - 1)


def line_weight(stats: sqlite3.Row | None, now: float | None = None) -> float:
    if stats is None or stats["attempts"] == 0:
        return UNSEEN_WEIGHT
    error_rate = 1 - stats["perfect"] / stats["attempts"]
    weight = 1.0 + 3.0 * error_rate
    streak = stats["streak"]
    if streak == 0:
        return weight + 3.0  # failed last time: bring it back soon
    elapsed_h = ((now or time.time()) - (stats["last_seen"] or 0)) / 3600
    due = elapsed_h / interval_hours(streak)  # < 1: still resting, > 1: overdue
    return weight * min(max(due, 0.05), 2.0)


def candidates(
    tree: RepertoireTree,
    repertoire_id: int,
    color: str,
    stats: dict[str, sqlite3.Row],
    through_node: int | None = None,
) -> list[Candidate]:
    out = []
    for line in tree.lines():
        if through_node is not None and through_node not in line.nodes:
            continue
        if user_moves_in_line(tree, line, color) == 0:
            continue
        out.append(Candidate(repertoire_id, color, line, line_weight(stats.get(line.key))))
    return out


def tag(c: Candidate) -> str:
    return f"{c.repertoire_id}|{c.line.key}"


@dataclass
class Pick:
    candidate: Candidate
    round_complete: bool  # every line was done: the client should start a new round
    remaining: int  # lines still to play in the current round, including this one


def pick(
    cands: list[Candidate],
    recent: set[str],
    done: set[str] = frozenset(),
    rng: random.Random | None = None,
) -> Pick | None:
    if not cands:
        return None
    rng = rng or random.Random()
    todo = [c for c in cands if tag(c) not in done]
    round_complete = not todo
    if round_complete:
        todo = cands
    pool = [c for c in todo if tag(c) not in recent] or todo
    chosen = rng.choices(pool, weights=[c.weight for c in pool], k=1)[0]
    return Pick(chosen, round_complete, len(todo))
