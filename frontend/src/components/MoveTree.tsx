import { Fragment, type ReactNode } from 'react'
import type { CheckResult, TreeNode } from '../api'
import { formatScore, NAG } from '../lib/chess'

interface Props {
  nodes: TreeNode[]
  roots: number[]
  current: number
  onSelect: (id: number) => void
  /** Right-click on a move (e.g. to open an edit menu). */
  onContextMenu?: (id: number, x: number, y: number) => void
  checks?: Record<string, CheckResult>
  /** Only flag moves made by this side (your moves). */
  userColor: 'white' | 'black'
}

const FLAG_MARK: Record<string, string> = { inaccuracy: '?!', mistake: '?', blunder: '??' }

/** PGN-style rendering of the repertoire tree: main line inline, variations in parentheses. */
export function MoveTree({ nodes, roots, current, onSelect, onContextMenu, checks, userColor }: Props) {
  const moverOf = (n: TreeNode) => (nodes[n.parent!].fen.split(' ')[1] === 'w' ? 'white' : 'black')

  const renderMove = (id: number, forceNumber: boolean): ReactNode => {
    const n = nodes[id]
    const parentFen = nodes[n.parent!].fen
    const [, turn, , , , full] = parentFen.split(' ')
    const label = turn === 'w' ? `${full}.` : forceNumber ? `${full}…` : null
    const check = checks?.[String(id)]
    const flag = check?.flag && moverOf(n) === userColor ? check.flag : null
    const title = check
      ? `Eval ${formatScore(check.cp, check.mate)}${check.flag ? ` · ${check.flag}, best was ${check.best_san} (−${((check.loss ?? 0) / 100).toFixed(2)})` : ''}`
      : undefined
    return (
      <Fragment key={id}>
        {label && <span className="mnum">{label}</span>}
        <button
          className={`mv${id === current ? ' current' : ''}${flag ? ` flag-${flag}` : ''}`}
          onClick={() => onSelect(id)}
          onContextMenu={
            onContextMenu
              ? (e) => {
                  e.preventDefault()
                  onSelect(id)
                  onContextMenu(id, e.clientX, e.clientY)
                }
              : undefined
          }
          title={title}
        >
          {n.san}
          {n.nags.map((g) => NAG[g] ?? '').join('')}
          {flag && <span className="flag-mark">{FLAG_MARK[flag]}</span>}
        </button>
        {n.comments.length > 0 && <span className="comment">{n.comments.join(' ')}</span>}
      </Fragment>
    )
  }

  // Render the continuation after `parentId`: main move, its alternatives, then onwards.
  const renderFrom = (parentId: number, depth: number, forceNumber: boolean): ReactNode[] => {
    const out: ReactNode[] = []
    let pid = parentId
    let force = forceNumber
    for (;;) {
      const children = nodes[pid].children
      if (!children.length) break
      const [main, ...alts] = children
      out.push(renderMove(main, force))
      for (const alt of alts) {
        out.push(
          <span key={`v${alt}`} className={depth === 0 ? 'variation block' : 'variation'}>
            {depth > 0 && '('}
            {renderMove(alt, true)}
            {renderFrom(alt, depth + 1, false)}
            {depth > 0 && ')'}
          </span>,
        )
      }
      force = alts.length > 0
      pid = main
    }
    return out
  }

  return (
    <div className="move-tree">
      {roots.map((r) => (
        <div key={r}>
          <button className={`mv root${r === current ? ' current' : ''}`} onClick={() => onSelect(r)}>
            Start
          </button>
          {nodes[r].comments.length > 0 && <span className="comment">{nodes[r].comments.join(' ')}</span>}
          {renderFrom(r, 0, true)}
        </div>
      ))}
    </div>
  )
}
