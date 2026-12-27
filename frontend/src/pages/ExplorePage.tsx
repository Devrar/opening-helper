import { useEffect, useState } from 'react'
import { Board, type BoardArrow } from '../components/Board'
import { EnginePanel } from '../components/EnginePanel'
import { ExplorerPanel } from '../components/ExplorerPanel'
import { moveFromUci, START_FEN, tryMove, type PlayedMove } from '../lib/chess'

/** Free exploration: play any moves and look at the database and engine. */
export function ExplorePage() {
  const [moves, setMoves] = useState<PlayedMove[]>([])
  const [cursor, setCursor] = useState(0) // number of moves applied
  const [orientation, setOrientation] = useState<'white' | 'black'>('white')
  const [arrows, setArrows] = useState<BoardArrow[]>([])

  const fen = cursor === 0 ? START_FEN : moves[cursor - 1].fen
  const play = (mv: PlayedMove) => {
    // Playing the next move of the current line just steps forward.
    if (moves[cursor]?.uci === mv.uci) setCursor(cursor + 1)
    else {
      setMoves([...moves.slice(0, cursor), mv])
      setCursor(cursor + 1)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'SELECT' || document.querySelector('.modal')) return
      if (e.key === 'ArrowLeft') setCursor((c) => Math.max(0, c - 1))
      if (e.key === 'ArrowRight') setCursor((c) => Math.min(moves.length, c + 1))
      if (e.key === 'f') setOrientation((o) => (o === 'white' ? 'black' : 'white'))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [moves.length])

  const last = cursor > 0 ? moves[cursor - 1].uci : null
  return (
    <div className="page browse">
      <div className="board-col">
        <Board
          id="explore"
          fen={fen}
          orientation={orientation}
          onMove={(from, to) => {
            const mv = tryMove(fen, from, to)
            if (!mv) return false
            play(mv)
            return true
          }}
          lastMove={last ? [last.slice(0, 2), last.slice(2, 4)] : null}
          arrows={arrows}
        />
        <div className="nav-buttons">
          <button onClick={() => setCursor(0)} aria-label="Start">⏮</button>
          <button onClick={() => setCursor((c) => Math.max(0, c - 1))} aria-label="Back">◀</button>
          <button onClick={() => setCursor((c) => Math.min(moves.length, c + 1))} aria-label="Forward">▶</button>
          <button onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))} title="Flip board (F)">⇅</button>
          <button onClick={() => { setMoves([]); setCursor(0) }}>Reset</button>
        </div>
        <div className="gv-moves">
          {moves.map((m, i) => (
            <span key={i}>
              {i % 2 === 0 && <span className="mnum">{i / 2 + 1}.</span>}
              <button className={cursor === i + 1 ? 'mv current' : 'mv'} onClick={() => setCursor(i + 1)}>
                {m.san}
              </button>
            </span>
          ))}
        </div>
      </div>
      <div className="side-col">
        <ExplorerPanel
          fen={fen}
          onPlayMove={(uci) => {
            const mv = moveFromUci(fen, uci)
            if (mv) play(mv)
          }}
        />
        <EnginePanel fen={fen} onArrows={setArrows} onPlayMove={(uci) => {
          const mv = moveFromUci(fen, uci)
          if (mv) play(mv)
        }} />
      </div>
    </div>
  )
}
