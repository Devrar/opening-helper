import { useEffect, useState } from 'react'
import { api, type FullGame } from '../api'
import { useAsync } from '../lib/useAsync'
import { Board } from './Board'

const posKey = (fen: string) => fen.split(' ').slice(0, 4).join(' ')

interface Props {
  gameId: number
  /** Start the viewer at the first ply reaching this position. */
  focusFen?: string
  onClose: () => void
}

export function GameViewer({ gameId, focusFen, onClose }: Props) {
  const { data, error } = useAsync<FullGame>(() => api.explorerGame(gameId), String(gameId))
  const [ply, setPly] = useState(0)

  useEffect(() => {
    if (!data) return
    const idx = focusFen ? data.moves.findIndex((m) => posKey(m.fen) === posKey(focusFen)) : -1
    setPly(idx >= 0 ? idx + 1 : 0)
  }, [data, focusFen])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (!data) return
      if (e.key === 'ArrowLeft') setPly((p) => Math.max(0, p - 1))
      if (e.key === 'ArrowRight') setPly((p) => Math.min(data.moves.length, p + 1))
      if (e.key === 'Home') setPly(0)
      if (e.key === 'End') setPly(data.moves.length)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [data, onClose])

  const fen = data ? (ply === 0 ? data.start_fen : data.moves[ply - 1].fen) : undefined
  const last = data && ply > 0 ? data.moves[ply - 1].uci : null
  const h = data?.headers ?? {}
  const orientation = 'white'

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal game-viewer" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Game viewer">
        <button className="close" onClick={onClose} aria-label="Close">×</button>
        {error && <p className="error">{error.message}</p>}
        {!data && !error && <p className="muted">Loading game…</p>}
        {data && fen && (
          <div className="gv-layout">
            <div className="gv-board">
              <Board id="gv" fen={fen} orientation={orientation} lastMove={last ? [last.slice(0, 2), last.slice(2, 4)] : null} />
              <div className="nav-buttons">
                <button onClick={() => setPly(0)} aria-label="Start">⏮</button>
                <button onClick={() => setPly((p) => Math.max(0, p - 1))} aria-label="Back">◀</button>
                <button onClick={() => setPly((p) => Math.min(data.moves.length, p + 1))} aria-label="Forward">▶</button>
                <button onClick={() => setPly(data.moves.length)} aria-label="End">⏭</button>
              </div>
            </div>
            <div className="gv-side">
              <h3>
                {h.White} {h.WhiteElo && h.WhiteElo !== '0' ? `(${h.WhiteElo})` : ''} – {h.Black}{' '}
                {h.BlackElo && h.BlackElo !== '0' ? `(${h.BlackElo})` : ''}
              </h3>
              <p className="muted">
                {[h.Event, h.Site, h.Date, h.Round && h.Round !== '?' ? `round ${h.Round}` : null].filter((x) => x && x !== '?').join(' · ')}
              </p>
              <p>
                <b>{h.Result}</b> {h.ECO ? <span className="muted">· {h.ECO}</span> : null}
              </p>
              <div className="gv-moves">
                {data.moves.map((m, i) => (
                  <span key={i}>
                    {i % 2 === 0 && <span className="mnum">{i / 2 + 1}.</span>}
                    <button className={ply === i + 1 ? 'mv current' : 'mv'} onClick={() => setPly(i + 1)}>
                      {m.san}
                    </button>
                    {m.comment && <span className="comment"> {m.comment} </span>}
                  </span>
                ))}
                <span className="mv-result">{h.Result}</span>
              </div>
              <details className="pgn-details">
                <summary>PGN</summary>
                <textarea readOnly value={data.pgn} rows={8} />
              </details>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
