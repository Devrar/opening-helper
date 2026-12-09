import pytest

from app.pgn_tree import PgnError, parse_pgn, user_moves_in_line
from sample_pgns import BLACK_REP, WHITE_REP


def test_lines_and_merging():
    tree = parse_pgn(BLACK_REP)
    keys = sorted(l.key for l in tree.lines())
    assert keys == sorted([
        "0:e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 a7a6",
        "0:e2e4 c7c5 b1c3 b8c6 g2g3 g7g6",
        "0:d2d4 d7d5 c2c4 e7e6 b1c3 g8f6",
        "0:d2d4 d7d5 c2c4 c7c6",
    ])
    # both chapters hang off one root
    assert tree.roots == [0]
    assert len(tree.nodes[0].children) == 2


def test_comments_and_nags():
    tree = parse_pgn(BLACK_REP)
    by_san = {n.san: n for n in tree.nodes if n.san}
    assert by_san["d6"].comments == ["Najdorf"]
    assert by_san["a6"].nags == [1]


def test_guess_color():
    assert parse_pgn(BLACK_REP).guess_color() == "black"
    assert parse_pgn(WHITE_REP).guess_color() == "white"


def test_user_moves_count():
    tree = parse_pgn(WHITE_REP)
    line = next(l for l in tree.lines() if l.key.endswith("c7c5 g1f3"))
    assert user_moves_in_line(tree, line, "white") == 2
    assert user_moves_in_line(tree, line, "black") == 1


def test_invalid_pgn():
    with pytest.raises(PgnError):
        parse_pgn("this is not a pgn")


def test_illegal_variation_is_reported():
    tree = parse_pgn('[Event "x"]\n\n1. d4 Nf6 2. c4 e6 (2. Bg5 Ne4) 3. Nc3 *')
    assert len(tree.lines()) == 1
    assert tree.warnings and "Bg5" in tree.warnings[0]
