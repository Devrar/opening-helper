import { useEffect, useRef, useState } from 'react'
import type { EngineLine } from '../api'
import { formatLine, formatScore } from '../lib/chess'
import type { BoardArrow } from './Board'

interface Props {
  fen: string
  /** Report the best move as an arrow for the board. */
  onArrows?: (arrows: BoardArrow[]) => void
  /** Clicking a line plays its first move (optional). */
  onPlayMove?: (uci: string) => void
}

interface LiveInfo {
  fen: string
  depth: number | null
  nps: number | null
  done: boolean
  game_over?: boolean
  lines: EngineLine[]
}

const DEPTH_OPTIONS: [number, string][] = [
  [22, '22'],
  [30, '30'],
  [99, '∞'],
]

function useStoredState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw === null ? initial : (JSON.parse(raw) as T)
    } catch {
      return initial
    }
  })
  return [
    value,
    (v: T) => {
      setValue(v)
      localStorage.setItem(key, JSON.stringify(v))
    },
  ]
}

/** One WebSocket per mounted panel; the server runs a Stockfish process for it. */
function useLiveEngine(fen: string, enabled: boolean, multipv: number, maxDepth: number) {
  const [info, setInfo] = useState<LiveInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const ws = useRef<WebSocket | null>(null)
  const fenRef = useRef(fen)
  fenRef.current = fen

  useEffect(() => {
    if (!enabled) return
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const sock = new WebSocket(`${proto}://${location.host}/api/engine/ws`)
    ws.current = sock
    sock.onopen = () => setReady(true)
    sock.onmessage = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.type === 'error') setError(msg.message)
      else if (msg.type === 'info' && msg.fen === fenRef.current) {
        setError(null)
        setInfo(msg as LiveInfo)
      }
    }
    sock.onerror = () => setError('Lost connection to the engine')
    sock.onclose = () => setReady(false)
    return () => {
      sock.close()
      ws.current = null
      setReady(false)
      setInfo(null)
    }
  }, [enabled])

  // Each new position (or setting) replaces the running search immediately.
  useEffect(() => {
    if (!enabled || !ready || !ws.current) return
    ws.current.send(JSON.stringify({ type: 'analyse', fen, multipv, max_depth: maxDepth }))
  }, [fen, enabled, ready, multipv, maxDepth])

  const current = info && info.fen === fen ? info : null
  return { info: current, error, connecting: enabled && !ready }
}

/** Horizontal gauge: share of the bar is White's winning chances. */
function EvalGauge({ line }: { line: EngineLine | undefined }) {
  let white = 50
  if (line) {
    if (line.mate !== null && line.mate !== undefined) white = line.mate > 0 ? 100 : 0
    else if (line.cp !== null) white = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * line.cp)) - 1) // Lichess' win% curve
  }
  return (
    <div className="eval-gauge" aria-hidden="true">
      <div className="eval-gauge-white" style={{ width: `${white}%` }} />
    </div>
  )
}

const fmtNps = (nps: number | null) =>
  !nps ? '' : nps >= 1e6 ? `${(nps / 1e6).toFixed(1)}M n/s` : `${Math.round(nps / 1e3)}k n/s`

export function EnginePanel({ fen, onArrows, onPlayMove }: Props) {
  const [enabled, setEnabled] = useStoredState('engine-on', false)
  const [multipv, setMultipv] = useStoredState('engine-multipv', 3)
  const [maxDepth, setMaxDepth] = useStoredState('engine-max-depth', 30)
  const { info, error, connecting } = useLiveEngine(fen, enabled, multipv, maxDepth)

  const best = info?.lines[0]?.pv_uci[0]
  useEffect(() => {
    onArrows?.(enabled && best ? [{ from: best.slice(0, 2), to: best.slice(2, 4) }] : [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [best, enabled])

  const main = info?.lines[0]
  const searching = enabled && (!info || !info.done)

  return (
    <div className="panel engine">
      <div className="engine-head">
        <label className="switch">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span>Stockfish</span>
        </label>
        {enabled && main && (
          <span className={`score big ${(main.mate ?? main.cp ?? 0) >= 0 ? 'pos' : 'neg'}`}>{formatScore(main.cp, main.mate)}</span>
        )}
        {enabled && (
          <span className="small muted engine-stats">
            {info?.depth ? `depth ${info.depth}${maxDepth < 99 ? `/${maxDepth}` : ''}` : connecting ? 'starting…' : ''}
            {info?.nps ? ` · ${fmtNps(info.nps)}` : ''}
          </span>
        )}
        {searching && <span className="spinner" aria-label="Analysing" />}
        <span className="engine-settings small muted">
          <label>
            lines{' '}
            <select value={multipv} onChange={(e) => setMultipv(Number(e.target.value))}>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
          <label>
            depth{' '}
            <select value={maxDepth} onChange={(e) => setMaxDepth(Number(e.target.value))}>
              {DEPTH_OPTIONS.map(([d, label]) => (
                <option key={d} value={d}>{label}</option>
              ))}
            </select>
          </label>
        </span>
      </div>
      {enabled && <EvalGauge line={main} />}
      {error && <p className="error">{error}</p>}
      {enabled && info?.game_over && <p className="muted">Game over.</p>}
      {enabled && info && info.lines.length > 0 && (
        <ol className="engine-lines">
          {info.lines.map((l, i) => (
            <li
              key={i}
              className={onPlayMove ? 'clickable' : ''}
              onClick={() => l.pv_uci[0] && onPlayMove?.(l.pv_uci[0])}
              title={onPlayMove ? 'Click to play the first move' : undefined}
            >
              <span className={`score ${(l.mate ?? l.cp ?? 0) >= 0 ? 'pos' : 'neg'}`}>{formatScore(l.cp, l.mate)}</span>
              <span className="pv">{formatLine(fen, l.pv_san.slice(0, 12))}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
