import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, type CheckJob, type CheckResult, type Color, type Repertoire } from '../api'
import { Board, type BoardArrow } from '../components/Board'
import { EnginePanel } from '../components/EnginePanel'
import { ExplorerPanel } from '../components/ExplorerPanel'
import { MoveTree } from '../components/MoveTree'
import { formatLine, formatScore, moveFromUci, NAG, tryMove, type PlayedMove } from '../lib/chess'
import { navigate } from '../lib/router'
import {
  addMoveChecked, deleteAfter, deleteFrom, findPath, isAlive, moveUp, pathOf, promoteToMain, rebase, setComment, toggleNag,
  toPayload,
  type EditTree,
} from '../lib/treeEdit'

type SideTab = 'explorer' | 'engine' | 'check'
type SaveState = 'saved' | 'pending' | 'saving' | 'error'

const MOVE_NAG_BUTTONS = [1, 2, 3, 4, 5, 6]
const POSITION_NAG_BUTTONS = [10, 14, 15, 16, 17, 13]

export function RepertoirePage({ id, initialNode, startEditing }: { id: number; initialNode: number | null; startEditing: boolean }) {
  const [rep, setRep] = useState<Repertoire | null>(null)
  const [tree, setTree] = useState<EditTree | null>(null) // working copy, autosaved
  const [error, setError] = useState<string | null>(null)
  const [current, setCurrent] = useState(initialNode ?? 0)
  const [extra, setExtra] = useState<PlayedMove[]>([]) // moves played beyond the repertoire (view mode)
  const [orientation, setOrientation] = useState<Color>('white')
  const [tab, setTab] = useState<SideTab>('explorer')
  const [engineArrows, setEngineArrows] = useState<BoardArrow[]>([])
  const [checks, setChecks] = useState<Record<string, CheckResult>>({})
  const [checkVersion, setCheckVersion] = useState(0)
  const [editMode, setEditMode] = useState(startEditing)
  const [undo, setUndo] = useState<EditTree[]>([])
  const [dirty, setDirty] = useState(0) // bumps on every edit; triggers the autosave
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null)

  // Refs so the async save can see the latest state.
  const treeRef = useRef<EditTree | null>(null)
  const currentRef = useRef(current)
  const dirtyRef = useRef(0)
  treeRef.current = tree
  currentRef.current = current
  dirtyRef.current = dirty

  const load = useCallback(() => {
    api.getRepertoire(id).then(
      (r) => {
        setRep(r)
        setTree({ nodes: r.tree.nodes, roots: r.tree.roots })
        setOrientation(r.color)
        if (r.lines === 0) setEditMode(true) // nothing to look at yet: start building
      },
      (e: Error) => setError(e.message),
    )
  }, [id])
  useEffect(load, [load])

  // ---- editing --------------------------------------------------------
  const apply = useCallback((op: (t: EditTree) => EditTree, select?: (t: EditTree) => number) => {
    const t = treeRef.current
    if (!t) return
    const next = op(t)
    if (next === t) return
    setUndo((u) => [...u.slice(-99), t])
    setTree(next)
    setExtra([])
    setCurrent(select ? select(next) : isAlive(next, currentRef.current) ? currentRef.current : findPath(next, pathOf(t, currentRef.current)))
    setSaveState('pending')
    setDirty((d) => d + 1)
  }, [])

  const doUndo = useCallback(() => {
    setUndo((u) => {
      if (!u.length) return u
      const prev = u[u.length - 1]
      const t = treeRef.current!
      setTree(prev)
      setCurrent(findPath(prev, pathOf(t, currentRef.current)))
      setSaveState('pending')
      setDirty((d) => d + 1)
      return u.slice(0, -1)
    })
  }, [])

  // Autosave shortly after the last edit.
  useEffect(() => {
    if (!dirty) return
    const timer = setTimeout(() => {
      const version = dirty
      const snapshot = treeRef.current
      if (!snapshot) return
      setSaveState('saving')
      api.saveTree(id, toPayload(snapshot)).then(
        (r) => {
          if (dirtyRef.current !== version) return // newer edits: the next save will catch up
          const fresh = { nodes: r.tree.nodes, roots: r.tree.roots }
          const path = pathOf(treeRef.current!, currentRef.current)
          setRep(r)
          setTree(fresh)
          setCurrent(findPath(fresh, path))
          setSaveState('saved')
          setSaveError(null)
          // Node ids changed: old Stockfish results no longer line up.
          setChecks({})
          localStorage.removeItem(`check-job-${id}`)
          setCheckVersion((v) => v + 1)
        },
        (e: Error) => {
          setSaveState('error')
          setSaveError(e.message)
        },
      )
    }, 500)
    return () => clearTimeout(timer)
  }, [dirty, id])

  useEffect(() => {
    if (saveState === 'saved') return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [saveState])

  // ---- navigation ------------------------------------------------------
  const nodes = tree?.nodes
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
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        doUndo()
        return
      }
      if (e.key === 'ArrowLeft') goBack()
      if (e.key === 'ArrowRight') goForward()
      if (e.key === 'f') setOrientation((o) => (o === 'white' ? 'black' : 'white'))
      if (e.key === 'Escape') setMenu(null)
      if (editMode && e.key === 'Delete' && !extra.length) {
        const from = treeRef.current!
        const id = currentRef.current
        apply((t) => {
          const real = rebase(from, id, t)
          return real < 0 ? t : deleteFrom(t, real)
        })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [goBack, goForward, doUndo, apply, editMode, extra.length])

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [menu])

  // Every edit names its target by a node id of the tree it was rendered from (`tree`).
  // `at` re-finds that position by its move sequence in the tree the edit is applied to,
  // so an autosave that renumbers nodes in between can never redirect an edit.
  const at = (id: number, op: (t: EditTree, id: number) => EditTree) => (t: EditTree) => {
    const real = tree ? rebase(tree, id, t) : -1
    return real < 0 ? t : op(t, real)
  }
  const applyAt = (id: number, op: (t: EditTree, id: number) => EditTree) => apply(at(id, op))

  const play = (mv: PlayedMove): boolean => {
    if (!extra.length && node) {
      const child = node.children.find((c) => nodes![c].uci === mv.uci)
      if (child !== undefined) {
        setCurrent(child)
        return true
      }
      if (editMode && tree) {
        const from = tree
        const parent = current
        const fenBefore = node.fen
        let newId = -1
        apply((t) => {
          const r = addMoveChecked(t, rebase(from, parent, t), mv, fenBefore)
          if (!r) return t // position no longer in the tree: refuse rather than attach elsewhere
          newId = r.id
          return r.tree
        }, () => newId)
        return newId >= 0
      }
    }
    setExtra((e) => [...e, mv])
    return true
  }

  const addExtraToRepertoire = () => {
    if (!tree || !node) return
    const from = tree
    const moves = extra
    const start = current
    let last = -1
    apply((t) => {
      let cur = t
      let parent = rebase(from, start, t)
      let fenBefore = node.fen
      for (const mv of moves) {
        const r = addMoveChecked(cur, parent, mv, fenBefore)
        if (!r) return t
        cur = r.tree
        parent = r.id
        fenBefore = mv.fen
      }
      last = parent
      return cur
    }, () => last)
  }

  const onMove = (from: string, to: string) => {
    if (!fen) return false
    const mv = tryMove(fen, from, to)
    if (!mv) return false
    return play(mv)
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
  if (!rep || !tree || !node || !fen) return <div className="page"><p className="muted">Loading…</p></div>

  const isRoot = node.parent === null
  const isVariationStart = !isRoot && nodes![node.parent!].children[0] !== current
  const emptyTree = tree.roots.every((r) => tree.nodes[r].children.length === 0)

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
          <button onClick={() => select(tree.roots[0])} aria-label="Start">⏮</button>
          <button onClick={goBack} aria-label="Back">◀</button>
          <button onClick={goForward} aria-label="Forward">▶</button>
          <button onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))} title="Flip board (F)">⇅</button>
        </div>
        {extra.length > 0 && (
          <p className="off-book">
            Outside your repertoire: {formatLine(node.fen, extra.map((m) => m.san))}{' '}
            <button className="link-btn" onClick={addExtraToRepertoire}>add to repertoire</button>{' · '}
            <button className="link-btn" onClick={() => setExtra([])}>back</button>
          </p>
        )}
      </div>

      <div className="side-col">
        <div className="panel">
          <div className="rep-head">
            <EditableName
              name={rep.name}
              onSave={async (name) => {
                const r = await api.updateRepertoire(rep.id, { name })
                setRep((cur) => (cur ? { ...cur, name: r.name } : cur))
              }}
            />
            <div className="rep-head-right">
              <SaveIndicator state={saveState} error={saveError} onReload={() => {
                setUndo([])
                setSaveState('saved')
                setSaveError(null)
                setExtra([])
                load()
              }} />
              <div className="segmented small" role="group" aria-label="Side">
                {(['white', 'black'] as Color[]).map((c) => (
                  <button
                    key={c}
                    className={rep.color === c ? 'active' : ''}
                    onClick={async () => {
                      const r = await api.updateRepertoire(rep.id, { color: c })
                      setRep({ ...rep, color: r.color })
                    }}
                  >
                    <span className={`piece-dot ${c}`} /> {c}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="card-actions">
            <button className={editMode ? 'primary' : ''} onClick={() => setEditMode((m) => !m)} aria-pressed={editMode}
              title="In edit mode, moves you play on the board are added to the repertoire">
              ✎ {editMode ? 'Editing' : 'Edit'}
            </button>
            <button onClick={() => navigate(`/train?reps=${rep.id}`)} disabled={rep.lines === 0}>Train all</button>
            <button
              onClick={() => navigate(`/train?reps=${rep.id}&node=${current}`)}
              disabled={isRoot || saveState !== 'saved'}
              title="Only lines that go through the selected move"
            >
              Train this branch
            </button>
            <a className="button ghost" href={`/api/repertoires/${rep.id}/pgn`} download={`${rep.name}.pgn`}>
              Download PGN
            </a>
          </div>

          {editMode && (
            <EditToolbar
              key={JSON.stringify(pathOf(tree, current))}
              tree={tree}
              current={current}
              canUndo={undo.length > 0}
              isRoot={isRoot}
              isVariationStart={isVariationStart}
              edit={(op) => applyAt(current, op)}
              onUndo={doUndo}
            />
          )}

          {emptyTree ? (
            <p className="muted empty-hint">
              No moves yet. {editMode ? 'Play moves on the board to build your repertoire; play a different move at any point to add a variation.' : 'Turn on Edit to add moves.'}
            </p>
          ) : (
            <MoveTree
              nodes={tree.nodes}
              roots={tree.roots}
              current={extra.length ? -1 : current}
              onSelect={select}
              onContextMenu={(mid, x, y) => setMenu({ id: mid, x, y })}
              checks={checks}
              userColor={rep.color}
            />
          )}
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
        {tab === 'engine' && (
          <EnginePanel fen={fen} onArrows={setEngineArrows} onPlayMove={(uci) => {
            const mv = moveFromUci(fen, uci)
            if (mv) play(mv)
          }} />
        )}
        {tab === 'check' && (
          <CheckPanel key={checkVersion} rep={rep} linePath={pathToCurrent} onResults={setChecks} onSelect={select}
            disabled={saveState !== 'saved'} />
        )}
      </div>

      {menu && (
        <div
          className="context-menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 240), top: Math.min(menu.y, window.innerHeight - 320) }} role="menu" onClick={(e) => e.stopPropagation()}>
          {(() => {
            const n = tree.nodes[menu.id]
            const parent = n.parent !== null ? tree.nodes[n.parent] : null
            const inVariation = (() => {
              for (let c = menu.id; tree.nodes[c].parent !== null; c = tree.nodes[c].parent!) {
                if (tree.nodes[tree.nodes[c].parent!].children[0] !== c) return true
              }
              return false
            })()
            const item = (label: string, op: (t: EditTree, id: number) => EditTree, enabled = true) => (
              <button role="menuitem" disabled={!enabled} onClick={() => { applyAt(menu.id, op); setMenu(null) }}>
                {label}
              </button>
            )
            return (
              <>
                <div className="menu-title">{n.san}</div>
                {item('Promote to main line', promoteToMain, inVariation)}
                {item('Move variation up', moveUp, !!parent && parent.children.indexOf(menu.id) > 0)}
                {item('Delete from here', deleteFrom)}
                {item('Delete moves after this', deleteAfter, n.children.length > 0)}
                <hr />
                <div className="menu-nags">
                  {MOVE_NAG_BUTTONS.map((g) => (
                    <button key={g} className={n.nags.includes(g) ? 'active' : ''} onClick={() => { applyAt(menu.id, (t, i) => toggleNag(t, i, g)); setMenu(null) }}>
                      {NAG[g]}
                    </button>
                  ))}
                </div>
                <button role="menuitem" onClick={() => { setEditMode(true); setMenu(null) }}>Edit comment…</button>
              </>
            )
          })()}
        </div>
      )}
    </div>
  )
}

function SaveIndicator({ state, error, onReload }: { state: SaveState; error: string | null; onReload: () => void }) {
  if (state === 'saved') return <span className="save-state muted small">Saved</span>
  if (state === 'error')
    return (
      <span className="save-state error small" title={error ?? ''}>
        Not saved: {error}{' '}
        <button className="link-btn" onClick={onReload}>reload saved version</button>
      </span>
    )
  return <span className="save-state muted small">Saving…</span>
}

function EditToolbar({
  tree, current, canUndo, isRoot, isVariationStart, edit, onUndo,
}: {
  tree: EditTree
  current: number
  canUndo: boolean
  isRoot: boolean
  isVariationStart: boolean
  /** Apply an edit to the selected move (receives that move's id in the tree being edited). */
  edit: (op: (t: EditTree, id: number) => EditTree) => void
  onUndo: () => void
}) {
  const node = tree.nodes[current]
  const [comment, setCommentText] = useState(node.comments.join(' '))
  const commit = () => {
    if (comment.trim() !== node.comments.join(' ').trim()) edit((t, i) => setComment(t, i, comment))
  }
  const label = isRoot ? 'Start position' : `${node.ply % 2 === 1 ? `${Math.ceil(node.ply / 2)}.` : `${node.ply / 2}…`} ${node.san}`
  return (
    <div className="edit-toolbar">
      <p className="small muted">
        Play moves on the board to add them after the selected move. Right-click a move for more options.
        Changes are saved automatically.
      </p>
      <div className="edit-row">
        <b className="edit-current">{label}</b>
        {!isRoot && (
          <>
            <button onClick={() => edit(deleteFrom)} title="Delete this move and everything after it (Del)">
              Delete from here
            </button>
            <button onClick={() => edit(deleteAfter)} disabled={!node.children.length}>
              Delete after
            </button>
            <button onClick={() => edit(promoteToMain)} title="Make this variation the main line">
              Promote
            </button>
            <button onClick={() => edit(moveUp)} disabled={!isVariationStart}>
              Move up
            </button>
          </>
        )}
        <button onClick={onUndo} disabled={!canUndo} title="Undo (Ctrl+Z)">↶ Undo</button>
      </div>
      {!isRoot && (
        <div className="edit-row nag-row" role="group" aria-label="Annotations">
          {MOVE_NAG_BUTTONS.map((g) => (
            <button key={g} className={node.nags.includes(g) ? 'nag active' : 'nag'} onClick={() => edit((t, i) => toggleNag(t, i, g))}>
              {NAG[g]}
            </button>
          ))}
          <span className="nag-sep" />
          {POSITION_NAG_BUTTONS.map((g) => (
            <button key={g} className={node.nags.includes(g) ? 'nag active' : 'nag'} onClick={() => edit((t, i) => toggleNag(t, i, g))}>
              {NAG[g]}
            </button>
          ))}
        </div>
      )}
      <textarea
        className="comment-input"
        placeholder={isRoot ? 'Comment on the whole repertoire…' : 'Comment on this move…'}
        value={comment}
        rows={2}
        onChange={(e) => setCommentText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            commit()
            ;(e.target as HTMLTextAreaElement).blur()
          }
        }}
      />
    </div>
  )
}

function CheckPanel({
  rep,
  linePath,
  onResults,
  onSelect,
  disabled,
}: {
  rep: Repertoire
  linePath: number[]
  onResults: (r: Record<string, CheckResult>) => void
  onSelect: (id: number) => void
  /** Unsaved edits: node ids are about to change, so don't start a check yet. */
  disabled: boolean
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
        <button className="primary" disabled={running || disabled} onClick={() => start()}>
          Check whole repertoire ({rep.positions} positions)
        </button>
        <button disabled={running || disabled || linePath.length < 2} onClick={() => start(linePath)}>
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

function EditableName({ name, onSave }: { name: string; onSave: (name: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const start = () => {
    setDraft(name)
    setError(null)
    setEditing(true)
  }

  const commit = async () => {
    const value = draft.trim()
    if (!value) {
      setError('Name cannot be empty')
      return
    }
    if (value === name) {
      setEditing(false)
      return
    }
    setBusy(true)
    try {
      await onSave(value)
      setEditing(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  if (!editing) {
    return (
      <h2 className="rep-name">
        <span onDoubleClick={start}>{name}</span>
        <button className="icon-btn" title="Rename" aria-label="Rename repertoire" onClick={start}>✎</button>
      </h2>
    )
  }
  return (
    <form
      className="rep-name-form"
      onSubmit={(e) => {
        e.preventDefault()
        void commit()
      }}
    >
      <input
        autoFocus
        value={draft}
        maxLength={200}
        disabled={busy}
        aria-label="Repertoire name"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setEditing(false)
        }}
      />
      <button type="submit" disabled={busy}>Save</button>
      <button type="button" className="ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
      {error && <span className="error">{error}</span>}
    </form>
  )
}
