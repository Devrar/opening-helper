// Typed client for the FastAPI backend.

export type Color = 'white' | 'black'

export interface RepertoireSummary {
  id: number
  name: string
  filename: string | null
  color: Color
  created_at: number
  lines: number
  positions: number
  lines_seen: number
  lines_mastered: number
  attempts: number
}

export interface TreeNode {
  id: number
  parent: number | null
  san: string | null
  uci: string | null
  fen: string
  ply: number
  comments: string[]
  nags: number[]
  children: number[]
}

export interface TreeLine {
  key: string
  nodes: number[]
}

export interface LineStats {
  attempts: number
  perfect: number
  mistakes: number
  streak: number
  last_seen: number | null
}

export interface Repertoire extends RepertoireSummary {
  tree: { roots: number[]; nodes: TreeNode[]; lines: TreeLine[] }
  line_stats: Record<string, LineStats>
}

export interface NextLine {
  repertoire_id: number
  color: Color
  line_key: string
  nodes: number[]
  pool_size: number
  round_complete: boolean
  remaining: number
}

export interface ExplorerMove {
  uci: string
  san: string
  games: number
  white: number
  draws: number
  black: number
  avg_elo: number | null
  first_year: number | null
  last_year: number | null
}

export interface ExplorerMoves {
  fen: string
  total: number
  white: number
  draws: number
  black: number
  moves: ExplorerMove[]
}

export interface ExplorerHistory {
  fen: string
  moves: string[]
  decades: { decade: number; total: number; moves: Record<string, number> }[]
}

export interface GameHeader {
  id: number
  white: string
  black: string
  white_elo: number | null
  black_elo: number | null
  date: string
  year: number | null
  event: string
  site: string
  round: string
  result: string
  eco: string
  move: string
}

export interface ExplorerGames {
  fen: string
  top: GameHeader[]
  early: GameHeader[]
}

export interface FullGame {
  id: number
  pgn: string
  headers: Record<string, string>
  start_fen: string
  moves: { san: string; uci: string; fen: string; comment: string | null }[]
}

export interface ExplorerStatus {
  available: boolean
  reason: string | null
  scid_db: string
  games_indexed?: number
  max_ply?: number
  built_at?: number
  stale?: boolean
}

export interface EngineLine {
  cp: number | null
  mate: number | null
  depth: number | null
  pv_uci: string[]
  pv_san: string[]
}

export interface CheckResult {
  cp: number | null
  mate: number | null
  best_uci: string | null
  loss?: number
  flag?: 'inaccuracy' | 'mistake' | 'blunder' | null
  best_san?: string | null
  mover?: Color
}

export interface CheckJob {
  id: string
  repertoire_id: number
  depth: number
  total: number
  done: number
  status: 'running' | 'done' | 'cancelled' | 'error'
  error: string | null
  results?: Record<string, CheckResult>
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init)
  if (!res.ok) {
    let msg = res.statusText
    try {
      const body = await res.json()
      msg = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail)
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, msg)
  }
  return res.json() as Promise<T>
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

const q = (fen: string) => `fen=${encodeURIComponent(fen)}`

export const api = {
  listRepertoires: () => request<RepertoireSummary[]>('/api/repertoires'),
  getRepertoire: (id: number) => request<Repertoire>(`/api/repertoires/${id}`),
  uploadRepertoires: (files: File[], color?: Color) => {
    const form = new FormData()
    files.forEach((f) => form.append('files', f))
    if (color) form.append('color', color)
    return request<{ created: (RepertoireSummary & { warnings: string[] })[]; errors: { filename: string; error: string }[] }>(
      '/api/repertoires',
      { method: 'POST', body: form },
    )
  },
  updateRepertoire: (id: number, patch: { name?: string; color?: Color }) =>
    request<RepertoireSummary>(`/api/repertoires/${id}`, json('PATCH', patch)),
  createRepertoire: (name: string, color: Color) =>
    request<RepertoireSummary>('/api/repertoires/new', json('POST', { name, color })),
  saveTree: (id: number, tree: { roots: unknown[] }) => request<Repertoire>(`/api/repertoires/${id}/tree`, json('PUT', tree)),
  deleteRepertoire: (id: number) => request<{ ok: boolean }>(`/api/repertoires/${id}`, { method: 'DELETE' }),
  resetStats: (id: number) => request<{ ok: boolean }>(`/api/repertoires/${id}/reset-stats`, { method: 'POST' }),

  nextLine: (repertoire_ids: number[], exclude: string[], done: string[], through_node?: number) =>
    request<NextLine>('/api/training/next', json('POST', { repertoire_ids, exclude, done, through_node })),
  recordResult: (repertoire_id: number, line_key: string, mistakes: number) =>
    request<{ ok: boolean }>('/api/training/result', json('POST', { repertoire_id, line_key, mistakes })),

  explorerStatus: () => request<ExplorerStatus>('/api/explorer/status'),
  explorerMoves: (fen: string) => request<ExplorerMoves>(`/api/explorer/moves?${q(fen)}`),
  explorerHistory: (fen: string) => request<ExplorerHistory>(`/api/explorer/history?${q(fen)}`),
  explorerGames: (fen: string) => request<ExplorerGames>(`/api/explorer/games?${q(fen)}`),
  explorerGame: (id: number) => request<FullGame>(`/api/explorer/game/${id}`),

  analyse: (fen: string, depth = 18, multipv = 3) =>
    request<{ fen: string; lines: EngineLine[]; game_over: boolean }>(
      '/api/engine/analyse',
      json('POST', { fen, depth, multipv }),
    ),
  startCheck: (id: number, depth: number, nodes?: number[]) =>
    request<CheckJob>(`/api/repertoires/${id}/check`, json('POST', { depth, nodes })),
  getCheck: (jobId: string) => request<CheckJob>(`/api/check-jobs/${jobId}`),
  cancelCheck: (jobId: string) => request<{ ok: boolean }>(`/api/check-jobs/${jobId}`, { method: 'DELETE' }),
}
