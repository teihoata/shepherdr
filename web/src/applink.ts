// A link that points at this same app (an artifact's, a task's or a space's own address, what `shepherdr-artifact link`
// prints) opens inside the app without a reload, and Back returns to the previous view (SHEP-339). Only links to
// other sites open a new tab. A link to one of the app's own served files opens the viewer or saves it through the
// app, never navigating the page (or an installed PWA) onto a raw file (SHEP-31).
import { appFileLink, type AppFileLink } from './appfile.ts'

/** the app's own folder: `/shepherdr/` for `/shepherdr/`, `/shepherdr/index.html` or `/shepherdr` */
const base = (path: string) => path.replace(/\/index\.html$/, '/').replace(/\/?$/, '/')

/** `href` as a URL when it is this app's own address (same origin and base path), else null */
export function appLink(href: string, here: string): URL | null {
  let u: URL, h: URL
  try {
    h = new URL(here)
    u = new URL(href, h)
  } catch {
    return null
  }
  if (u.origin !== h.origin || base(u.pathname) !== base(h.pathname)) return null
  return u
}

/** a link to another site (http or https), which opens in a new tab */
export function outsideLink(href: string, here: string): boolean {
  try {
    const u = new URL(href, here)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== new URL(here).origin
  } catch {
    return false
  }
}

export interface LinkClick {
  defaultPrevented: boolean
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  target: EventTarget | null
  preventDefault(): void
}

export type FileLinkHandler = (link: AppFileLink) => void

/** a plain click (no modifier: a ctrl or cmd click still opens a new tab) on a link, caught: `open` gets this app's
    links, `file` gets links to the app's own served files (and whether the anchor also says download), and another
    site's link without a target opens in a new tab rather than in place of the app */
export function catchLink(e: LinkClick, here: string, open: (u: URL) => void, newTab: (href: string) => void, file?: FileLinkHandler): boolean {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false
  const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!a) return false
  const href = a.getAttribute('href')!
  if (href.startsWith('#')) return false
  if (file) {
    const f = appFileLink(href, here)
    if (f) {
      e.preventDefault()
      file(a.hasAttribute('download') && !f.download ? { ...f, download: true } : f)
      return true
    }
  }
  if (a.hasAttribute('download')) return false
  const u = appLink(href, here)
  if (u) {
    e.preventDefault()
    open(u)
    return true
  }
  if (outsideLink(href, here) && !a.target) {
    e.preventDefault()
    newTab(new URL(href, here).href)
    return true
  }
  return false
}
