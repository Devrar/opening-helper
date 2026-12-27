import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { api, type NextLine, type Repertoire, type RepertoireSummary } from '../api'
import { Board, type BoardArrow } from '../components/Board'
import { ExplorerPanel } from '../components/ExplorerPanel'
import { tryMove, turnOf } from '../lib/chess'
import { navigate } from '../lib/router'

const OPPONENT_DELAY_MS = 450
const WRONG_STYLE: CSSProperties = { background: 'rgba(230, 103, 103, 0.65)' }
const HINT_STYLE: CSSProperties = { boxShadow: 'inset 0 0 0 4px rgba(57, 135, 229, 0.9)' }

type Phase = 'loading' | 'opponent' | 'user' | 'done'

interface Feedback {
  kind: 'ok' | 'wrong' | 'info'
  text: string
}

export function TrainPage({ repIds, throughNode }: { repIds: number[]; throughNode: number | null }) {
  if (!repIds.length) return <PickRepertoires />
  return <Trainer key={repIds.join(',') + ':' + throughNode} repIds={repIds} throughNode={throughNode} />
}

function PickRepertoires() {
  const [reps, setReps] = useState<RepertoireSummary[] | null>(null)
  const [sel, setSel] = useState<Set<number>>(new Set())
  useEffect(() => {
    api.listRepertoires().then(setReps)
  }, [])
  return (
    <div className="page narrow">
      <h1>Train</h1>
      <p className="muted">Choose one or more repertoires. Lines are picked at random, favouring the ones you get wrong.</p>
      {reps && reps.length === 0 && (
        <p>
          No repertoires yet — <a href="#/">upload one first</a>.
        </p>
      )}
      <ul className="pick-list">
        {reps?.map((r) => (
          <li key={r.id}>
            <label>
              <input
                type="checkbox"
                checked={sel.has(r.id)}
                onChange={() =>
                  setSel((s) => {
                    const n = new Set(s)
                    if (n.has(r.id)) n.delete(r.id)
                    else n.add(r.id)
                    return n
                  })
                }
              />
              <span className={`piece-dot ${r.color}`} /> {r.name} <span className="muted small">({r.lines} lines)</span>
            </label>
          </li>
        ))}
      </ul>
      <button className="primary" disabled={!sel.size} onClick={() => navigate(`/train?reps=${[...sel].join(',')}`)}>
        Start training
      </button>
    </div>
  )
}

function Trainer({ repIds, throughNode }: { repIds: number[]; throughNode: number | null }) {
  const [reps, setReps] = useState<Record<number, Repertoire>>({})
  const [line, setLine] = useState<NextLine | null>(null)
  const [nodes, setNodes] = useState<number[]>([]) // current line (may switch on an alternative repertoire move)
  const [lineKey, setLineKey] = useState('')
  const [idx, setIdx] = useState(0)
  const [phase, setPhase] = useState<Phase>('loading')
  const [mistakes, setMistakes] = useState(0)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [flash, setFlash] = useState<Record<string, CSSProperties>>({})
  const [hint, setHint] = useState(0) // 0 none, 1 piece, 2 arrow
  const [error, setError] = useState<string | null>(null)
  const [session, setSession] = useState({ lines: 0, perfect: 0, mistakes: 0 })
  const [showExplorer, setShowExplorer] = useState(false)
  const recent = useRef<string[]>([])
  // Lines played perfectly this round: they wait until every other line has been played.
  const roundDone = useRef<Set<string>>(new Set())
  const [round, setRound] = useState({ number: 1, remaining: 0, total: 0 })
  const recorded = useRef(false)

  // Load all repertoires of the session once.
  useEffect(() => {
    Promise.all(repIds.map((id) => api.getRepertoire(id))).then(
      (list) => setReps(Object.fromEntries(list.map((r) => [r.id, r]))),
      (e: Error) => setError(e.message),
    )
  }, [repIds])

  const rep = line ? reps[line.repertoire_id] : null
  const tree = rep?.tree
  const color = line?.color ?? 'white'
  const node = tree && nodes.length ? tree.nodes[nodes[idx]] : null
  const fen = node?.fen ?? '8/8/8/8/8/8/8/8 w - - 0 1'
  const nextNode = tree && idx + 1 < nodes.length ? tree.nodes[nodes[idx + 1]] : null

  const nextLine = useCallback(async () => {
    setPhase('loading')
    setFeedback(null)
    setShowExplorer(false)
    try {
      const l = await api.nextLine(repIds, recent.current, [...roundDone.current], throughNode ?? undefined)
      const tag = `${l.repertoire_id}|${l.line_key}`
      if (l.round_complete) roundDone.current = new Set()
      setRound((r) => ({
        number: l.round_complete ? r.number + 1 : r.number,
        remaining: l.remaining,
        total: l.pool_size,
      }))
      recent.current = [tag, ...recent.current.filter((t) => t !== tag)].slice(0, Math.min(2, Math.floor(l.pool_size / 2)))
      recorded.current = false
      setLine(l)
      setNodes(l.nodes)
      setLineKey(l.line_key)
      setIdx(0)
      setMistakes(0)
      setHint(0)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [repIds, throughNode])

  const restartLine = () => {
    if (!line) return
    recorded.current = false
    setFeedback(null)
    setShowExplorer(false)
    setIdx(0)
    setMistakes(0)
    setHint(0)
    setPhase('loading')
  }

  useEffect(() => {
    if (Object.keys(reps).length === repIds.length && !line) nextLine()
  }, [reps, repIds.length, line, nextLine])

  // Drive the line: opponent moves automatically, then wait for the user.
  useEffect(() => {
    if (!tree || !nodes.length) return
    if (idx >= nodes.length - 1) {
      setPhase('done')
      return
    }
    const toMove = turnOf(tree.nodes[nodes[idx]].fen)
    if (toMove !== color) {
      setPhase('opponent')
      const t = setTimeout(() => setIdx((i) => i + 1), idx === 0 ? 650 : OPPONENT_DELAY_MS)
      return () => clearTimeout(t)
    }
    setPhase('user')
  }, [idx, nodes, tree, color])

  // Record the attempt once the line is complete.
  useEffect(() => {
    if (phase !== 'done' || !line || recorded.current) return
    recorded.current = true
    api.recordResult(line.repertoire_id, lineKey, mistakes).catch(() => {})
    const tag = `${line.repertoire_id}|${lineKey}`
    if (mistakes === 0 && !roundDone.current.has(tag)) {
      roundDone.current.add(tag)
      setRound((r) => ({ ...r, remaining: Math.max(0, r.remaining - 1) }))
    }
    setSession((s) => ({ lines: s.lines + 1, perfect: s.perfect + (mistakes === 0 ? 1 : 0), mistakes: s.mistakes + mistakes }))
    setFeedback(
      mistakes === 0
        ? { kind: 'ok', text: 'Line complete — perfect!' }
        : { kind: 'info', text: `Line complete with ${mistakes} mistake${mistakes === 1 ? '' : 's'}. It will come back later in this round.` },
    )
  }, [phase, line, lineKey, mistakes])

  // Keyboard: Enter/Space for next line, H for hint.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return
      if (phase === 'done' && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault()
        nextLine()
      }
      if (phase === 'user' && e.key.toLowerCase() === 'h') setHint((h) => Math.min(2, h + 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, nextLine])

  const onMove = (from: string, to: string): boolean => {
    if (phase !== 'user' || !tree || !node || !nextNode) return false
    const promo = nextNode.uci && nextNode.uci.slice(0, 4) === from + to ? nextNode.uci[4] ?? 'q' : 'q'
    const mv = tryMove(fen, from, to, promo)
    if (!mv) return false
    if (mv.uci === nextNode.uci) {
      setFeedback({ kind: 'ok', text: `${mv.san} ✓` })
      setHint(0)
      setIdx((i) => i + 1)
      return true
    }
    // Another move that is also in the repertoire here: accept and follow that branch.
    const altChild = node.children.map((c) => tree.nodes[c]).find((c) => c.uci === mv.uci)
    if (altChild) {
      const prefix = nodes.slice(0, idx + 1)
      const options = tree.lines.filter((l) => l.nodes[idx + 1] === altChild.id && prefix.every((n, i) => l.nodes[i] === n))
      const pickLine = options[Math.floor(Math.random() * options.length)]
      if (pickLine) {
        setNodes(pickLine.nodes)
        setLineKey(pickLine.key)
        setFeedback({ kind: 'info', text: `${mv.san} is also in your repertoire — continuing with that line.` })
        setHint(0)
        setIdx((i) => i + 1)
        return true
      }
    }
    setMistakes((m) => m + 1)
    setFeedback({ kind: 'wrong', text: `${mv.san} isn't your move here. Try again.` })
    setFlash({ [from]: WRONG_STYLE, [to]: WRONG_STYLE })
    setTimeout(() => setFlash({}), 700)
    return false
  }

  const showAnswer = () => {
    if (phase !== 'user' || !nextNode) return
    setMistakes((m) => m + 1)
    setFeedback({ kind: 'info', text: `The move was ${nextNode.san}.` })
    setHint(0)
    setIdx((i) => i + 1)
  }

  const squareStyles = useMemo(() => {
    const s: Record<string, CSSProperties> = { ...flash }
    if (phase === 'user' && hint >= 1 && nextNode?.uci) s[nextNode.uci.slice(0, 2)] = { ...s[nextNode.uci.slice(0, 2)], ...HINT_STYLE }
    return s
  }, [flash, hint, phase, nextNode])

  const arrows: BoardArrow[] =
    phase === 'user' && hint >= 2 && nextNode?.uci ? [{ from: nextNode.uci.slice(0, 2), to: nextNode.uci.slice(2, 4) }] : []

  const lastUci = node?.uci
  const played = tree ? nodes.slice(1, idx + 1).map((id) => tree.nodes[id]) : []
  const userMovesTotal = tree
    ? nodes.slice(0, -1).filter((id) => turnOf(tree.nodes[id].fen) === color).length
    : 0
  const userMovesDone = tree ? nodes.slice(0, idx).filter((id) => turnOf(tree.nodes[id].fen) === color).length : 0
  const comments = node?.comments ?? []

  if (error) return <div className="page"><p className="error">{error}</p></div>

  return (
    <div className="page train">
      <div className="board-col">
        <Board
          id="train"
          fen={fen}
          orientation={color}
          onMove={phase === 'user' ? onMove : undefined}
          lastMove={lastUci ? [lastUci.slice(0, 2), lastUci.slice(2, 4)] : null}
          squareStyles={squareStyles}
          arrows={arrows}
        />
      </div>
      <div className="side-col">
        <div className="panel">
          <div className="train-head">
            <h2>{rep?.name ?? 'Loading…'}</h2>
            <span className="muted small">
              playing <span className={`piece-dot ${color}`} /> {color}
              {repIds.length > 1 && ` · ${repIds.length} repertoires`}
              {throughNode !== null && ' · selected branch only'}
            </span>
          </div>
          <div className="status-line" aria-live="polite">
            {phase === 'opponent' && <span className="muted">Opponent is moving…</span>}
            {phase === 'user' && (
              <span>
                <b>Your move.</b> <span className="muted">Move {userMovesDone + 1} of {userMovesTotal}</span>
              </span>
            )}
            {phase === 'done' && <b>Done.</b>}
          </div>
          {feedback && <p className={`feedback ${feedback.kind}`}>{feedback.text}</p>}
          <div className="moves-played">
            {played.map((n) => {
              const parentFen = tree!.nodes[n.parent!].fen
              const [, turn, , , , full] = parentFen.split(' ')
              return (
                <span key={n.id}>
                  {turn === 'w' && <span className="mnum">{full}.</span>}
                  <span className={turnOf(parentFen) === color ? 'mv mine' : 'mv'}>{n.san}</span>
                </span>
              )
            })}
          </div>
          {comments.length > 0 && <p className="comment-box">{comments.join(' ')}</p>}
          <div className="card-actions">
            {phase === 'user' && (
              <>
                <button onClick={() => setHint((h) => Math.min(2, h + 1))} title="Shortcut: H">
                  {hint === 0 ? 'Hint' : hint === 1 ? 'More hint' : 'Hint shown'}
                </button>
                <button onClick={showAnswer}>Show move</button>
              </>
            )}
            {phase === 'done' && (
              <>
                <button className="primary" onClick={nextLine} title="Shortcut: Enter">
                  Next line
                </button>
                <button onClick={restartLine}>Retry line</button>
                <button onClick={() => setShowExplorer((s) => !s)}>{showExplorer ? 'Hide' : 'Explore'} final position</button>
                {line && (
                  <button className="ghost" onClick={() => navigate(`/rep/${line.repertoire_id}?node=${nodes[nodes.length - 1]}`)}>
                    Open in repertoire
                  </button>
                )}
              </>
            )}
            {phase !== 'done' && phase !== 'loading' && (
              <button className="ghost" onClick={nextLine}>
                Skip
              </button>
            )}
          </div>
        </div>
        <div className="panel session-stats">
          {round.total > 0 && (
            <span title="Lines played perfectly are set aside until every line of the round has been played">
              Round <b>{round.number}</b>: <b>{round.remaining}</b> of {round.total} lines left
            </span>
          )}
          <span>
            <b>{session.lines}</b> lines
          </span>
          <span>
            <b>{session.perfect}</b> perfect
          </span>
          <span>
            <b>{session.mistakes}</b> mistakes
          </span>
        </div>
        {phase === 'done' && showExplorer && <ExplorerPanel fen={fen} />}
      </div>
    </div>
  )
}
