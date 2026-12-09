import random

from app.pgn_tree import parse_pgn
from app.training import candidates, line_weight, pick
from sample_pgns import WHITE_REP


class Row(dict):
    pass


def stats(attempts, perfect, streak):
    return Row(attempts=attempts, perfect=perfect, mistakes=attempts - perfect, streak=streak)


def test_weights_prefer_unseen_and_failed():
    assert line_weight(None) > line_weight(stats(5, 5, 5))
    assert line_weight(stats(4, 1, 0)) > line_weight(stats(4, 4, 4))


def test_through_node_filter_and_exclude():
    tree = parse_pgn(WHITE_REP)
    e5 = next(n.id for n in tree.nodes if n.san == "e5")
    cands = candidates(tree, 1, "white", {}, through_node=e5)
    assert [c.line.key for c in cands] == ["0:e2e4 e7e5 g1f3 b8c6 f1b5"]
    all_c = candidates(tree, 1, "white", {})
    excluded = {f"1|{c.line.key}" for c in all_c[:2]}
    rng = random.Random(0)
    for _ in range(20):
        assert f"1|{pick(all_c, excluded, rng).line.key}" not in excluded
