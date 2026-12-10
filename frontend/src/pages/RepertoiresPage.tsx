import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type Color, type RepertoireSummary } from '../api'
import { navigate } from '../lib/router'

export function RepertoiresPage() {
  const [reps, setReps] = useState<RepertoireSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())

  const reload = useCallback(() => {
    api.listRepertoires().then(setReps, (e: Error) => setError(e.message))
  }, [])
  useEffect(reload, [reload])

  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  return (
    <div className="page">
      <div className="page-head">
        <h1>Your repertoires</h1>
        <div className="card-actions">
          {selected.size > 0 && (
            <button className="primary" onClick={() => navigate(`/train?reps=${[...selected].join(',')}`)}>
              Train {selected.size} selected
            </button>
          )}
          <NewRepertoire />
        </div>
      </div>
      <Upload onUploaded={reload} />
      {error && <p className="error">{error}</p>}
      {reps && reps.length === 0 && <p className="muted">No repertoires yet. Upload a PGN file to get started.</p>}
      <div className="rep-grid">
        {reps?.map((r) => (
          <RepCard key={r.id} rep={r} selected={selected.has(r.id)} onToggle={() => toggle(r.id)} onChange={reload} />
        ))}
      </div>
    </div>
  )
}

function NewRepertoire() {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [color, setColor] = useState<Color>('white')
  const [error, setError] = useState<string | null>(null)

  const create = async () => {
    if (!name.trim()) return
    try {
      const r = await api.createRepertoire(name.trim(), color)
      navigate(`/rep/${r.id}?edit=1`)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  if (!open) return <button onClick={() => setOpen(true)}>+ New repertoire</button>
  return (
    <form
      className="new-rep"
      onSubmit={(e) => {
        e.preventDefault()
        create()
      }}
    >
      <input type="text" placeholder="Name, e.g. London System" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
      <div className="segmented small" role="group" aria-label="Side">
        {(['white', 'black'] as Color[]).map((c) => (
          <button type="button" key={c} className={color === c ? 'active' : ''} onClick={() => setColor(c)}>
            <span className={`piece-dot ${c}`} /> {c}
          </button>
        ))}
      </div>
      <button type="submit" className="primary" disabled={!name.trim()}>Create</button>
      <button type="button" className="ghost" onClick={() => setOpen(false)}>Cancel</button>
      {error && <span className="error small">{error}</span>}
    </form>
  )
}

function Upload({ onUploaded }: { onUploaded: () => void }) {
  const [color, setColor] = useState<Color | 'auto'>('auto')
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const input = useRef<HTMLInputElement>(null)

  const upload = async (files: File[]) => {
    const pgns = files.filter((f) => f.name.toLowerCase().endsWith('.pgn'))
    if (!pgns.length) {
      setMsg({ ok: false, text: 'Please choose .pgn files.' })
      return
    }
    setBusy(true)
    setMsg(null)
    try {
      const r = await api.uploadRepertoires(pgns, color === 'auto' ? undefined : color)
      const parts = [`Added ${r.created.length} repertoire${r.created.length === 1 ? '' : 's'}`]
      if (r.created.length) parts[0] += `: ${r.created.map((c) => `${c.name} (${c.color}, ${c.lines} lines)`).join(', ')}`
      r.errors.forEach((e) => parts.push(`${e.filename}: ${e.error}`))
      const warnings = r.created.flatMap((c) => c.warnings.map((w) => `${c.name}: skipped from ${w}`))
      parts.push(...warnings.slice(0, 5))
      if (warnings.length > 5) parts.push(`…and ${warnings.length - 5} more problems`)
      setMsg({ ok: r.errors.length === 0 && warnings.length === 0, text: parts.join(' · ') })
      onUploaded()
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className={`dropzone${drag ? ' drag' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        upload([...e.dataTransfer.files])
      }}
    >
      <p>
        <b>Drop .pgn files here</b> or{' '}
        <button className="link-btn" onClick={() => input.current?.click()} disabled={busy}>
          choose files
        </button>
      </p>
      <input ref={input} type="file" accept=".pgn" multiple hidden onChange={(e) => upload([...(e.target.files ?? [])])} />
      <label className="small muted">
        Repertoire for{' '}
        <select value={color} onChange={(e) => setColor(e.target.value as Color | 'auto')}>
          <option value="auto">auto-detect</option>
          <option value="white">White</option>
          <option value="black">Black</option>
        </select>
      </label>
      {busy && <p className="muted">Uploading…</p>}
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
    </div>
  )
}

function RepCard({ rep, selected, onToggle, onChange }: { rep: RepertoireSummary; selected: boolean; onToggle: () => void; onChange: () => void }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(rep.name)
  const seenPct = rep.lines ? Math.round((rep.lines_seen / rep.lines) * 100) : 0
  const masteredPct = rep.lines ? Math.round((rep.lines_mastered / rep.lines) * 100) : 0

  const save = async () => {
    setEditing(false)
    if (name.trim() && name !== rep.name) {
      await api.updateRepertoire(rep.id, { name: name.trim() })
      onChange()
    }
  }

  return (
    <div className={`rep-card${selected ? ' selected' : ''}`}>
      <div className="rep-card-head">
        <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`Select ${rep.name}`} />
        {editing ? (
          <input
            className="name-input"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => e.key === 'Enter' && save()}
          />
        ) : (
          <h3 onDoubleClick={() => setEditing(true)} title="Double-click to rename">
            {rep.name}
          </h3>
        )}
      </div>
      <div className="segmented" role="group" aria-label="Side">
        {(['white', 'black'] as Color[]).map((c) => (
          <button
            key={c}
            className={rep.color === c ? 'active' : ''}
            onClick={async () => {
              await api.updateRepertoire(rep.id, { color: c })
              onChange()
            }}
          >
            <span className={`piece-dot ${c}`} /> {c === 'white' ? 'White' : 'Black'}
          </button>
        ))}
      </div>
      <p className="muted small">
        {rep.lines} lines · {rep.positions} positions · {rep.attempts} attempts
      </p>
      <div className="progress" title={`${rep.lines_seen} lines practised, ${rep.lines_mastered} mastered (3 perfect in a row)`}>
        <div className="progress-seen" style={{ width: `${seenPct}%` }} />
        <div className="progress-mastered" style={{ width: `${masteredPct}%` }} />
      </div>
      <p className="small muted">
        {rep.lines_seen}/{rep.lines} practised · {rep.lines_mastered} mastered
      </p>
      <div className="card-actions">
        <button className="primary" onClick={() => navigate(`/train?reps=${rep.id}`)}>Train</button>
        <button onClick={() => navigate(`/rep/${rep.id}`)}>Browse</button>
        <button
          className="danger ghost"
          onClick={async () => {
            if (confirm(`Delete "${rep.name}" and its training stats?`)) {
              await api.deleteRepertoire(rep.id)
              onChange()
            }
          }}
        >
          Delete
        </button>
      </div>
    </div>
  )
}
