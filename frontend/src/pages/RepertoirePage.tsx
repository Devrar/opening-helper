import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, type CheckJob, type CheckResult, type Color, type Repertoire } from '../api'
import { Board, type BoardArrow } from '../components/Board'
import { EnginePanel } from '../components/EnginePanel'
import { ExplorerPanel } from '../components/ExplorerPanel'
import { MoveTree } from '../components/MoveTree'
import { formatLine, formatScore, moveFromUci, tryMove, type PlayedMove } from '../lib/chess'
import { navigate } from '../lib/router'

type SideTab = 'explorer' | 'engine' | 'check'

export function RepertoirePage({ id, initialNode }: { id: number; initialNode: number | null }) {
  const [rep, setRep] = useState<Repertoire | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [current, setCurrent] = useState(initialNode ?? 0)
  const [extra, setExtra] = useState<PlayedMove[]>([]) // moves played beyond the repertoire
  const [orientation, setOrientation] = useState<Color>('white')
  const [tab, setTab] = useState<SideTab>('explorer')
  const [engineArrows, setEngineArrows] = useState<BoardArrow[]>([])
  const [checks, setChecks] = useState<Record<string, CheckResult>>({})

  const load = useCallback(() => {
    api.getRepertoire(id).then(
      (r) => {
        setRep(r)
        setOrientation(r.color)
      },
      (e: Error) => setError(e.message),
    )
  }, [id])
  useEffect(load, [load])

  const nodes = rep?.tree.nodes
  const node = nodes?.[current]
  const fen = extra.length ? extra[extra.length - 1].fen : node?.fen

  const select = (nid: number) => {
    setExtra([])
    setCurrent(nid)
  }

  const goBack = useCallback(() => {
    if (extra.length) setExtra((e) => e.slice(0, -1))
    else if (node?.parent !== null && node?.parent !== undefined) setCurrent(node.parent)
  }, [extra.length, node])

  const goForward = useCallback(() => {
    if (!extra.length && node?.children.length) setCurrent(node.children[0])
  }, [extra.length, node])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || document.querySelector('.modal')) return
      if (e.key === 'ArrowLeft') goBack()
      if (e.key === 'ArrowRight') goForward()
      if (e.key === 'f') setOrientation((o) => (o === 'white' ? 'black' : 'white'))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [goBack, goForward])

  const play = (mv: PlayedMove) => {
    if (!extra.length && node) {
      const child = node.children.find((c) => nodes![c].uci === mv.uci)
      if (child !== undefined) {
        setCurrent(child)
        return
      }
    }
    setExtra((e) => [...e, mv])
  }

  const onMove = (from: string, to: string) => {
    if (!fen) return false
    const mv = tryMove(fen, from, to)
    if (!mv) return false
    play(mv)
    return true
  }

  const lastUci = extra.length ? extra[extra.length - 1].uci : node?.uci
  const repMovesHere = !extra.length && node ? node.children.map((c) => nodes![c].uci!) : []
  const pathToCurrent = useMemo(() => {
    if (!nodes) return []
    const path: number[] = []
    for (let n: number | null = current; n !== null; n = nodes[n].parent) path.unshift(n)
    return path
  }, [nodes, current])

  if (error) return <div className="page"><p className="error">{error}</p></div>
  if (!rep || !node || !fen) return <div className="page"><p className="muted">Loading…</p></div>

  return (
    <div className="page browse">
      <div className="board-col">
        <Board
          id="browse"
          fen={fen}
          orientation={orientation}
          onMove={onMove}
          lastMove={lastUci ? [lastUci.slice(0, 2), lastUci.slice(2, 4)] : null}
          arrows={tab === 'engine' ? engineArrows : []}
        />
        <div className="nav-buttons">
          <button onClick={() => select(rep.tree.roots[0])} aria-label="Start">⏮</button>
          <button onClick={goBack} aria-label="Back">◀</button>
          <button onClick={goForward} aria-label="Forward">▶</button>
          <button onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))} title="Flip board (F)">⇅</button>
        </div>
        {extra.length > 0 && (
          <p className="off-book">
            Outside your repertoire: {formatLine(node.fen, extra.map((m) => m.san))}{' '}
            <button className="link-btn" onClick={() => setExtra([])}>back to repertoire</button>
          </p>
        )}
      </div>

      <div className="side-col">
        <div className="panel">
          <div className="rep-head">
            <h2>{rep.name}</h2>
            <div className="segmented small" role="group" aria-label="Side">
              {(['white', 'black'] as Color[]).map((c) => (
                <button
                  key={c}
                  className={rep.color === c ? 'active' : ''}
                  onClick={async () => {
                    await api.updateRepertoire(rep.id, { color: c })
                    load()
                  }}
                >
                  <span className={`piece-dot ${c}`} /> {c}
                </button>
              ))}
            </div>
          </div>
          <div className="card-actions">
            <button className="primary" onClick={() => navigate(`/train?reps=${rep.id}`)}>Train all</button>
            <button
              onClick={() => navigate(`/train?reps=${rep.id}&node=${current}`)}
              disabled={current === rep.tree.roots[0]}
              title="Only lines that go through the selected move"
            >
              Train this branch
            </button>
            <a className="button ghost" href={`/api/repertoires/${rep.id}/pgn`} download={rep.filename ?? `${rep.name}.pgn`}>
              Download PGN
            </a>
          </div>
          <MoveTree
            nodes={rep.tree.nodes}
            roots={rep.tree.roots}
            current={extra.length ? -1 : current}
            onSelect={select}
            checks={checks}
            userColor={rep.color}
          />
        </div>

        <div className="panel side-tabs">
          <div className="tabs" role="tablist">
            {(['explorer', 'engine', 'check'] as SideTab[]).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'tab active' : 'tab'} onClick={() => setTab(t)}>
                {t === 'explorer' ? 'Database' : t === 'engine' ? 'Engine' : 'Check with Stockfish'}
              </button>
            ))}
          </div>
        </div>
        {tab === 'explorer' && (
          <ExplorerPanel fen={fen} repertoireMoves={repMovesHere} onPlayMove={(uci) => {
            const mv = moveFromUci(fen, uci)
            if (mv) play(mv)
          }} />
        )}
        {tab === 'engine' && <EnginePanel fen={fen} onArrows={setEngineArrows} />}
        {tab === 'check' && (
          <CheckPanel rep={rep} linePath={pathToCurrent} onResults={setChecks} onSelect={select} />
        )}
      </div>
    </div>
  )
}

function CheckPanel({
  rep,
  linePath,
  onResults,
  onSelect,
}: {
  rep: Repertoire
  linePath: number[]
  onResults: (r: Record<string, CheckResult>) => void
  onSelect: (id: number) => void
}) {
  const storageKey = `check-job-${rep.id}`
  const [depth, setDepth] = useState(18)
  const [job, setJob] = useState<CheckJob | null>(null)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<number | null>(null)

  const poll = useCallback(
    (jobId: string) => {
      const tick = () =>
        api.getCheck(jobId).then(
          (j) => {
            setJob(j)
            if (j.results) onResults(j.results)
            if (j.status === 'running') timer.current = window.setTimeout(tick, 700)
          },
          () => localStorage.removeItem(storageKey), // server restarted: job is gone
        )
      tick()
    },
    [onResults, storageKey],
  )

  // Resume the last check of this repertoire, if the server still has it.
  useEffect(() => {
    const last = localStorage.getItem(storageKey)
    if (last) poll(last)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [poll, storageKey])

  const start = async (nodes?: number[]) => {
    setError(null)
    try {
      const j = await api.startCheck(rep.id, depth, nodes)
      localStorage.setItem(storageKey, j.id)
      setJob(j)
      poll(j.id)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const flagged = useMemo(() => {
    if (!job?.results) return []
    const order = { blunder: 0, mistake: 1, inaccuracy: 2 }
    return Object.entries(job.results)
      .filter(([, r]) => r.flag && r.mover === rep.color)
      .map(([id, r]) => ({ id: Number(id), r }))
      .sort((a, b) => order[a.r.flag!] - order[b.r.flag!] || (b.r.loss ?? 0) - (a.r.loss ?? 0))
  }, [job, rep.color])

  const nodes = rep.tree.nodes
  const describe = (id: number) => {
    const path: number[] = []
    for (let n: number | null = id; n !== null && nodes[n].parent !== null; n = nodes[n].parent) path.unshift(n)
    const root = nodes[path.length ? nodes[path[0]].parent! : id]
    return formatLine(root.fen, path.map((p) => nodes[p].san!))
  }

  const running = job?.status === 'running'
  return (
    <div className="panel check">
      <p className="muted small">
        Stockfish evaluates every position in the repertoire and flags <b>your</b> moves that lose ground compared to its best move
        (inaccuracy ≥ 0.5, mistake ≥ 1, blunder ≥ 3 pawns). Results are cached, so re-checking is quick.
      </p>
      <div className="card-actions">
        <label className="small muted">
          depth{' '}
          <select value={depth} onChange={(e) => setDepth(Number(e.target.value))} disabled={running}>
            {[12, 16, 18, 20, 22, 24].map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </label>
        <button className="primary" disabled={running} onClick={() => start()}>
          Check whole repertoire ({rep.positions} positions)
        </button>
        <button disabled={running || linePath.length < 2} onClick={() => start(linePath)}>
          Check line to current move
        </button>
        {running && job && (
          <button className="ghost" onClick={() => api.cancelCheck(job.id)}>
            Cancel
          </button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      {job && (
        <>
          <div className="progress big" aria-label={`${job.done} of ${job.total} positions`}>
            <div className="progress-seen" style={{ width: `${job.total ? (job.done / job.total) * 100 : 0}%` }} />
          </div>
          <p className="small muted">
            {job.status === 'running' && `Analysing… ${job.done}/${job.total} positions (depth ${job.depth})`}
            {job.status === 'done' && `Checked ${job.total} positions at depth ${job.depth}.`}
            {job.status === 'cancelled' && 'Cancelled.'}
            {job.status === 'error' && <span className="error">Error: {job.error}</span>}
          </p>
        </>
      )}
      {job && job.status !== 'running' && job.results && (
        flagged.length === 0 ? (
          <p className="ok">No problems found in your moves.</p>
        ) : (
          <ul className="flag-list">
            {flagged.map(({ id, r }) => (
              <li key={id}>
                <button className="game-row" onClick={() => onSelect(id)}>
                  <span className={`flag-pill ${r.flag}`}>{r.flag}</span>
                  <span className="players">{describe(id)}</span>
                  <span className="meta muted">
                    eval after {formatScore(r.cp, r.mate)} · best was <b>{r.best_san}</b> · −{((r.loss ?? 0) / 100).toFixed(2)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
      )}
      {job && <p className="small muted">Flagged moves are also marked in the move list above (hover a move to see its eval).</p>}
    </div>
  )
}
