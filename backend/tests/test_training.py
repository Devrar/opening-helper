import random

from app.pgn_tree import parse_pgn
from app.training import candidates, interval_hours, line_weight, pick, tag
from sample_pgns import WHITE_REP

NOW = 1_000_000_000.0
HOUR = 3600


class Row(dict):
    pass


def stats(attempts, perfect, streak, hours_ago=0.0):
    return Row(attempts=attempts, perfect=perfect, mistakes=attempts - perfect, streak=streak,
               last_seen=NOW - hours_ago * HOUR)


def test_weights_prefer_unseen_and_failed():
    assert line_weight(None, NOW) > line_weight(stats(5, 5, 5), NOW)
    assert line_weight(stats(4, 1, 0), NOW) > line_weight(stats(4, 4, 4), NOW)
    assert line_weight(stats(4, 3, 0), NOW) > line_weight(None, NOW)


def test_perfect_lines_rest_then_come_back():
    just_done = line_weight(stats(1, 1, 1), NOW)
    assert just_done < line_weight(None, NOW) / 20
    # Due again once the interval has passed, and longer streaks rest longer.
    assert line_weight(stats(1, 1, 1, hours_ago=12), NOW) >= 1.0
    assert interval_hours(1) == 12 and interval_hours(3) == 48
    assert line_weight(stats(3, 3, 3, hours_ago=12), NOW) < line_weight(stats(1, 1, 1, hours_ago=12), NOW)


def test_through_node_filter_and_exclude():
    tree = parse_pgn(WHITE_REP)
    e5 = next(n.id for n in tree.nodes if n.san == "e5")
    cands = candidates(tree, 1, "white", {}, through_node=e5)
    assert [c.line.key for c in cands] == ["0:e2e4 e7e5 g1f3 b8c6 f1b5"]
    all_c = candidates(tree, 1, "white", {})
    excluded = {tag(c) for c in all_c[:2]}
    rng = random.Random(0)
    for _ in range(20):
        assert tag(pick(all_c, excluded, rng=rng).candidate) not in excluded


def test_rounds_cover_every_line_before_repeating():
    all_c = candidates(parse_pgn(WHITE_REP), 1, "white", {})
    keys = {tag(c) for c in all_c}
    rng = random.Random(1)
    for _ in range(10):
        done: set[str] = set()
        recent: list[str] = []
        seen = []
        while True:
            p = pick(all_c, set(recent), done, rng)
            if p.round_complete:
                break
            assert p.remaining == len(keys) - len(done)
            t = tag(p.candidate)
            seen.append(t)
            done.add(t)  # played perfectly
            recent = [t, *recent][:1]
        assert sorted(seen) == sorted(keys)  # each line exactly once per round
