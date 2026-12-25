// A link to one of the app's own served files (a chat attachment, a file in a space's folder, an artifact's own file),
// recognised so tapping it opens the app's viewer or saves through the share sheet, never navigates the page (or an
// installed PWA) onto a raw file page with no way back (SHEP-31).

export interface AppFileLink {
  /** the absolute address to fetch */
  href: string
  /** the file's name for saving or the viewer's bar */
  name: string
  /** the link asks to save it (download=1, download attribute, or a Files zip) rather than view it */
  download: boolean
  kind: 'file' | 'files' | 'artifact'
}

function safeName(raw: string | null | undefined, fallback = 'file'): string {
  let s = String(raw ?? '')
  try {
    s = decodeURIComponent(s)
  } catch {
    /* keep it as written */
  }
  const last = s.split(/[\\/]/).pop() ?? ''
  const clean = last.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return clean && clean !== '.' && clean !== '..' ? clean : fallback
}

function baseName(path: string, fallback = 'file'): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return safeName(parts.pop(), fallback)
}

/** the app's own file link, or null for any other address (app pages, external sites, other API endpoints) */
export function appFileLink(href: string, here?: string): AppFileLink | null {
  let u: URL
  try {
    u = new URL(href, here ?? 'https://app.invalid/')
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (here) {
    try {
      if (u.origin !== new URL(here).origin) return null
    } catch {
      return null
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    return null
  }
  const p = u.pathname
  // /api/file?chat=…&path=…  (a chat attachment)
  if (/(?:^|\/)api\/file$/.test(p)) {
    return {
      href: u.href,
      name: baseName(u.searchParams.get('path') ?? ''),
      download: u.searchParams.get('download') === '1',
      kind: 'file',
    }
  }
  // /api/files?space=…&what=file&path=…  or  what=zip  (the Files pane)
  if (/(?:^|\/)api\/files$/.test(p)) {
    const what = u.searchParams.get('what') ?? ''
    if (what !== 'file' && what !== 'zip') return null
    const raw = u.searchParams.get('path') ?? ''
    return {
      href: u.href,
      name: what === 'zip' ? `${safeName(raw.split('/').pop(), 'folder')}.zip` : baseName(raw),
      download: what === 'zip' || u.searchParams.get('download') === '1',
      kind: 'files',
    }
  }
  // /api/artifacts/<id>/…/page/<file>  (an artifact's own file, canonical keyed address or its entry redirect)
  const art = /(?:^|\/)api\/artifacts\/[^/]+\/(?:v\/\d+\/(?:on\/[^/]+\/)?k\/[^/]+\/)?page\/(.*)$/.exec(p)
  if (art) {
    const raw = art[1] ?? ''
    const file = !raw || raw.endsWith('/') ? `${raw}index.html` : raw
    return {
      href: u.href,
      name: baseName(file, 'index.html'),
      download: u.searchParams.get('download') === '1',
      kind: 'artifact',
    }
  }
  return null
}

type AppFileHandler = (link: AppFileLink) => void | Promise<void>
let handler: AppFileHandler | null = null

/** the chat plugin (which owns the app's file viewer) gives file links their safe action */
export function setAppFileHandler(fn: AppFileHandler | null) {
  handler = fn
}

/** open or save an app file link through the registered viewer/share handler */
export async function followAppFile(link: AppFileLink): Promise<void> {
  await handler?.(link)
}
