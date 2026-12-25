import { expect, test } from 'bun:test'
import { onFrameSaid, ownFileOf, spotOf } from './client.tsx'

// A link to another site in an artifact took over its frame and left a dead grey panel. The page's link catcher tells
// the app instead; the panel and the full-screen view (one Page) open another site in a new tab and the app's own
// links in place, and know whether the frame still shows the artifact.

const HERE = 'https://box.example.ts.net/shepherdr/?artifact=research-1a2b'

function said(d: unknown) {
  const opened: string[] = [], tabs: string[] = [], files: unknown[] = []
  const r = onFrameSaid(d, HERE, (h) => opened.push(h), (h) => tabs.push(h), (f) => files.push(f))
  return { r, opened, tabs, ...(files.length ? { files } : {}) }
}

test("another site's link opens in a new tab; the artifact stays", () => {
  expect(said({ shepherdr: 'link', href: 'https://www.youtube.com/watch?v=abc' })).toEqual({ r: null, opened: [], tabs: ['https://www.youtube.com/watch?v=abc'] })
})

test("a link to another artifact, a task or a space opens in the app, with no reload", () => {
  expect(said({ shepherdr: 'link', href: 'https://box.example.ts.net/shepherdr/?artifact=plan-9z9z' })).toEqual({ r: null, opened: ['https://box.example.ts.net/shepherdr/?artifact=plan-9z9z'], tabs: [] })
  expect(said({ shepherdr: 'link', href: 'https://box.example.ts.net/shepherdr/?task=t1' }).opened).toHaveLength(1)
})

test('nothing but a web address opens, and what the frame says of itself is passed on', () => {
  expect(said({ shepherdr: 'link', href: 'javascript:alert(1)' })).toEqual({ r: null, opened: [], tabs: [] })
  expect(said({ shepherdr: 'link', href: 42 })).toEqual({ r: null, opened: [], tabs: [] })
  expect(said({ shepherdr: 'page' }).r).toBe('page')
  expect(said({ shepherdr: 'leave' }).r).toBeNull()
  expect(said({ shepherdr: 'inside' }).r).toBe('inside')
  expect(said({ shepherdr: 'answer', text: 'yes' }).r).toBeNull()
  expect(said(null).r).toBeNull()
  expect(said('page').r).toBeNull()
})

// SHEP-31: a link from an artifact to one of the app's served files opens the viewer or saves through the share sheet
test("a link to an app file opens/saves in the app instead of a new tab", () => {
  const download = said({ shepherdr: 'link', href: 'https://box.example.ts.net/shepherdr/api/files?space=p1&what=zip&path=docs' })
  expect(download.opened).toEqual([])
  expect(download.tabs).toEqual([])
  expect(download.files).toEqual([{ href: 'https://box.example.ts.net/shepherdr/api/files?space=p1&what=zip&path=docs', name: 'docs.zip', download: true, kind: 'files' }])
  const view = said({ shepherdr: 'link', href: 'https://box.example.ts.net/shepherdr/api/file?chat=p1&path=/tmp/report.pdf' })
  expect(view.files).toEqual([{ href: 'https://box.example.ts.net/shepherdr/api/file?chat=p1&path=/tmp/report.pdf', name: 'report.pdf', download: false, kind: 'file' }])
})

// Mark up (SHEP-464): the page's catcher says where a tap was, as fractions of the whole page; anything else is no pin.
test('a pin is only a spot the page said, kept inside the page', () => {
  expect(spotOf({ shepherdr: 'spot', x: 0.25, y: 0.5 })).toEqual({ x: 0.25, y: 0.5 })
  expect(spotOf({ shepherdr: 'spot', x: -1, y: 3 })).toEqual({ x: 0, y: 1 })
  expect(spotOf({ shepherdr: 'spot', x: '0.2', y: 0.5 })).toBeNull()
  expect(spotOf({ shepherdr: 'spot', x: Number.NaN, y: 0.5 })).toBeNull()
  expect(spotOf({ shepherdr: 'page' })).toBeNull()
  expect(spotOf(null)).toBeNull()
})

// An artifact page can ask the app to open or save one of its own files: only URLs under that artifact version's
// own page address, same origin, are accepted.
test("an artifact's own file can be opened or saved by the app, never another site or artifact", () => {
  const base = 'https://box.example.ts.net/shepherdr/api/artifacts/plan-1a2b/v/2/k/abcdefghijklmnopqrstuvwx/page/'
  expect(ownFileOf({ shepherdr: 'file', href: base + 'report.pdf', save: true }, HERE, 'plan-1a2b', 2)).toEqual({ href: base + 'report.pdf', save: true, name: 'report.pdf' })
  expect(ownFileOf({ shepherdr: 'file', href: base + 'report.pdf', save: true, name: 'Final report.pdf' }, HERE, 'plan-1a2b', 2)).toEqual({ href: base + 'report.pdf', save: true, name: 'Final report.pdf' })
  expect(ownFileOf({ shepherdr: 'file', href: base + 'clip.mp4', save: false }, HERE, 'plan-1a2b', 2)).toEqual({ href: base + 'clip.mp4', save: false, name: 'clip.mp4' })
  expect(ownFileOf({ shepherdr: 'file', href: base + 'clip.mp4' }, HERE, 'plan-1a2b', 2)?.save).toBe(false)
  expect(ownFileOf({ shepherdr: 'file', href: base + 'clip.mp4', save: true, name: '../../../x' }, HERE, 'plan-1a2b', 2)?.name).toBe('......x')
  for (const d of [{ shepherdr: 'file', href: 'https://elsewhere.test/x', save: true },
    { shepherdr: 'file', href: 'https://box.example.ts.net/shepherdr/api/artifacts/plan-1a2b/v/1/k/abcdefghijklmnopqrstuvwx/page/x', save: true },
    { shepherdr: 'file', href: 'https://box.example.ts.net/shepherdr/api/artifacts/other-0000/v/2/k/abcdefghijklmnopqrstuvwx/page/x', save: true },
    { shepherdr: 'link', href: base + 'x' }, null]) expect(ownFileOf(d, HERE, 'plan-1a2b', 2)).toBeNull()
})
