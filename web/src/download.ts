// Saving a file from the app, safely in a browser and in an installed PWA (SHEP-31): the share sheet where the device
// can hand it a real file (iOS/Android installed apps included), else the browser's own download. In an installed
// iPhone/iPad app there are no tabs or Back button, so an <a download> that falls through to the raw blob/file would
// trap the person on an unclosable page: there, with no file sharing, say so instead of navigating away.

export type SaveResult = 'shared' | 'downloaded' | 'cancelled' | 'blocked'

export const BLOCKED_SAVE = "This app can't save files here. Open Shepherdr in your browser to save it."

export interface SaveEnv {
  navigator?: {
    userAgent?: string
    platform?: string
    maxTouchPoints?: number
    standalone?: boolean
    share?: (data: ShareData) => Promise<void>
    canShare?: (data?: ShareData) => boolean
  }
  matchMedia?: (query: string) => { matches: boolean }
  document?: Pick<Document, 'createElement' | 'body'>
  url?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>
  later?: (fn: () => void, ms: number) => void
}

/** what the page has now, as a plain shape the rules below and tests can read */
export function currentEnv(): SaveEnv {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { standalone?: boolean })
  return {
    ...(nav
      ? {
          navigator: {
            userAgent: nav.userAgent,
            platform: (nav as Navigator & { platform?: string }).platform,
            maxTouchPoints: nav.maxTouchPoints,
            ...(nav.standalone !== undefined ? { standalone: nav.standalone } : {}),
            ...(typeof nav.share === 'function' ? { share: nav.share.bind(nav) } : {}),
            ...(typeof nav.canShare === 'function' ? { canShare: nav.canShare.bind(nav) } : {}),
          },
        }
      : {}),
    ...(typeof matchMedia === 'function' ? { matchMedia: matchMedia.bind(globalThis) } : {}),
    ...(typeof document !== 'undefined' ? { document } : {}),
    ...(typeof URL !== 'undefined' ? { url: URL } : {}),
    later: (fn, ms) => void setTimeout(fn, ms),
  }
}

/** an iPhone or iPad, including an iPad that says it is a Mac */
export function isIos(env: SaveEnv = currentEnv()): boolean {
  const nav = env.navigator
  if (!nav) return false
  return /iPhone|iPad|iPod/.test(nav.userAgent ?? '') || (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1)
}

/** opened from the home screen as its own app (or full screen), with no browser back button around it */
export function isStandalone(env: SaveEnv = currentEnv()): boolean {
  const mode = env.matchMedia?.('(display-mode: standalone)')
  return !!mode?.matches || env.navigator?.standalone === true
}

/** whether the device can take these files through its share sheet (which saves them too) */
export function canShareFiles(files: File[], env: SaveEnv = currentEnv()): boolean {
  const nav = env.navigator
  if (!nav || typeof nav.share !== 'function') return false
  if (!nav.canShare) return true
  try {
    return !!nav.canShare({ files })
  } catch {
    return false
  }
}

/** how these files are handed to the device: the share sheet, a browser download, or (an installed iOS app that
 *  can't share files) not through a navigation at all */
export function deliveryFor(files: File[], env: SaveEnv = currentEnv()): 'share' | 'download' | 'blocked' {
  if (canShareFiles(files, env)) return 'share'
  if (isStandalone(env) && isIos(env)) return 'blocked'
  return 'download'
}

/** save each file through the browser's own download (a normal browser, or an installed Android app, where the
 *  download manager takes it without moving the page) */
function anchorDownload(files: File[], env: SaveEnv) {
  const doc = env.document
  const urls = env.url
  if (!doc || !urls) return
  for (const file of files) {
    const url = urls.createObjectURL(file)
    const a = doc.createElement('a')
    a.href = url
    a.download = file.name
    a.rel = 'noopener'
    a.style.display = 'none'
    doc.body.append(a)
    a.click()
    a.remove()
    env.later?.(() => urls.revokeObjectURL(url), 60_000)
  }
}

/** hand files to the device: the share sheet where it can take files, else a clean download; never a dead-end page */
export async function saveFiles(files: File[], env: SaveEnv = currentEnv()): Promise<SaveResult> {
  if (!files.length) return 'downloaded'
  const how = deliveryFor(files, env)
  if (how === 'blocked') return 'blocked'
  if (how === 'share') {
    try {
      await env.navigator!.share!({
        files,
        ...(files.length === 1 ? { title: files[0].name } : {}),
      })
      return 'shared'
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return 'cancelled'
      // the share sheet couldn't open: save it instead, unless this installed iOS app must never be navigated away
      if (isStandalone(env) && isIos(env)) return 'blocked'
    }
  }
  anchorDownload(files, env)
  return 'downloaded'
}
