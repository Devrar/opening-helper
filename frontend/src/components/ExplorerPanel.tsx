import { useState } from 'react'
import { api, type ExplorerMove, type GameHeader } from '../api'
import { useAsync } from '../lib/useAsync'
import { GameViewer } from './GameViewer'
import { HistoryChart } from './HistoryChart'

type Tab = 'moves' | 'history' | 'games'

interface Props {
  fen: string
  /** Clicking a move in the table plays it (optional). */
  onPlayMove?: (uci: string) => void
  /** Moves to mark as "in your repertoire" (uci). */
  repertoireMoves?: string[]
}

const fmt = (n: number) => n.toLocaleString()
const pct = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0)

export function ResultBar({ white, draws, black }: { white: number; draws: number; black: number }) {
  const total = white + draws + black
  if (!total) return null
  const w = (white / total) * 100
  const d = (draws / total) * 100
  const b = 100 - w - d
  const label = `White wins ${Math.round(w)}%, draws ${Math.round(d)}%, Black wins ${Math.round(b)}%`
  return (
    <div className="result-bar" title={label} aria-label={label}>
      <span className="rb-white" style={{ width: `${w}%` }}>{w >= 14 ? `${Math.round(w)}%` : ''}</span>
      <span className="rb-draw" style={{ width: `${d}%` }}>{d >= 14 ? `${Math.round(d)}%` : ''}</span>
      <span className="rb-black" style={{ width: `${b}%` }}>{b >= 14 ? `${Math.round(b)}%` : ''}</span>
    </div>
  )
}

export function ExplorerPanel({ fen, onPlayMove, repertoireMoves = [] }: Props) {
  const [tab, setTab] = useState<Tab>('moves')
  const [openGame, setOpenGame] = useState<number | null>(null)
  const status = useAsync(() => api.explorerStatus(), 'status')

  if (!status.data) return <div className="panel explorer"><p className="muted">{status.error ? status.error.message : 'Loading…'}</p></div>
  if (!status.data.available) {
    return (
      <div className="panel explorer">
        <h3>Opening explorer</h3>
        <p className="muted">
          The explorer index isn't built yet ({status.data.reason}). Build it once from your SCID database:
        </p>
        <pre className="code">cd backend && uv run python -m app.explorer.build</pre>
        <p className="muted small">Database: {status.data.scid_db}</p>
      </div>
    )
  }

  return (
    <div className="panel explorer">
      <div className="tabs" role="tablist">
        {(['moves', 'history', 'games'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'tab active' : 'tab'} onClick={() => setTab(t)}>
            {t === 'moves' ? 'Moves' : t === 'history' ? 'History' : 'Key games'}
          </button>
        ))}
        {status.data.stale && <span className="badge warn" title="The SCID database changed since the index was built">index outdated</span>}
      </div>
      {tab === 'moves' && <MovesTab fen={fen} onPlayMove={onPlayMove} repertoireMoves={repertoireMoves} />}
      {tab === 'history' && <HistoryTab fen={fen} />}
      {tab === 'games' && <GamesTab fen={fen} onOpen={setOpenGame} />}
      {status.data.max_ply ? (
        <p className="muted small foot">
          {fmt(status.data.games_indexed ?? 0)} games indexed · first {status.data.max_ply / 2} moves of each game
        </p>
      ) : null}
      {openGame !== null && <GameViewer gameId={openGame} focusFen={fen} onClose={() => setOpenGame(null)} />}
    </div>
  )
}

function MovesTab({ fen, onPlayMove, repertoireMoves }: { fen: string; onPlayMove?: (uci: string) => void; repertoireMoves: string[] }) {
  const { data, error, loading } = useAsync(() => api.explorerMoves(fen), fen)
  if (error) return <p className="error">{error.message}</p>
  if (!data) return <p className="muted">{loading ? 'Loading…' : ''}</p>
  if (data.total === 0)
    return <p className="muted">No master games reach this position (or it's beyond the indexed depth).</p>
  return (
    <div className={loading ? 'loading-fade' : ''}>
      <p className="muted small">
        {fmt(data.total)} games from this position
      </p>
      <table className="moves-table">
        <thead>
          <tr>
            <th>Move</th>
            <th className="num">Games</th>
            <th className="bar-col">White / Draw / Black</th>
            <th className="num">Avg Elo</th>
            <th className="num">Years</th>
          </tr>
        </thead>
        <tbody>
          {data.moves.map((m: ExplorerMove) => (
            <tr key={m.uci} className={onPlayMove ? 'clickable' : ''} onClick={() => onPlayMove?.(m.uci)}>
              <td className="san">
                {m.san}
                {repertoireMoves.includes(m.uci) && <span className="rep-dot" title="In your repertoire">●</span>}
              </td>
              <td className="num">
                {fmt(m.games)} <span className="muted">{pct(m.games, data.total)}%</span>
              </td>
              <td className="bar-col">
                <ResultBar white={m.white} draws={m.draws} black={m.black} />
              </td>
              <td className="num">{m.avg_elo ?? '–'}</td>
              <td className="num muted">{m.first_year && m.last_year ? `${m.first_year}–${m.last_year}` : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function HistoryTab({ fen }: { fen: string }) {
  const { data, error, loading } = useAsync(() => api.explorerHistory(fen), fen)
  if (error) return <p className="error">{error.message}</p>
  if (!data) return <p className="muted">{loading ? 'Loading…' : ''}</p>
  if (!data.decades.length) return <p className="muted">No dated games for this position.</p>
  return <HistoryChart history={data} />
}

function GameRow({ g, onOpen }: { g: GameHeader; onOpen: (id: number) => void }) {
  return (
    <li>
      <button className="game-row" onClick={() => onOpen(g.id)}>
        <span className="players">
          {g.white} {g.white_elo ? <span className="muted">({g.white_elo})</span> : null} – {g.black}{' '}
          {g.black_elo ? <span className="muted">({g.black_elo})</span> : null}
        </span>
        <span className="result">{g.result}</span>
        <span className="meta muted">
          {g.year ?? '????'} · {g.event !== '?' ? g.event : g.site} · played <b>{g.move}</b>
        </span>
      </button>
    </li>
  )
}

function GamesTab({ fen, onOpen }: { fen: string; onOpen: (id: number) => void }) {
  const { data, error, loading } = useAsync(() => api.explorerGames(fen), fen)
  if (error) return <p className="error">{error.message}</p>
  if (!data) return <p className="muted">{loading ? 'Loading…' : ''}</p>
  if (!data.top.length) return <p className="muted">No games for this position.</p>
  return (
    <div className="games-tab">
      <h4>Strongest games</h4>
      <p className="muted small">Highest average rating of the two players.</p>
      <ul className="game-list">
        {data.top.map((g) => (
          <GameRow key={`t${g.id}`} g={g} onOpen={onOpen} />
        ))}
      </ul>
      {data.early.length > 0 && (
        <>
          <h4>Earliest games</h4>
          <p className="muted small">The first recorded games to reach this position.</p>
          <ul className="game-list">
            {data.early.map((g) => (
              <GameRow key={`e${g.id}`} g={g} onOpen={onOpen} />
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
