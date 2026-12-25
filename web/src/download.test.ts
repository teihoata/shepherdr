import { expect, test } from 'bun:test'
import { BLOCKED_SAVE, canShareFiles, currentEnv, deliveryFor, isIos, isStandalone, saveFiles, type SaveEnv } from './download.ts'

// SHEP-31: in an installed PWA a file must never replace the app with an unclosable raw blob/file page. The share
// sheet hands the device a real file; on a normal browser or installed Android app a download is safe; an installed
// iOS app with no file sharing refuses cleanly instead of navigating away.

function fakeEnv(nav: SaveEnv['navigator'], extra: Partial<SaveEnv> = {}) {
  const clicks: { href: string; download: string }[] = []
  const revoked: string[] = []
  const timers: (() => void)[] = []
  const doc = {
    createElement: () => {
      const a: any = { style: {}, href: '', download: '', rel: '', click() { clicks.push({ href: a.href, download: a.download }) }, remove() {} }
      return a
    },
    body: { append() {} },
  }
  const env: SaveEnv = {
    navigator: nav,
    document: doc as any,
    url: { createObjectURL: (f: Blob) => `blob:${(f as File).name ?? 'file'}`, revokeObjectURL: (u: string) => revoked.push(u) },
    later: (fn) => timers.push(fn),
    ...extra,
  }
  return { env, clicks, revoked, timers }
}

const iphone = (more: Partial<NonNullable<SaveEnv['navigator']>> = {}) => ({
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
  platform: 'iPhone',
  maxTouchPoints: 5,
  ...more,
})
const android = (more: Partial<NonNullable<SaveEnv['navigator']>> = {}) => ({
  userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36',
  platform: 'Linux armv8l',
  maxTouchPoints: 5,
  ...more,
})
const standalone = () => ({ standalone: true })
const desktop = (more: Partial<NonNullable<SaveEnv['navigator']>> = {}) => ({
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
  platform: 'Linux x86_64',
  maxTouchPoints: 0,
  ...more,
})
const file = (name = 'report.pdf') => new File(['hello'], name, { type: 'application/pdf' })

test('iPhone/iPad and installed modes are recognised; desktop is neither', () => {
  expect(isIos({ navigator: iphone() })).toBe(true)
  expect(isIos({ navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 } })).toBe(true)
  expect(isIos({ navigator: desktop() })).toBe(false)
  const mm = (matches: boolean) => ({ matchMedia: () => ({ matches }) })
  expect(isStandalone({ navigator: iphone(), ...mm(true) })).toBe(true)
  expect(isStandalone({ navigator: iphone(standalone()) })).toBe(true)
  expect(isStandalone({ navigator: iphone(), ...mm(false) })).toBe(false)
})

test('in an installed iOS app, files go through the share sheet when the device can share them', async () => {
  const shared: ShareData[] = []
  const { env, clicks, timers } = fakeEnv(iphone({ share: async (d) => void shared.push(d), canShare: () => true }), { matchMedia: () => ({ matches: true }) })
  expect(deliveryFor([file()], env)).toBe('share')
  expect(await saveFiles([file()], env)).toBe('shared')
  expect(shared).toHaveLength(1)
  expect(shared[0]!.files?.[0]?.name).toBe('report.pdf')
  expect(shared[0]!.title).toBe('report.pdf')
  expect(clicks).toEqual([])
  expect(timers).toEqual([])
})

test('an installed iPhone/iPad app that cannot share files refuses instead of navigating to the raw file', async () => {
  const { env, clicks, timers } = fakeEnv(iphone(), { matchMedia: () => ({ matches: true }) })
  expect(canShareFiles([file()], env)).toBe(false)
  expect(deliveryFor([file()], env)).toBe('blocked')
  expect(await saveFiles([file()], env)).toBe('blocked')
  expect(clicks).toEqual([])
  expect(timers).toEqual([])
  expect(BLOCKED_SAVE).toContain('Open Shepherdr in your browser')
  // canShare says no to files (some browsers only share text/links)
  const noFiles = fakeEnv(iphone({ share: async () => {}, canShare: () => false }), { matchMedia: () => ({ matches: true }) })
  expect(deliveryFor([file()], noFiles.env)).toBe('blocked')
  expect(await saveFiles([file()], noFiles.env)).toBe('blocked')
  expect(noFiles.clicks).toEqual([])
})

test('a share sheet that fails in an installed iOS app does not fall through to a navigation; Cancel is no error', async () => {
  const aborted = new DOMException('cancelled', 'AbortError')
  const cancelled = fakeEnv(iphone({ share: async () => { throw aborted }, canShare: () => true }), { matchMedia: () => ({ matches: true }) })
  expect(await saveFiles([file()], cancelled.env)).toBe('cancelled')
  expect(cancelled.clicks).toEqual([])
  const broken = fakeEnv(iphone({ share: async () => { throw new Error('not allowed') }, canShare: () => true }), { matchMedia: () => ({ matches: true }) })
  expect(await saveFiles([file()], broken.env)).toBe('blocked')
  expect(broken.clicks).toEqual([])
})

test('a normal browser and an installed Android app download through an anchor with the file name', async () => {
  for (const [nav, mm] of [[desktop(), false], [android(), true], [iphone(), false]] as const) {
    const { env, clicks, revoked, timers } = fakeEnv(nav, { matchMedia: () => ({ matches: mm }) })
    expect(deliveryFor([file('final report.pdf')], env)).toBe('download')
    expect(await saveFiles([file('final report.pdf')], env)).toBe('downloaded')
    expect(clicks).toEqual([{ href: 'blob:final report.pdf', download: 'final report.pdf' }])
    expect(timers).toHaveLength(1)
    timers[0]!()
    expect(revoked).toEqual(['blob:final report.pdf'])
  }
})

test('the share sheet is used on a phone in a browser too, and a failed share falls back to a download there', async () => {
  const shared: ShareData[] = []
  const ok = fakeEnv(android({ share: async (d) => void shared.push(d), canShare: () => true }))
  expect(await saveFiles([file()], ok.env)).toBe('shared')
  expect(shared).toHaveLength(1)
  expect(ok.clicks).toEqual([])
  const fallback = fakeEnv(desktop({ share: async () => { throw new Error('no share sheet') }, canShare: () => true }))
  expect(await saveFiles([file()], fallback.env)).toBe('downloaded')
  expect(fallback.clicks).toHaveLength(1)
})

test('several files can go in one share; with no files there is nothing to navigate to', async () => {
  const shared: ShareData[] = []
  const multi = fakeEnv(iphone({ share: async (d) => void shared.push(d), canShare: (d) => (d?.files?.length ?? 0) > 1 }), { matchMedia: () => ({ matches: true }) })
  expect(await saveFiles([file('a.txt'), file('b.txt')], multi.env)).toBe('shared')
  expect(shared[0]!.files).toHaveLength(2)
  expect(deliveryFor([file('a.txt'), file('b.txt')], multi.env)).toBe('share')
  // one file at a time: canShare says no to the pair in an installed iOS app, so refuse rather than trap
  const single = fakeEnv(iphone({ share: async () => {}, canShare: (d) => (d?.files?.length ?? 0) === 1 }), { matchMedia: () => ({ matches: true }) })
  expect(deliveryFor([file('a.txt'), file('b.txt')], single.env)).toBe('blocked')
  const none = fakeEnv(desktop())
  expect(await saveFiles([], none.env)).toBe('downloaded')
  expect(none.clicks).toEqual([])
  expect(currentEnv().later).toBeTypeOf('function')
})
