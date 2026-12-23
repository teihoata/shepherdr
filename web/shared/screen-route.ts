// Screen deep links: ?pane=screen&screen=<key>[&full=1][&take=1]. A tap on a Needs your hands push opens its task's
// Screen already full screen and taken over (service/push.ts). The same query also works for "Open in a new tab".
export type ScreenLink = { key: string; full: boolean; take: boolean }

const flag = (v: string | null) => v === '1' || v === 'true'

/** the Screen a URL opens, or null: its explicit key, else the chat or task the URL names when pane=screen */
export function screenRoute(q: URLSearchParams): ScreenLink | null {
  const explicit = q.get('screen') ?? ''
  const pane = q.get('pane')
  let key = /^(task|chat|machine):/.test(explicit) ? explicit : ''
  if (!key && pane === 'screen') {
    const task = q.get('task') ?? q.get('max')
    const place = q.get('place')
    if (task) key = `task:${task}`
    else if (place) key = `chat:${place}`
  }
  if (!key) return null
  return { key, full: flag(q.get('full')), take: flag(q.get('take')) }
}
