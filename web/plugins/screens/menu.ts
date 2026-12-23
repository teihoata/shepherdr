// The Screen row of a space's name menu and of an open task's ⋯ menu: it opens the agent's browser and desktop in the
// pane (the whole screen on a phone), checked while that screen is open, and a second tap closes it again. While its
// agent has a browser or desktop open, the thread's header also shows a Screen button for the same view.
import { setUI, type MenuRow, type UI } from '@client/kernel.ts'
import type { Snapshot } from '@shared/types.ts'

/** whose screen a thread opens: a task's, or a space's chat's */
export const screenKey = (place: string, task?: string) => (task ? `task:${task}` : `chat:${place}`)

/** does its agent have a browser or desktop open? (the header's Screen button shows while it does) */
export const hasScreen = (snap: Pick<Snapshot, 'screens'> | null | undefined, key: string) => {
  const sc = snap?.screens?.[key]
  return !!(sc?.b || sc?.d)
}

/** this screen open in the pane now? */
export const screenOn = (ui: Pick<UI, 'pane' | 'scr'>, key: string) => ui.pane === 'screen' && ui.scr?.key === key

/** the thread header's Screen button: shown only while its agent has a browser or desktop open */
export function screenButton(snap: Pick<Snapshot, 'screens'> | null | undefined, ui: Pick<UI, 'pane' | 'scr'>, key: string) {
  return hasScreen(snap, key) ? { key, on: screenOn(ui, key) } : null
}

export function screenRow(ui: UI, key: string, open: (key: string) => void): MenuRow {
  const on = screenOn(ui, key)
  // back to the task it came from, or to the chat alone
  return { icon: 'screen', label: 'Screen', on, run: () => (on ? setUI(key.startsWith('task:') ? { pane: 'tasks' } : { pane: null }) : open(key)) }
}
