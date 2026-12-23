// An agent's reply, drawn from markdown: a link to this app opens in it, any other in a new tab (kernel.ts catches
// the tap: SHEP-339; the app stays where it is), a link to a server on its agent's machine opens through Shepherdr
// (service/local-pages.ts), a server path the chat names opens in the app's file viewer and any other server path
// shows as plain text, never a broken link; a code block has a copy button (the design system's code block), a tap
// on a bit of `code` copies it, and task names and #spaces are links that open them.
import DOMPurify from 'dompurify'
import { marked, type MarkedExtension } from 'marked'
import { useMemo, type MouseEvent, type ReactNode } from 'react'
import { copyText } from '@client/copy.ts'
import { IC } from '@client/icons.ts'
import { go, notice, openTask, useSnap } from '@client/kernel.ts'
import type { Message, Snapshot } from '@shared/types.ts'
import { spacesOf, taskRef } from '@shared/view.ts'
import { taskFor, withMentions } from './mentions.tsx'
import { openPreview } from './thumbs.tsx'

marked.setOptions({ gfm: true, breaks: false })
// #1549: an agent's raw HTML shows as typed: a placeholder like <code> or <id> stays words and styles nothing after it.
// Only a line break (<br>, common in a table's cell) still breaks the line.
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const rawHtmlAsText: MarkedExtension = { renderer: { html: ({ text }) => (/^<br\s*\/?>$/i.test(text.trim()) ? '<br>' : esc(text)) } }
marked.use(rawHtmlAsText)

const decode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/** A markdown link to a file on the server that made the reply: a file:// address, ~/…, or an absolute path that isn't
 *  this app's own. Null for web links, app routes, protocol-relative addresses and fragments. */
export function serverPath(href: string): string | null {
  const h = href.trim()
  if (/^file:/i.test(h)) {
    try {
      const u = new URL(h)
      if (u.protocol !== 'file:') return null
      const p = decode(u.pathname)
      if (!p) return h
      return u.hostname && u.hostname !== 'localhost' ? `//${u.hostname}${p}` : p
    } catch {
      const p = h.replace(/^file:\/*/i, '/')
      return decode(p.split(/[?#]/)[0]) || h
    }
  }
  if (/^~\//.test(h)) return decode(h.split(/[?#]/)[0])
  if (/^\.\.?\//.test(h)) {
    const p = decode(h.split(/[?#]/)[0])
    return p === './' || p === '../' ? null : p
  }
  if (!h.startsWith('/') || h.startsWith('//')) return null
  // this app's own routes and files, not a path on the server
  if (/^\/(?:\?|#|$|(?:shepherdr|api|assets|share|icons?|index\.html|sw\.js|manifest\.webmanifest|artifact-viewer\.html|favicon[^/]*)(?:[/?#]|$))/i.test(h)) return null
  return decode(h.split(/[?#]/)[0])
}

/** A link to a server on the agent's own machine: http://127.0.0.1:<port>/…, localhost or [::1]. */
export function loopbackUrl(href: string): boolean {
  try {
    const u = new URL(href)
    return u.protocol === 'http:' && !u.username && !u.password && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
  } catch {
    return false
  }
}

export type LinkPlan =
  | { kind: 'page'; url: string }
  | { kind: 'file'; path: string; name: string }
  | { kind: 'raw'; path: string }
  | { kind: 'other' }

/** What a link in a reply should do: a loopback page opens through Shepherdr (service/local-pages.ts); a server path
 *  the chat names opens in the app's file viewer; any other server path shows as text, never a broken link. */
export function linkPlan(href: string, named: ReadonlySet<string> = new Set()): LinkPlan {
  if (loopbackUrl(href)) return { kind: 'page', url: href }
  const path = serverPath(href)
  if (!path) return { kind: 'other' }
  const hit = named.has(path) ? path : path.startsWith('~/') ? [...named].find((p) => p.startsWith('/') && p.endsWith(`/${path.slice(2)}`)) : undefined
  return hit ? { kind: 'file', path: hit, name: hit.split('/').pop() || hit } : { kind: 'raw', path }
}

/** Without a browser (bun test) DOMPurify has no hooks: the module still loads, so a test's mock can keep its real exports. */
const SAFE_URI = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i
if (DOMPurify.isSupported) DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName !== 'A' || !node.getAttribute('href')) return
  node.setAttribute('target', '_blank')
  node.setAttribute('rel', 'noopener noreferrer')
})

/** the reply as safe HTML: a copy button on each code block, and a bit of inline code copies when tapped. The marks
    go onto the sanitized elements themselves, never into the HTML as text, so nothing in the reply can turn into them.
    A link's or picture's title goes: nothing pops up on hover. `link`: called for each #space and task link. Server
    paths and loopback pages are marked for the app's own tap handler, never left as links to leave the app. */
export function toHtml(text: string, link?: (a: HTMLAnchorElement, kind: 'space' | 'task', target: string) => void, named: ReadonlySet<string> = new Set()) {
  const root = DOMPurify.sanitize(marked.parse(text, { async: false }) as string, { RETURN_DOM: true, FORBID_ATTR: ['title'], ALLOWED_URI_REGEXP: SAFE_URI }) as HTMLElement
  if (link)
    for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href^="#space="], a[href^="#task="]')) {
      const task = a.getAttribute('href')!.startsWith('#task=')
      link(a, task ? 'task' : 'space', decodeURIComponent(a.getAttribute('href')!.slice(task ? 6 : 7)))
    }
  const rawSpan = (path: string) => {
    const span = document.createElement('span')
    span.className = 'rawpath'
    span.setAttribute('data-path', path)
    span.textContent = path
    return span
  }
  const asAction = (a: HTMLAnchorElement, attr: string, value: string) => {
    for (const k of ['href', 'target', 'rel', 'download']) a.removeAttribute(k)
    a.className = 'lk'
    a.setAttribute('role', 'link')
    a.setAttribute('tabindex', '0')
    a.setAttribute(attr, value)
  }
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = a.getAttribute('href')!
    if (href.startsWith('#space=') || href.startsWith('#task=')) continue
    const plan = linkPlan(href, named)
    if (plan.kind === 'page') asAction(a, 'data-page-url', plan.url)
    else if (plan.kind === 'file') asAction(a, 'data-file-path', plan.path)
    else if (plan.kind === 'raw') a.replaceWith(rawSpan(plan.path))
  }
  for (const img of root.querySelectorAll<HTMLImageElement>('img[src]')) {
    const path = serverPath(img.getAttribute('src')!)
    if (path) img.replaceWith(rawSpan(path))
  }
  for (const pre of root.querySelectorAll('pre')) {
    // the design system's code block: the code, and a copy button at its right
    const box = document.createElement('div')
    box.className = 'code block'
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ib'
    btn.setAttribute('data-copy', '')
    btn.setAttribute('aria-label', 'Copy')
    btn.innerHTML = `<svg class="i" viewBox="0 0 20 20" aria-hidden="true">${IC.copy}</svg>`
    pre.replaceWith(box)
    box.append(pre, btn)
  }
  // #1442: a table cell holding a sentence keeps a readable width; the table scrolls sideways in its box instead
  for (const cell of root.querySelectorAll('td, th')) if ((cell.textContent ?? '').trim().length > 24) cell.classList.add('long')
  for (const code of root.querySelectorAll('code')) {
    // a bit of code inside a link is the link's
    if (code.closest('pre, a')) continue
    code.setAttribute('data-copy', '')
  }
  const h = root.innerHTML.trim()
  const one = h.match(/^<p>([\s\S]*)<\/p>$/)
  return one && !one[1].includes('<p>') ? one[1] : h
}

const shown = new WeakMap<Element, ReturnType<typeof setTimeout>>()

/** a code block's button, or a bit of inline code, says it copied for a moment (to a screen reader too) */
function copied(el: Element) {
  el.setAttribute('data-copied', '')
  if (el.tagName === 'BUTTON') el.setAttribute('aria-label', 'Copied')
  clearTimeout(shown.get(el))
  shown.set(
    el,
    setTimeout(() => {
      el.removeAttribute('data-copied')
      if (el.tagName === 'BUTTON') el.setAttribute('aria-label', 'Copy')
    }, 1400),
  )
}

function onCopy(e: MouseEvent) {
  const el = (e.target as Element).closest('[data-copy]')
  if (!el || !e.currentTarget.contains(el)) return
  // dragging across code selects it; that is not a tap
  if (el.tagName === 'CODE' && getSelection()?.toString()) return
  e.stopPropagation()
  // a block's button sits in the bar over its code (SHEP-152: it looked beside itself, found nothing, copied nothing)
  const code = el.tagName === 'CODE' ? el : el.closest('.code')?.querySelector('pre')
  if (!code?.textContent) return
  void copyText(code.textContent.replace(/\n$/, ''), el).then((ok) => ok && copied(el))
}


const escMd = (t: string) => t.replace(/[\\\[\]]/g, (c) => `\\${c}`)

/** Task names and #spaces as links: a picked `[#shop](space:…)` or `[@Fix login](task:SHOP-2…)`, a task's key the agent wrote
 *  (shown as the task's title, never its id) and a #space the list has. Code is left alone. */
export function linked(text: string, snap: Snapshot | null, mentions: Message['mentions'] = [], place?: string): string {
  if (!snap) return text
  const spaces = new Map(spacesOf(snap).map((p) => [p.name.toLowerCase(), p.id]))
  // outside code spans and blocks only
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) => {
      if (i % 2) return part
      return part
        .replace(/\[#([^\]\n]+)\]\(space:([^)\s]+)\)/g, (_, name: string, target: string) => `[#${escMd(name)}](#space=${encodeURIComponent(target)})`)
        .replace(/\[@([^\]\n]+)\]\(task:([^)\s]+)\)/g, (_, words: string, target: string) => {
          // SHEP-322: the task its target names (its key there); its words are its title (an older one's, its key)
          const task = taskFor(snap, target, place)
          return `[${escMd(task?.name ?? (/^[A-Z][A-Z0-9]*-\d+$/.test(words) ? 'a task' : words))}](#task=${encodeURIComponent(task?.id ?? target)})`
        })
        .replace(/(^|[^\w\[/=#-])([A-Z][A-Z0-9]*-\d+)\b(?!\]\()/g, (all, pre: string, ref: string) => {
          const task = taskFor(snap, ref, place, false)
          const recorded = !task && !snap.tasks.some((t) => taskRef(t) === ref) ? mentions?.filter((m) => m.ref === ref) : []
          const t = task ? { id: task.id, title: task.name } : recorded?.length === 1 ? { id: recorded[0].task, title: recorded[0].title } : null
          return t ? `${pre}[${escMd(t.title)}](#task=${encodeURIComponent(t.id)})` : all
        })
        .replace(/(^|[\s(])#([\w.-]+)\b(?!\]\()/g, (all, pre: string, name: string) => {
          const id = spaces.get(name.toLowerCase())
          return id ? `${pre}[#${name}](#space=${encodeURIComponent(id)})` : all
        })
    })
    .join('')
}

/** a loopback page opened through Shepherdr's service (service/local-pages.ts): its tailnet link, or plain words why not */
export async function openLocalPage(url: string, chat?: string): Promise<void> {
  const r = (await fetch('api/page/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-shepherdr': '1' },
    body: JSON.stringify({ url, ...(chat ? { chat } : {}) }),
  })
    .then((x) => x.json())
    .catch(() => null)) as { url?: unknown; error?: unknown } | null
  if (typeof r?.url === 'string') {
    if (!window.open(r.url, '_blank', 'noopener,noreferrer')) notice(`Open this page in a new tab: ${r.url}`)
    return
  }
  notice(typeof r?.error === 'string' ? r.error : "That page couldn't be opened.")
}

/** an agent's words, formatted; `mentions`: the tasks the server found named in them. `chat` and `files`: the chat's
 *  key and the files its messages name, so a link to one of them opens in the app's file viewer. */
export function Markdown({ text, mentions, plain, place, chat, files }: { text: string; mentions?: Message['mentions']; plain?: boolean; place?: string; chat?: string; files?: ReadonlySet<string> }) {
  const snap = useSnap()
  const named = useMemo(() => files ?? new Set<string>(), [files])
  const html = useMemo(
    () =>
      toHtml(
        plain ? text : linked(text, snap, mentions, place),
        (a, kind, target) => {
          a.removeAttribute('target')
          a.removeAttribute('rel')
          a.removeAttribute('href')
          a.className = 'lk'
          a.setAttribute('role', 'link')
          a.setAttribute('tabindex', '0')
          a.setAttribute(kind === 'task' ? 'data-task' : 'data-place', target)
        },
        named,
      ),
    [text, snap?.tasks, snap?.places, snap?.machines, mentions, plain, place, named],
  )
  const open = (e: MouseEvent) => {
    const el = (e.target as Element).closest('[data-task], [data-place], [data-file-path], [data-page-url]')
    if (!el || !e.currentTarget.contains(el)) return onCopy(e)
    e.stopPropagation()
    const page = el.getAttribute('data-page-url')
    if (page) {
      e.preventDefault()
      return void openLocalPage(page, chat)
    }
    const file = el.getAttribute('data-file-path')
    if (file) {
      e.preventDefault()
      if (!chat) return notice("That file isn't in this chat here.")
      return openPreview(chat, { name: file.split('/').pop() || file, path: file })
    }
    const task = el.getAttribute('data-task')
    if (task) return snap?.tasks.some((t) => t.id === task) ? openTask(task) : notice('That task is not in your lists here.')
    const place = el.getAttribute('data-place')!
    return snap?.places.some((p) => p.id === place) ? go(place) : notice('That space is not in your list here.')
  }
  return <div className="md" onClick={open} dangerouslySetInnerHTML={{ __html: html }} />
}

/** your own words as you typed them, with their web addresses as links (one to this app opens in it, a loopback one
 *  through Shepherdr) and each space or task you picked with # or @ as a link to it */
export const withLinks = (text: string, place?: string, chat?: string): ReactNode[] => withMentions(text, (t, key) => urls(t, key, chat), place)

function urls(text: string, pre: string, chat?: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s<>"]+)/).flatMap((part, i): ReactNode[] => {
    if (i % 2 === 0) return part ? [part] : []
    // a full stop, comma or bracket at the end is the sentence's
    const end = part.match(/[.,;:!?)\]'"]+$/)?.[0] ?? ''
    const url = end ? part.slice(0, -end.length) : part
    const link = loopbackUrl(url) ? (
      <a key={pre + i} className="lk" role="link" tabIndex={0} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void openLocalPage(url, chat) }}>
        {url}
      </a>
    ) : (
      <a key={pre + i} href={url} target="_blank" rel="noopener noreferrer">
        {url}
      </a>
    )
    return [link, ...(end ? [end] : [])]
  })
}
