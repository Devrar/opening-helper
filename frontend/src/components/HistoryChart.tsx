import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { ExplorerHistory } from '../api'

// Categorical slots (dark mode), validated as a set for adjacent stacking;
// "other" is a neutral gray so it never reads as a seventh series.
const SERIES = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c']
const OTHER = '#6f6e69'
const SURFACE = '#1a1a19'
const AXIS = '#8d8c85'
const GRID = '#2e2e2b'
const MIN_SHARE_GAMES = 10

interface Row {
  decade: string
  total: number
  [move: string]: number | string
}

function colorFor(move: string, i: number) {
  return move === 'other' ? OTHER : SERIES[i % SERIES.length]
}

interface TooltipPayload {
  dataKey: string
  value: number
  color: string
  payload: Row
}

function ShareTooltip({ active, payload, label }: { active?: boolean; payload?: TooltipPayload[]; label?: string }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  return (
    <div className="chart-tooltip">
      <div className="tt-title">
        {label} · {row.total.toLocaleString()} games
      </div>
      {[...payload].reverse().map((p) => (
        <div key={p.dataKey} className="tt-row">
          <span className="tt-swatch" style={{ background: p.color }} />
          <span className="tt-label">{p.dataKey}</span>
          <span className="tt-value">
            {Math.round((p.value / row.total) * 100)}% <span className="muted">({p.value.toLocaleString()})</span>
          </span>
        </div>
      ))}
    </div>
  )
}

function TotalTooltip({ active, payload, label }: { active?: boolean; payload?: TooltipPayload[]; label?: string }) {
  if (!active || !payload?.length) return null
  return (
    <div className="chart-tooltip">
      <div className="tt-title">{label}</div>
      <div className="tt-row">
        <span className="tt-label">Games</span>
        <span className="tt-value">{payload[0].value.toLocaleString()}</span>
      </div>
    </div>
  )
}

export function HistoryChart({ history }: { history: ExplorerHistory }) {
  const [showTable, setShowTable] = useState(false)
  const rows: Row[] = history.decades.map((d) => {
    const row: Row = { decade: `${d.decade}s`, total: d.total }
    for (const m of history.moves) row[m] = d.moves[m] ?? 0
    return row
  })
  // Shares from a handful of games are noise: only decades with enough games get a share bar.
  const shareRows = rows.filter((r) => r.total >= MIN_SHARE_GAMES)
  const axisProps = { stroke: AXIS, tick: { fill: AXIS, fontSize: 12 }, tickLine: false, axisLine: { stroke: GRID } }

  return (
    <div className="history">
      <h4>Games per decade</h4>
      <p className="muted small">How often this position was reached in the database, by decade.</p>
      <div className="chart-box" style={{ height: 160 }}>
        <ResponsiveContainer>
          <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="18%">
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="decade" {...axisProps} />
            <YAxis {...axisProps} width={48} tickFormatter={(v: number) => (v >= 1000 ? `${Math.round(v / 1000)}k` : `${v}`)} />
            <Tooltip content={<TotalTooltip />} cursor={{ fill: 'rgba(255,255,255,0.05)' }} />
            <Bar dataKey="total" fill={SERIES[0]} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      <h4>Move choice by decade</h4>
      <p className="muted small">Share of games continuing with each move (decades with at least {MIN_SHARE_GAMES} games). Hover for counts.</p>
      <div className="chart-box" style={{ height: 240 }}>
        <ResponsiveContainer>
          <BarChart data={shareRows} stackOffset="expand" margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="18%">
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="decade" {...axisProps} />
            <YAxis {...axisProps} width={48} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} />
            <Tooltip content={<ShareTooltip />} cursor={{ fill: 'rgba(255,255,255,0.05)' }} />
            <Legend wrapperStyle={{ fontSize: 13, color: '#c3c2b7' }} iconType="square" itemSorter={null} />
            {history.moves.map((m, i) => (
              <Bar
                key={m}
                dataKey={m}
                stackId="share"
                fill={colorFor(m, i)}
                stroke={SURFACE}
                strokeWidth={2}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>

      <button className="link-btn" onClick={() => setShowTable((s) => !s)}>
        {showTable ? 'Hide table' : 'Show as table'}
      </button>
      {showTable && (
        <table className="moves-table history-table">
          <thead>
            <tr>
              <th>Decade</th>
              <th className="num">Games</th>
              {history.moves.map((m) => (
                <th key={m} className="num">{m}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.decade}>
                <td>{r.decade}</td>
                <td className="num">{r.total.toLocaleString()}</td>
                {history.moves.map((m) => (
                  <td key={m} className="num">
                    {Math.round(((r[m] as number) / r.total) * 100)}%
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
