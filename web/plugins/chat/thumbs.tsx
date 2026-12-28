// Attachments as square thumbnails (SHEP-309): in the message box (a remove on the corner, its upload and a failed
// one shown on it) and in what you sent; a tap opens the preview, the picture full size or the file's name, kind and
// size, over the whole screen (the app's one overlay stack: Escape, the close button or a tap outside close it).
// The preview also reads documents in the app: Markdown as formatted words, text, code, logs, CSV, JSON and diffs as
// monospace, and PDF or HTML pages in a frame. A file that can't be fetched says so in words, and Share / Save only
// ever hands the device a real file, never an error page.
import { useEffect, useState, type ReactNode } from 'react'
import type { AppFileLink } from '@client/appfile.ts'
import { BLOCKED_SAVE, saveFiles } from '@client/download.ts'
import { notice } from '@client/kernel.ts'
import { openDialog } from '@client/overlay.tsx'
import { localOf } from '@client/send.ts'
import { Btn, cx, I, IB } from '@client/ui.tsx'
import { extOf, fileType, isImage, isVideo } from '@shared/files.ts'
import { Markdown } from './markdown.tsx'
import { shortName, sizeWords, tileOf } from './tiles.ts'

/** a file a chat names, served by Shepherdr */
export const fileUrl = (chat: string, path: string, small = false) => `api/file?chat=${encodeURIComponent(chat)}&path=${encodeURIComponent(path)}${small ? '&thumb=1' : ''}`

/** a video's still, for before it plays (this screen's own copy has none) */
export const posterOf = (full: string) => (full.startsWith('api/file?') ? `${full}&poster=1` : undefined)

/** where an attachment's picture and file are: this screen's own copy first, else Shepherdr's */
export function sourcesOf(chat: string, f: { name: string; path?: string; id?: string }) {
  const l = localOf(f.id, f.path)
  return {
    small: l?.url || (f.path ? fileUrl(chat, f.path, true) : ''),
    full: l?.url || (f.path ? fileUrl(chat, f.path) : ''),
    size: l?.file.size,
    box: l?.w && l.h ? picBox(l.w, l.h) : undefined,
  }
}

/** a sent picture's box from its size: at most PIC px each way (as .pic img's max sizes), never wider than its row */
export const PIC = 320
export function picBox(w: number, h: number) {
  const k = Math.min(1, PIC / w, PIC / h)
  return { width: Math.round(w * k), maxWidth: '100%', height: 'auto', aspectRatio: `${w} / ${h}` }
}

/* ---------- the file viewer, shared by chat attachments and the Files pane ---------- */

export type ViewKind = 'image' | 'video' | 'markdown' | 'text' | 'pdf' | 'html' | 'other'

const MARKDOWN = new Set(['md', 'markdown'])
const HTML = new Set(['html', 'htm'])
const TEXT = new Set([
  'txt', 'log', 'csv', 'tsv', 'json', 'yaml', 'yml', 'toml', 'xml', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'py', 'sh', 'bash', 'zsh', 'go', 'rs', 'diff', 'patch', 'sql', 'ini', 'conf', 'env', 'c', 'h', 'cc', 'cpp', 'hpp',
  'java', 'kt', 'swift', 'rb', 'php', 'vue', 'svelte',
])

/** how the viewer shows a file, by its name */
export function viewKindOf(name: string): ViewKind {
  if (isImage(name)) return 'image'
  if (isVideo(name)) return 'video'
  const ext = extOf(name)
  if (MARKDOWN.has(ext)) return 'markdown'
  if (ext === 'pdf') return 'pdf'
  if (HTML.has(ext)) return 'html'
  if (TEXT.has(ext)) return 'text'
  return 'other'
}

/** the type a saved or shared copy gets */
export function mimeOf(name: string, fallback = ''): string {
  const kind = viewKindOf(name)
  if (kind === 'pdf') return 'application/pdf'
  if (kind === 'html') return 'text/html'
  if (kind === 'markdown') return 'text/markdown'
  const known = fileType(name).type
  if (known && known !== 'application/octet-stream') return known
  if (fallback && fallback !== 'application/octet-stream') return fallback
  return 'application/octet-stream'
}

/** the most text read into the viewer; larger files say so and keep the rest for Share / Save */
export const VIEWER_TEXT_LIMIT = 400_000

/** an error whose words are already meant for the person */
export class ViewerError extends Error {}

/** the file to show, wherever this screen keeps it */
export interface ViewerSource {
  name: string
  /** the raw file's address: a Shepherdr API link or this screen's own blob link */
  url: string
  /** sent with the request (Shepherdr's API) */
  headers?: Record<string, string>
  size?: number
  alt?: string
}

export type ViewerLoad =
  | { sort: 'text'; text: string; cut: boolean; binary: boolean; size?: number }
  | { sort: 'blob'; blob: Blob; size: number }

async function fetchSource(source: ViewerSource): Promise<Response> {
  if (!source.url) throw new ViewerError("This file isn't available yet.")
  const local = source.url.startsWith('blob:') || source.url.startsWith('data:')
  try {
    return await fetch(source.url, { headers: local ? undefined : source.headers, cache: 'no-store' })
  } catch {
    throw new ViewerError("Shepherdr can't be reached.")
  }
}

/** readable words for a response that wasn't a file: never an HTML error page or a raw JSON blob */
export async function responseError(r: Response): Promise<string> {
  const status = r.status
  const raw = await r.text().catch(() => '')
  let detail = ''
  // only a small JSON answer's error is a message meant for the person
  if (raw && raw.length < 10_000 && raw.trimStart().startsWith('{')) {
    try {
      const j = JSON.parse(raw) as { error?: unknown }
      if (typeof j?.error === 'string') detail = j.error.trim()
    } catch {
      /* not JSON after all */
    }
  }
  if (status === 404) return detail && !/^not found$/i.test(detail) ? detail : "This file isn't there any more."
  if (status === 401) return 'You need to sign in again to open this file.'
  if (status === 403) return detail && !/x-shepherdr|cross-site|wrong origin|only this machine|token/i.test(detail) ? detail : "You can't open this file."
  if (status === 413) return detail || 'This file is too big to open here.'
  if (status >= 500) return detail || "Shepherdr couldn't open this file just now. Try again."
  if (detail) return detail
  return `This file couldn't be opened (${status}).`
}

/** a failed load's words; anything not ours is the link being down */
export function errorWords(err: unknown): string {
  if (err instanceof ViewerError) return err.message
  return "Shepherdr can't be reached."
}

async function readBytes(r: Response, limit?: number): Promise<{ bytes: Uint8Array; cut: boolean; total?: number }> {
  const total = Number(r.headers.get('content-length')) || undefined
  if (!r.body) {
    let bytes = new Uint8Array(await r.arrayBuffer())
    let cut = false
    if (limit != null && bytes.length > limit) {
      bytes = bytes.slice(0, limit)
      cut = true
    }
    return { bytes, cut, total }
  }
  const reader = r.body.getReader()
  const chunks: Uint8Array[] = []
  let len = 0
  let cut = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value?.length) continue
      const room = limit == null ? value.length : limit + 1 - len
      if (value.length > room) {
        if (room > 0) {
          chunks.push(value.slice(0, room))
          len += room
        }
        cut = true
        await reader.cancel().catch(() => undefined)
        break
      }
      chunks.push(value)
      len += value.length
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* already closed */
    }
  }
  const all = new Uint8Array(len)
  let off = 0
  for (const c of chunks) {
    all.set(c, off)
    off += c.length
  }
  if (limit != null && all.length > limit) return { bytes: all.slice(0, limit), cut: true, total }
  return { bytes: all, cut, total }
}

function decodeText(input: Uint8Array, cut: boolean): { text: string; binary: boolean } {
  if (input.includes(0)) return { text: '', binary: true }
  if (!cut) {
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(input), binary: false }
    } catch {
      return { text: '', binary: true }
    }
  }
  // a cut can end inside a multi-byte character: drop up to three trailing bytes before calling it binary
  for (let k = 0; k <= 3 && k < input.length; k++) {
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(input.subarray(0, input.length - k)), binary: false }
    } catch {
      /* try a shorter tail */
    }
  }
  return { text: '', binary: true }
}

/** decode a file response for the viewer; throws ViewerError with words for the person */
export async function decodeViewerResponse(r: Response, source: ViewerSource, kind = viewKindOf(source.name), limit = VIEWER_TEXT_LIMIT): Promise<ViewerLoad> {
  if (!r.ok) throw new ViewerError(await responseError(r))
  if (kind === 'pdf' || kind === 'html') {
    const bytes = await r.arrayBuffer()
    if (!bytes.byteLength) throw new ViewerError('This file is empty.')
    // give the frame the type it renders by name, whatever the server guessed
    const blob = new Blob([bytes], { type: kind === 'pdf' ? 'application/pdf' : 'text/html' })
    return { sort: 'blob', blob, size: bytes.byteLength }
  }
  const { bytes, cut, total } = await readBytes(r, limit)
  const decoded = decodeText(bytes, cut)
  if (decoded.binary) return { sort: 'text', text: '', cut, binary: true, size: total ?? source.size ?? bytes.length }
  return { sort: 'text', text: decoded.text, cut, binary: false, size: total ?? source.size }
}

/** fetch and decode one file for the viewer; throws ViewerError with words for the person */
export async function loadViewerFile(source: ViewerSource, kind = viewKindOf(source.name), limit = VIEWER_TEXT_LIMIT): Promise<ViewerLoad> {
  return decodeViewerResponse(await fetchSource(source), source, kind, limit)
}

/** turn a successful response into the file Share / Save hands the device; an error response never becomes a file */
export async function fileFromResponse(r: Response, source: ViewerSource): Promise<File> {
  if (!r.ok) throw new ViewerError(await responseError(r))
  const blob = await r.blob()
  return new File([blob], source.name, { type: mimeOf(source.name, blob.type) })
}

/** fetch the file for Share / Save; an error response never becomes a file on the device */
export async function fileForSave(source: ViewerSource): Promise<File> {
  return fileFromResponse(await fetchSource(source), source)
}

/** save or share a file from the app's viewer/link, never opening a raw file page in an installed PWA */
async function shareOrSave(file: File): Promise<void> {
  const res = await saveFiles([file])
  if (res === 'blocked') throw new ViewerError(BLOCKED_SAVE)
}

type ViewerState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; text?: string; cut?: boolean; binary?: boolean; objectUrl?: string; size?: number }

export interface FileViewerProps {
  source: ViewerSource
  close: () => void
}

/** One file over the whole screen: the app's viewer for chat attachments and the Files pane. */
export function FileViewer({ source, close }: FileViewerProps) {
  const kind = viewKindOf(source.name)
  const immediate = kind === 'image' || kind === 'video' || kind === 'other'
  const [state, setState] = useState<ViewerState>(() => (immediate ? { phase: 'ready' } : { phase: 'loading' }))
  const [mediaError, setMediaError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const [tries, setTries] = useState(0)
  const { kind: tileKind, label } = tileOf(source.name)

  useEffect(() => {
    setMediaError('')
    setSaveError('')
    if (kind === 'image' || kind === 'video' || kind === 'other') {
      setState({ phase: 'ready' })
      return
    }
    let live = true
    let objectUrl = ''
    setState({ phase: 'loading' })
    void loadViewerFile(source, kind).then(
      (r) => {
        if (!live) return
        if (r.sort === 'blob') {
          objectUrl = URL.createObjectURL(r.blob)
          setState({ phase: 'ready', objectUrl, size: r.size })
        } else if (r.binary) setState({ phase: 'ready', binary: true, size: r.size })
        else setState({ phase: 'ready', text: r.text, cut: r.cut, size: r.size })
      },
      (err) => {
        if (live) setState({ phase: 'error', message: errorWords(err) })
      },
    )
    return () => {
      live = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [source.url, source.name, source.headers, kind, tries])

  const save = async () => {
    if (saving) return
    setSaveError('')
    setSaving(true)
    try {
      await shareOrSave(await fileForSave(source))
    } catch (err) {
      setSaveError(`Couldn't save or share this file. ${errorWords(err)}`)
    } finally {
      setSaving(false)
    }
  }

  const failure = state.phase === 'error' ? state.message : mediaError
  const canSave = state.phase === 'ready' && !mediaError && !!source.url
  const sizeText = state.phase === 'ready' && state.size !== undefined ? sizeWords(state.size) : source.size !== undefined ? sizeWords(source.size) : ''

  const card = (body: ReactNode) => (
    <div className="fv-main fv-center">
      <div className="fv-card">{body}</div>
    </div>
  )

  const fileCard = (message: string, extra?: string) =>
    card(
      <>
        <span className="ftl big" aria-hidden="true">
          <I n="doc" c="s22" />
          <b>{label}</b>
        </span>
        <b className="lfn">{source.name}</b>
        <span className="lsub">{[tileKind === 'file' ? `${label} file` : label, sizeText, extra].filter(Boolean).join(' · ')}</span>
        <p className="fv-msg">{message}</p>
      </>,
    )

  let body: ReactNode
  if (failure) {
    body = card(
      <>
        <span className="ftl big" aria-hidden="true">
          <I n="doc" c="s22" />
          <b>{label}</b>
        </span>
        <b className="lfn">{source.name}</b>
        <p className="fv-msg fv-problem" role="alert">
          {failure}
        </p>
        {kind !== 'other' && (
          <Btn small onClick={() => setTries((t) => t + 1)}>
            Try again
          </Btn>
        )}
      </>,
    )
  } else if (state.phase === 'loading') {
    body = card(
      <div className="fv-wait" role="status">
        <I n="working" c="s20" />
        <span>Opening…</span>
      </div>,
    )
  } else if (state.phase !== 'ready') {
    body = null
  } else if (kind === 'image') {
    body = (
      <div className="fv-main fv-center">
        <img key={tries} className="fv-img" src={source.url} alt={source.alt || source.name} onError={() => setMediaError("This picture couldn't be shown. It may have been moved or deleted.")} />
      </div>
    )
  } else if (kind === 'video') {
    body = (
      <div className="fv-main fv-center">
        <video key={tries} className="fv-video" src={source.url} controls playsInline preload="metadata" onError={() => setMediaError("This video couldn't be played. It may have been moved or deleted.")} />
      </div>
    )
  } else if (kind === 'other') {
    body = fileCard("This file can't be shown here. Use Share / Save to keep a copy.")
  } else if (state.binary) {
    body = fileCard("This file can't be shown here because it isn't text. Use Share / Save to keep a copy.")
  } else if (kind === 'pdf' || kind === 'html') {
    body = (
      <div className="fv-main fv-frame-wrap">
        {/* Chromium won't run its built-in PDF viewer inside a sandboxed frame, so only HTML (which can run code) is
            locked down with sandbox="" */}
        <iframe
          className="fv-frame"
          title={source.name}
          src={state.objectUrl}
          sandbox={kind === 'html' ? '' : undefined}
          referrerPolicy={kind === 'html' ? 'no-referrer' : undefined}
        />
      </div>
    )
  } else if (kind === 'markdown') {
    body = (
      <div className="fv-main fv-doc-wrap">
        {state.cut && (
          <div className="fv-note">Only the first 400 KB{sizeText ? ` of ${sizeText}` : ''} is shown. Use Share / Save for the rest.</div>
        )}
        {state.text ? (
          <div className="fv-scroll fv-md">
            <Markdown text={state.text} />
          </div>
        ) : (
          card(<p className="fv-msg">This file is empty.</p>)
        )}
      </div>
    )
  } else {
    body = (
      <div className="fv-main fv-doc-wrap">
        {state.cut && (
          <div className="fv-note">Only the first 400 KB{sizeText ? ` of ${sizeText}` : ''} is shown. Use Share / Save for the rest.</div>
        )}
        {state.text ? (
          <div className="fv-scroll">
            <pre className="fv-text">{state.text}</pre>
          </div>
        ) : (
          card(<p className="fv-msg">This file is empty.</p>)
        )}
      </div>
    )
  }

  return (
    <>
      <div className="lbar">
        <span className="lname">{source.name}</span>
        <IB icon="x" label="Close" onClick={close} data-autofocus="" />
        <Btn className="fv-save" aria-label="Share / Save" disabled={saving || !canSave} aria-busy={saving || undefined} onClick={() => void save()}>
          <I n="share" c="s16" />
          <span>{saving ? 'Saving…' : 'Share / Save'}</span>
        </Btn>
      </div>
      <div className={cx('lbody', 'fv-body', `fv-kind-${kind}`)}>
        <div className="fv-shell">
          {saveError && (
            <div className="fv-alert" role="alert">
              <I n="warn" c="s16" />
              <span>{saveError}</span>
            </div>
          )}
          {body}
        </div>
      </div>
    </>
  )
}

/** open a file in the app's viewer modal */
export function openFileViewer(source: ViewerSource) {
  openDialog((close) => <FileViewer source={source} close={close} />, { view: true, label: source.name })
}

/** a link to one of the app's served files: save through the share sheet/browser, or view in the in-app modal */
export async function openOrSaveAppFile(link: AppFileLink): Promise<void> {
  if (!link.download) {
    openFileViewer({ name: link.name, url: link.href, headers: { 'x-shepherdr': '1' } })
    return
  }
  try {
    const file = await fileForSave({ name: link.name, url: link.href, headers: { 'x-shepherdr': '1' } })
    const res = await saveFiles([file])
    if (res === 'blocked') notice(BLOCKED_SAVE, { tone: 'error' })
  } catch (err) {
    notice(errorWords(err), { tone: 'error' })
  }
}

/** the preview of one attachment */
export function openPreview(chat: string, f: { name: string; path?: string; id?: string; alt?: string }) {
  const { full, size } = sourcesOf(chat, f)
  openFileViewer({ name: f.name, url: full, headers: { 'x-shepherdr': '1' }, size, alt: f.alt })
}

/** what a square tile shows: the picture, a video's first frame, or the file's kind and a short name */
function Face({ name, src }: { name: string; src: string }) {
  const { kind, label } = tileOf(name)
  if (kind === 'image' && src) return <img src={src} alt="" draggable={false} />
  if (kind === 'video' && src) return <video src={src} muted playsInline preload="metadata" />
  return (
    <span className="ftl">
      <b>{label}</b>
      <span>{shortName(name, 10)}</span>
    </span>
  )
}

/** a file in the message box: its thumbnail opens the preview (or, when its upload failed, tries again) */
export function BoxThumb({ chat, f, onRetry, onRemove }: { chat: string; f: { name: string; path?: string; id?: string; failed?: string }; onRetry: () => void; onRemove: () => void }) {
  const { small } = sourcesOf(chat, f)
  const up = !f.path && !f.failed
  const state = f.failed ? `. Not added: ${f.failed}. Try again` : up ? '. Adding' : ''
  return (
    <div className={cx('ath', f.failed && 'bad')}>
      <button type="button" className="atb" aria-label={`${f.name}${state || '. Preview'}`} onClick={f.failed ? onRetry : () => openPreview(chat, f)}>
        <Face name={f.name} src={small} />
        {up && (
          <span className="ast">
            <I n="working" c="s20" />
          </span>
        )}
        {f.failed && (
          <span className="ast bad">
            <I n="reload" c="s16" />
            <span>Failed</span>
          </span>
        )}
      </button>
      <button type="button" className="arm" aria-label={`Remove ${f.name}`} onClick={onRemove}>
        <span>
          <I n="x" c="s16" />
        </span>
      </button>
    </div>
  )
}

/** a file in a message, as a square tile; a tap opens its preview */
export function SentThumb({ chat, f }: { chat: string; f: { name: string; path: string; id?: string; alt?: string } }) {
  const { small } = sourcesOf(chat, f)
  return (
    <button type="button" className="ath atb" aria-label={`${f.alt || f.name}${f.path ? '' : '. Adding'}. Preview`} onClick={() => openPreview(chat, f)}>
      <Face name={f.name} src={small} />
      {!f.path && (
        <span className="ast">
          <I n="working" c="s20" />
        </span>
      )}
    </button>
  )
}
