// Which screen a chat or task opens, which of its browser or desktop is showing, and the pane it opens in: shared by
// the Screen view, its menu row and its header button.
import { getState, setUI } from '@client/kernel.ts'
import { taskOf } from '@shared/view.ts'
import type { ScreenInfo, Snapshot } from '@shared/types.ts'

/** whose screen: a chat's, a task's or a machine's desktop */
export function partsOf(snap: Snapshot, key: string) {
  const [kind, ...rest] = key.split(':')
  const id = rest.join(':')
  const task = kind === 'task' ? taskOf(snap, id) : undefined
  const place = kind === 'chat' ? id : task?.place
  const machine = kind === 'machine' ? id : (snap.places.find((p) => p.id === place)?.machine ?? snap.host)
  return { kind: kind as 'chat' | 'task' | 'machine', id, task, place, machine }
}

/** every chat and task has a screen: where the agent isn't using one it is idle, and yours to use */
export function infoOf(snap: Snapshot, key: string): ScreenInfo {
  const known = snap.screens?.[key]
  const { kind, machine } = partsOf(snap, key)
  if (kind === 'machine') return known ?? { d: { of: machine, own: false } }
  return { b: known?.b ?? { url: '' }, d: known?.d ?? { of: machine, own: !snap.config?.desktops?.includes(machine) }, ...known }
}

/** which of its browser or desktop to show: the one it has open, else the one asked for (Browser by default) */
export function sourceOf(snap: Snapshot, key: string, pref: 'b' | 'd' = 'b'): 'b' | 'd' {
  const known = snap.screens?.[key]
  return known?.d && !known.b ? 'd' : known?.b ? (known.d ? pref : 'b') : pref
}

/** open a chat's, task's or machine's Screen in the pane, optionally already driving */
export const openScreen = (key: string, drive = false) => {
  const snap = getState().snap
  setUI({ scr: { key, src: snap ? sourceOf(snap, key) : 'b', drive }, pane: 'screen', settings: null, drawer: false, art: null, task: key.startsWith('task:') ? key.slice(5) : null })
}
