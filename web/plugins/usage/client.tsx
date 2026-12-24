// Usage: tokens Claude Code used on the machine that serves Shepherdr, over the last 5 hours, 24 hours and 7 days, by model
// and by space (service/usage.ts counts them from Claude Code's own logs). /usage, /stats or /cost in a Claude Code chat
// opens it over the chat instead of going to the agent, whose own panel would block the terminal (core/slash.js); it is
// Settings › Usage and in the palette too. Never the plan's limits: only Claude Code itself shows those.
import { useCallback, useEffect, useState } from 'react'
import { definePlugin, useStore } from '@client/kernel.ts'
import { openForm } from '@client/overlay.tsx'
import { Btn, IB, Seg } from '@client/ui.tsx'
import type { Named, Usage, UsageWindow, WindowName } from '@shared/usage.ts'
import './usage.css'

const NAME = 'Usage'
const WINDOWS: readonly WindowName[] = ['5h', '24h', '7d']
const LAST: Record<WindowName, string> = { '5h': 'the last 5 hours', '24h': 'the last 24 hours', '7d': 'the last 7 days' }

/** 950, 12.3K, 4.1M, 1.2B */
export function short(n: number): string {
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
    // 999,950 is 1M, not 1000K
    if (n >= size * 0.99995) return `${(n / size).toFixed(n / size < 99.95 ? 1 : 0).replace(/\.0$/, '')}${unit}`
  }
  return String(Math.round(n))
}

const share = (n: number, all: number) => (all ? (n / all) * 100 : 0)
const percent = (n: number, all: number) => { const p = share(n, all); return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%` }

function Bars({ title, rows, all }: { title: string; rows: Named[]; all: number }) {
  return (
    <>
      <h3>{title}</h3>
      <ul className="ulist" role="list">
        {rows.map((r) => (
          <li key={r.name}>
            <b>{r.name}</b>
            <span className="of">{percent(r.total, all)}</span>
            <span className="tot">{short(r.total)}</span>
            {/* a share, never a limit: plain, not the Meter that turns amber near full */}
            <div className="meter"><i style={{ ['--w' as string]: `${share(r.total, all)}%` }} /></div>
            <small>{short(r.output)} output · {r.replies.toLocaleString()} {r.replies === 1 ? 'reply' : 'replies'}</small>
          </li>
        ))}
      </ul>
    </>
  )
}

/** one window's numbers */
export function Numbers({ w }: { w: UsageWindow }) {
  const tiles: [string, string][] = [
    ['Total tokens', short(w.total)],
    ['Output', short(w.output)],
    ['Input', short(w.input)],
    ['Cache write', short(w.cacheWrite)],
    ['Cache read', short(w.cacheRead)],
    ['Replies', w.replies.toLocaleString()],
    ['Sessions', w.sessions.toLocaleString()],
  ]
  return (
    <>
      <dl className="stats usage">
        {tiles.map(([k, v]) => (
          <div className="stat" key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <Bars title="By model" rows={w.models} all={w.total} />
      <Bars title="Top spaces" rows={w.spaces} all={w.total} />
      {w.moreSpaces > 0 && <p className="hint">And {w.moreSpaces} more.</p>}
    </>
  )
}

/** tasks that stopped at their agent's limit, as their agent said */
function AtLimit() {
  const tasks = useStore((s) => s.snap?.tasks)
  const at = (tasks ?? []).filter((t) => t.stopped?.by === 'limit' && t.status !== 'done' && !t.archived)
  if (!at.length) return null
  return (
    <>
      <h3>Stopped at a limit</h3>
      <ul className="ulist" role="list">
        {at.map((t) => <li key={t.id}><b>{t.name}</b><small>{t.stopped?.why || "It hit its plan's limit."}</small></li>)}
      </ul>
    </>
  )
}

export function UsageView() {
  const [win, setWin] = useState<WindowName>('5h')
  const [got, setGot] = useState<Usage | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(true)
  const load = useCallback(async (refresh: boolean) => {
    setBusy(true)
    try {
      const r = await fetch(`api/usage${refresh ? '?refresh=1' : ''}`, { headers: { 'x-shepherdr': '1' } })
      const u = (await r.json()) as Usage & { error?: string }
      if (!r.ok || !u.windows) throw new Error(u.error || 'It could not be read.')
      setGot(u)
      setErr('')
    } catch (e) {
      setErr(String((e as Error).message || e))
    } finally {
      setBusy(false)
    }
  }, [])
  useEffect(() => void load(false), [load])
  const w = got?.windows[win]
  return (
    <>
      <div className="uhead">
        <Seg label="Period" values={WINDOWS} value={win} onChange={setWin} />
        <span className="hint" role="status">
          {busy ? 'Reading…' : got ? `Updated ${new Date(got.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : ''}
        </span>
        <IB icon="reload" label="Refresh" disabled={busy} onClick={() => void load(true)} />
      </div>
      {err && <p className="hint">{err}</p>}
      {w && (w.replies ? <Numbers w={w} /> : <p className="hint">Claude Code used nothing in {LAST[win]}.</p>)}
      <AtLimit />
      <p className="hint ufoot">
        Counted from Claude Code's own logs{got?.host ? ` on ${got.host}` : ' on this machine'}, in {LAST[win]} up to now. Your plan's limits aren't here: type /usage in the agent's terminal to see those, then press Esc.
      </p>
    </>
  )
}

const openView = () => void openForm(({ close }) => (
  <>
    <h2>{NAME}</h2>
    <UsageView />
    <div className="acts">
      <Btn onClick={close}>Close</Btn>
    </div>
  </>
), { wide: true, label: NAME })

export default definePlugin({
  name: 'usage',
  setup(reg) {
    reg.settings.push({ name: NAME, icon: 'gauge', order: 85, scope: 'all', View: UsageView })
    reg.commands.push({ id: 'usage.open', title: 'Open Usage', area: 'General', icon: 'gauge', words: 'tokens stats cost claude spend model limit', run: openView })
  },
})
