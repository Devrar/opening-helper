"""Choosing which line to train next.

Lines are picked at random, weighted so that lines you have never seen or
keep getting wrong come up more often, and lines you know well (long streak
of perfect attempts) come up less.
"""

from __future__ import annotations

import random
import sqlite3
from dataclasses import dataclass

from .pgn_tree import Line, RepertoireTree, user_moves_in_line


@dataclass
class Candidate:
    repertoire_id: int
    color: str
    line: Line
    weight: float


def line_weight(stats: sqlite3.Row | None) -> float:
    if stats is None or stats["attempts"] == 0:
        return 3.0
    attempts = stats["attempts"]
    error_rate = 1 - stats["perfect"] / attempts
    weight = 1.0 + 4.0 * error_rate
    if stats["streak"] == 0:
        weight += 1.5  # failed last time: bring it back soon
    weight /= 1 + min(stats["streak"], 6) * 0.5
    return max(weight, 0.1)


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


def pick(cands: list[Candidate], exclude: set[str], rng: random.Random | None = None) -> Candidate | None:
    rng = rng or random.Random()
    pool = [c for c in cands if f"{c.repertoire_id}|{c.line.key}" not in exclude] or cands
    if not pool:
        return None
    return rng.choices(pool, weights=[c.weight for c in pool], k=1)[0]
