"""Parse repertoire PGN files into a merged move tree and enumerate its lines.

A repertoire file usually contains one or more games ("chapters"), each with
nested variations. All games that start from the same position are merged into
a single tree, so the same move sequence in two chapters becomes one path.
Every root-to-leaf path is a *line* that can be trained.
"""

from __future__ import annotations

import io
from dataclasses import dataclass, field

import chess
import chess.pgn

NAG_SYMBOLS = {1: "!", 2: "?", 3: "!!", 4: "??", 5: "!?", 6: "?!"}


@dataclass
class Node:
    id: int
    parent: int | None
    san: str | None
    uci: str | None
    fen: str  # position *after* this move (for a root: the starting position)
    ply: int  # number of half-moves from the start of the game
    comments: list[str] = field(default_factory=list)
    nags: list[int] = field(default_factory=list)
    children: list[int] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "parent": self.parent,
            "san": self.san,
            "uci": self.uci,
            "fen": self.fen,
            "ply": self.ply,
            "comments": self.comments,
            "nags": self.nags,
            "children": self.children,
        }


@dataclass
class Line:
    key: str  # stable identifier: "<root index>:<uci uci ...>"
    nodes: list[int]  # node ids, root first


def _white_to_move(fen: str) -> bool:
    return fen.split(" ", 2)[1] == "w"


class PgnError(ValueError):
    pass


class RepertoireTree:
    def __init__(self) -> None:
        self.nodes: list[Node] = []
        self.roots: list[int] = []
        self._root_by_fen: dict[str, int] = {}
        # Problems python-chess hit while reading (e.g. an illegal move ends that variation).
        self.warnings: list[str] = []
        self._lines: list[Line] | None = None

    # ---- construction -------------------------------------------------
    def _new_node(self, **kw) -> Node:
        node = Node(id=len(self.nodes), **kw)
        self.nodes.append(node)
        return node

    def _root_for(self, board: chess.Board) -> Node:
        fen = board.fen()
        if fen not in self._root_by_fen:
            ply = (board.fullmove_number - 1) * 2 + (0 if board.turn == chess.WHITE else 1)
            node = self._new_node(parent=None, san=None, uci=None, fen=fen, ply=ply)
            self._root_by_fen[fen] = node.id
            self.roots.append(node.id)
        return self.nodes[self._root_by_fen[fen]]

    def _push_child(self, parent: Node, board: chess.Board, move: chess.Move) -> Node:
        """Push `move` on `board` and return the matching child of `parent` (created if new)."""
        uci = move.uci()
        for cid in parent.children:
            if self.nodes[cid].uci == uci:
                board.push(move)
                return self.nodes[cid]
        san = board.san(move)
        board.push(move)
        node = self._new_node(parent=parent.id, san=san, uci=uci, fen=board.fen(), ply=parent.ply + 1)
        parent.children.append(node.id)
        return node

    def add_game(self, game: chess.pgn.Game) -> None:
        board = game.board()
        root = self._root_for(board)
        for c in game.comments:
            if c and c not in root.comments:
                root.comments.append(c)
        self._walk(game, root, board)

    def _walk(self, pgn_node: chess.pgn.GameNode, tree_node: Node, board: chess.Board) -> None:
        for var in pgn_node.variations:
            move = var.move
            if move is None:  # python-chess only stores legal moves; illegal ones end up in game.errors
                continue
            child = self._push_child(tree_node, board, move)
            for c in var.comments:
                c = c.strip()
                if c and c not in child.comments:
                    child.comments.append(c)
            for nag in sorted(var.nags):
                if nag not in child.nags:
                    child.nags.append(nag)
            self._walk(var, child, board)
            board.pop()

    # ---- queries ------------------------------------------------------
    def lines(self) -> list[Line]:
        # Trees are immutable once parsed (and cached per PGN text), so compute once.
        if self._lines is None:
            self._lines = self._compute_lines()
        return self._lines

    def _compute_lines(self) -> list[Line]:
        out: list[Line] = []
        for ri, rid in enumerate(self.roots):
            stack: list[tuple[int, list[int]]] = [(rid, [rid])]
            while stack:
                nid, path = stack.pop()
                node = self.nodes[nid]
                if not node.children:
                    if len(path) > 1:
                        ucis = " ".join(self.nodes[i].uci for i in path[1:])  # type: ignore[misc]
                        out.append(Line(key=f"{ri}:{ucis}", nodes=path))
                    continue
                for cid in reversed(node.children):
                    stack.append((cid, path + [cid]))
        return out

    def guess_color(self) -> str:
        """Guess which side the repertoire is for.

        In a repertoire the *opponent's* moves branch (you prepare against
        several replies) while yours mostly don't, so the side that branches
        more is the opponent.
        """
        branching = {chess.WHITE: 0, chess.BLACK: 0}
        for node in self.nodes:
            if len(node.children) > 1:
                branching[_white_to_move(node.fen)] += len(node.children) - 1
        return "black" if branching[chess.WHITE] > branching[chess.BLACK] else "white"

    def to_dict(self) -> dict:
        return {
            "roots": self.roots,
            "nodes": [n.to_dict() for n in self.nodes],
            "lines": [{"key": l.key, "nodes": l.nodes} for l in self.lines()],
        }


def parse_pgn(text: str) -> RepertoireTree:
    tree = RepertoireTree()
    stream = io.StringIO(text)
    games = 0
    while True:
        try:
            game = chess.pgn.read_game(stream)
        except Exception as exc:  # malformed input
            raise PgnError(f"could not parse PGN: {exc}") from exc
        if game is None:
            break
        for err in game.errors:
            # python-chess skips the rest of a variation after an illegal/ambiguous move.
            msg = str(err).split(" while parsing ")[0]
            chapter = game.headers.get("Event", "?")
            tree.warnings.append(f"{chapter}: {msg}" if chapter not in ("", "?") else msg)
        tree.add_game(game)
        games += 1
    if games == 0 or not tree.lines():
        raise PgnError("no moves found in PGN")
    return tree


def user_moves_in_line(tree: RepertoireTree, line: Line, color: str) -> int:
    """Number of moves the user has to find in this line."""
    want_white = color == "white"
    count = 0
    for nid in line.nodes[1:]:
        node = tree.nodes[nid]
        parent = tree.nodes[node.parent]  # type: ignore[index]
        if _white_to_move(parent.fen) == want_white:
            count += 1
    return count
