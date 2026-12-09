import { Chess, type Square } from 'chess.js'

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

export interface PlayedMove {
  san: string
  uci: string
  fen: string
}

export function turnOf(fen: string): 'white' | 'black' {
  return fen.split(' ')[1] === 'b' ? 'black' : 'white'
}

/** Try a move from→to on `fen`. `promotion` defaults to queen. */
export function tryMove(fen: string, from: string, to: string, promotion = 'q'): PlayedMove | null {
  const chess = new Chess(fen)
  try {
    const m = chess.move({ from, to, promotion })
    return { san: m.san, uci: m.from + m.to + (m.promotion ?? ''), fen: chess.fen() }
  } catch {
    return null
  }
}

export function moveFromUci(fen: string, uci: string): PlayedMove | null {
  return tryMove(fen, uci.slice(0, 2), uci.slice(2, 4), uci[4] ?? 'q')
}

export function legalTargets(fen: string, from: string): string[] {
  const chess = new Chess(fen)
  try {
    return chess.moves({ square: from as Square, verbose: true }).map((m) => m.to)
  } catch {
    return []
  }
}

export function pieceColorAt(fen: string, square: string): 'white' | 'black' | null {
  const chess = new Chess(fen)
  const p = chess.get(square as Square)
  if (!p) return null
  return p.color === 'w' ? 'white' : 'black'
}

/** "12." for white, "12…" for black, based on the position *before* the move. */
export function moveNumberLabel(fenBefore: string): string {
  const [, turn, , , , full] = fenBefore.split(' ')
  return turn === 'w' ? `${full}.` : `${full}…`
}

export const NAG: Record<number, string> = {
  1: '!', 2: '?', 3: '!!', 4: '??', 5: '!?', 6: '?!', 10: '=', 13: '∞', 14: '⩲', 15: '⩱', 16: '±', 17: '∓', 18: '+−', 19: '−+',
}

export function formatScore(cp: number | null, mate: number | null): string {
  if (mate !== null && mate !== undefined) return mate > 0 ? `#${mate}` : `#-${Math.abs(mate)}`
  if (cp === null || cp === undefined) return '–'
  const v = cp / 100
  return (v > 0 ? '+' : '') + v.toFixed(2)
}

/** "12. Nf3 Nc6 13. Bb5" (or "12… Nc6 13. Bb5") for SAN moves played from `fenBefore`. */
export function formatLine(fenBefore: string, sans: string[]): string {
  const [, turn, , , , full] = fenBefore.split(' ')
  let n = Number(full) || 1
  let white = turn === 'w'
  const out: string[] = []
  sans.forEach((s, i) => {
    if (white) out.push(`${n}. ${s}`)
    else {
      out.push(i === 0 ? `${n}… ${s}` : s)
      n++
    }
    white = !white
  })
  return out.join(' ')
}
