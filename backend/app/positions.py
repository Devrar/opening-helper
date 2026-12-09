"""Position hashing shared by the explorer index builder and the query side.

We hash python-chess's transposition key (piece bitboards, side to move,
castling rights, *legal* en-passant square) with BLAKE2b. It identifies the
same positions as a Zobrist hash but is ~50x cheaper to compute in Python
than ``chess.polyglot.zobrist_hash``, which matters when indexing ~10M games.
"""

from __future__ import annotations

import hashlib
import struct

import chess

HASH_SCHEME = "blake2b-tkey-v1"
_PACK = struct.Struct("<11Q").pack


def position_hash(board: chess.Board) -> int:
    """Unsigned 64-bit hash of the position (ignores move counters)."""
    ep = board.ep_square if board.has_legal_en_passant() else 64
    data = _PACK(
        board.pawns,
        board.knights,
        board.bishops,
        board.rooks,
        board.queens,
        board.kings,
        board.occupied_co[chess.WHITE],
        board.occupied_co[chess.BLACK],
        1 if board.turn else 0,
        board.clean_castling_rights(),
        ep,
    )
    return int.from_bytes(hashlib.blake2b(data, digest_size=8).digest(), "little")


def to_signed(h: int) -> int:
    """SQLite integers are signed 64-bit."""
    return h - (1 << 64) if h >= (1 << 63) else h


def position_key(board: chess.Board) -> int:
    """The value stored in the explorer's ``hash`` columns."""
    return to_signed(position_hash(board))

