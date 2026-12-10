// Pure editing operations on a repertoire tree (flat node array, ids = indices).
// Deleted nodes simply become unreachable from the roots; ids of the rest never change
// until the tree is saved and re-read from the server.

import type { TreeNode } from '../api'
import type { PlayedMove } from './chess'

export interface EditTree {
  nodes: TreeNode[]
  roots: number[]
}

const MOVE_NAGS = [1, 2, 3, 4, 5, 6] // ! ? !! ?? !? ?!
const POSITION_NAGS = [10, 13, 14, 15, 16, 17, 18, 19] // = ∞ ⩲ ⩱ ± ∓ +− −+

function replace(t: EditTree, id: number, patch: Partial<TreeNode>): EditTree {
  const nodes = t.nodes.slice()
  nodes[id] = { ...nodes[id], ...patch }
  return { ...t, nodes }
}

/** Add `mv` after `parentId` (or reuse the existing child with that move). */
export function addMove(t: EditTree, parentId: number, mv: PlayedMove): { tree: EditTree; id: number } {
  const parent = t.nodes[parentId]
  const existing = parent.children.find((c) => t.nodes[c].uci === mv.uci)
  if (existing !== undefined) return { tree: t, id: existing }
  const id = t.nodes.length
  const node: TreeNode = {
    id, parent: parentId, san: mv.san, uci: mv.uci, fen: mv.fen, ply: parent.ply + 1,
    comments: [], nags: [], children: [],
  }
  const nodes = [...t.nodes, node]
  nodes[parentId] = { ...parent, children: [...parent.children, id] }
  return { tree: { ...t, nodes }, id }
}

/** Remove the move `id` and everything after it. */
export function deleteFrom(t: EditTree, id: number): EditTree {
  const node = t.nodes[id]
  if (node.parent === null) return t
  const parent = t.nodes[node.parent]
  return replace(t, parent.id, { children: parent.children.filter((c) => c !== id) })
}

/** Remove every move after `id` (keep the move itself). */
export function deleteAfter(t: EditTree, id: number): EditTree {
  return replace(t, id, { children: [] })
}

/** Make the variation containing `id` the main line at its branch point. */
export function promoteToMain(t: EditTree, id: number): EditTree {
  // Walk up to the first ancestor that is not already the main continuation.
  let cur = id
  while (t.nodes[cur].parent !== null) {
    const parent = t.nodes[t.nodes[cur].parent!]
    if (parent.children[0] !== cur) {
      return replace(t, parent.id, { children: [cur, ...parent.children.filter((c) => c !== cur)] })
    }
    cur = parent.id
  }
  return t
}

/** Move the variation one place up among its siblings. */
export function moveUp(t: EditTree, id: number): EditTree {
  const node = t.nodes[id]
  if (node.parent === null) return t
  const parent = t.nodes[node.parent]
  const i = parent.children.indexOf(id)
  if (i <= 0) return t
  const children = parent.children.slice()
  ;[children[i - 1], children[i]] = [children[i], children[i - 1]]
  return replace(t, parent.id, { children })
}

export function setComment(t: EditTree, id: number, text: string): EditTree {
  const trimmed = text.trim()
  return replace(t, id, { comments: trimmed ? [trimmed] : [] })
}

/** Toggle a NAG; move and position annotations are each exclusive within their group. */
export function toggleNag(t: EditTree, id: number, nag: number): EditTree {
  const node = t.nodes[id]
  if (node.nags.includes(nag)) return replace(t, id, { nags: node.nags.filter((n) => n !== nag) })
  const group = MOVE_NAGS.includes(nag) ? MOVE_NAGS : POSITION_NAGS.includes(nag) ? POSITION_NAGS : [nag]
  return replace(t, id, { nags: [...node.nags.filter((n) => !group.includes(n)), nag].sort((a, b) => a - b) })
}

/** Is `id` still reachable from a root? */
export function isAlive(t: EditTree, id: number): boolean {
  let cur: number | null = id
  while (cur !== null) {
    const node: TreeNode = t.nodes[cur]
    if (node.parent === null) return t.roots.includes(cur)
    if (!t.nodes[node.parent].children.includes(cur)) return false
    cur = node.parent
  }
  return false
}

/** Root index + move sequence: identifies a position across saves (ids change). */
export function pathOf(t: EditTree, id: number): { root: number; ucis: string[] } {
  const ucis: string[] = []
  let cur = id
  while (t.nodes[cur].parent !== null) {
    ucis.unshift(t.nodes[cur].uci!)
    cur = t.nodes[cur].parent!
  }
  return { root: Math.max(0, t.roots.indexOf(cur)), ucis }
}

/** Deepest node of `t` along `path` (falls back to the last existing ancestor). */
export function findPath(t: EditTree, path: { root: number; ucis: string[] }): number {
  let cur = t.roots[Math.min(path.root, t.roots.length - 1)] ?? 0
  for (const uci of path.ucis) {
    const next = t.nodes[cur].children.find((c) => t.nodes[c].uci === uci)
    if (next === undefined) break
    cur = next
  }
  return cur
}

/** Node of `t` at exactly `path`, or -1 if that position is not in the tree. */
export function findExact(t: EditTree, path: { root: number; ucis: string[] }): number {
  let cur = t.roots[path.root]
  if (cur === undefined) return -1
  for (const uci of path.ucis) {
    const next = t.nodes[cur].children.find((c) => t.nodes[c].uci === uci)
    if (next === undefined) return -1
    cur = next
  }
  return cur
}

/** Translate node `id` of tree `from` into the matching node of tree `to` (-1 if gone). */
export function rebase(from: EditTree, id: number, to: EditTree): number {
  if (from === to) return id
  if (!from.nodes[id]) return -1
  return findExact(to, pathOf(from, id))
}

const positionPart = (fen: string) => fen.split(' ').slice(0, 4).join(' ')

/** Like addMove, but refuses if `parentId` isn't the position the move was played in. */
export function addMoveChecked(t: EditTree, parentId: number, mv: PlayedMove, fenBefore: string) {
  if (parentId < 0 || positionPart(t.nodes[parentId].fen) !== positionPart(fenBefore)) return null
  return addMove(t, parentId, mv)
}

interface PayloadNode {
  uci: string
  comments: string[]
  nags: number[]
  children: PayloadNode[]
}

/** Nested form the backend turns into PGN. */
export function toPayload(t: EditTree) {
  const build = (id: number): PayloadNode => {
    const n = t.nodes[id]
    return { uci: n.uci!, comments: n.comments, nags: n.nags, children: n.children.map(build) }
  }
  return {
    roots: t.roots.map((r) => ({
      fen: t.nodes[r].fen,
      comments: t.nodes[r].comments,
      children: t.nodes[r].children.map(build),
    })),
  }
}
