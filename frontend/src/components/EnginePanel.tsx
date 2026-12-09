import { useEffect, useState } from 'react'
import { api, type EngineLine } from '../api'
import { formatLine, formatScore } from '../lib/chess'
import type { BoardArrow } from './Board'

interface Props {
  fen: string
  /** Report the best move as an arrow for the board. */
  onArrows?: (arrows: BoardArrow[]) => void
}

export function EnginePanel({ fen, onArrows }: Props) {
  const [enabled, setEnabled] = useState(false)
  const [depth, setDepth] = useState(20)
  const [lines, setLines] = useState<EngineLine[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!enabled) {
      setLines(null)
      onArrows?.([])
      return
    }
    let alive = true
    setBusy(true)
    setError(null)
    // Small debounce so stepping quickly through moves doesn't queue many searches.
    const t = setTimeout(() => {
      api.analyse(fen, depth, 3).then(
        (r) => {
          if (!alive) return
          setLines(r.lines)
          setBusy(false)
          const best = r.lines[0]?.pv_uci[0]
          onArrows?.(best ? [{ from: best.slice(0, 2), to: best.slice(2, 4) }] : [])
        },
        (e: Error) => {
          if (!alive) return
          setError(e.message)
          setBusy(false)
        },
      )
    }, 250)
    return () => {
      alive = false
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fen, enabled, depth])

  return (
    <div className="panel engine">
      <div className="engine-head">
        <label className="switch">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span>Stockfish</span>
        </label>
        <label className="small muted">
          depth{' '}
          <select value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
            {[14, 18, 20, 24, 28].map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </label>
        {busy && <span className="spinner" aria-label="Analysing" />}
      </div>
      {error && <p className="error">{error}</p>}
      {enabled && lines && lines.length === 0 && <p className="muted">Game over.</p>}
      {enabled && lines && (
        <ol className={busy ? 'engine-lines loading-fade' : 'engine-lines'}>
          {lines.map((l, i) => (
            <li key={i}>
              <span className={`score ${(l.mate ?? l.cp ?? 0) >= 0 ? 'pos' : 'neg'}`}>{formatScore(l.cp, l.mate)}</span>
              <span className="pv">
                {formatLine(fen, l.pv_san.slice(0, 10))}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
