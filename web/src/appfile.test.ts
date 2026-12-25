import { expect, test } from 'bun:test'
import { appFileLink, followAppFile, setAppFileHandler } from './appfile.ts'

// SHEP-31: links to the app's own served files are recognised so they open the viewer or save through the share
// sheet, never navigating the page (or an installed PWA) onto a raw file page.

const HERE = 'https://box.example.ts.net/shepherdr/?place=p1'
const base = 'https://box.example.ts.net/shepherdr/'

test('chat attachments, Files downloads and artifact files are recognised with their names', () => {
  expect(appFileLink('/shepherdr/api/file?chat=p%3A1&path=%2Fhome%2Fsam%2Fa%20b.pdf', HERE)).toEqual({
    href: `${base}api/file?chat=p%3A1&path=%2Fhome%2Fsam%2Fa%20b.pdf`,
    name: 'a b.pdf',
    download: false,
    kind: 'file',
  })
  expect(appFileLink('api/file?chat=p:1&path=/tmp/notes.md&download=1', HERE)?.download).toBe(true)
  expect(appFileLink('/shepherdr/api/files?space=p&what=file&path=docs%2Freport.pdf', HERE)).toMatchObject({ name: 'report.pdf', download: false, kind: 'files' })
  expect(appFileLink('/shepherdr/api/files?space=p&what=file&path=docs%2Freport.pdf&download=1', HERE)?.download).toBe(true)
  expect(appFileLink('/shepherdr/api/files?space=p&what=zip&path=docs', HERE)).toEqual({
    href: `${base}api/files?space=p&what=zip&path=docs`,
    name: 'docs.zip',
    download: true,
    kind: 'files',
  })
  const artifact = '/shepherdr/api/artifacts/plan-1a2b/v/2/k/abcdefghijklmnopqrstuvwx/page/report%20final.pdf'
  expect(appFileLink(artifact, HERE)).toMatchObject({ name: 'report final.pdf', download: false, kind: 'artifact' })
  expect(appFileLink(`${artifact}?download=1`, HERE)?.download).toBe(true)
  expect(appFileLink('/shepherdr/api/artifacts/plan-1a2b/page/sub/?v=2', HERE)).toMatchObject({ name: 'index.html', kind: 'artifact' })
})

test('other addresses are not app file links', () => {
  for (const no of [
    '/shepherdr/?artifact=a1',
    '/shepherdr/api/state',
    '/shepherdr/api/files/x.png',
    '/shepherdr/api/files?space=p&what=read&path=x',
    '/shepherdr/api/artifacts/plan-1a2b/thumb?v=2',
    'https://elsewhere.test/shepherdr/api/file?path=x',
    'blob:https://box.example.ts.net/abc',
    'javascript:alert(1)',
    '',
  ])
    expect(appFileLink(no, HERE)).toBeNull()
  // an absolute URL without a page to compare is not trusted; a relative one still resolves
  expect(appFileLink('https://box.example.ts.net/shepherdr/api/file?path=x')).toBeNull()
  expect(appFileLink('api/file?path=/x/notes.md')?.name).toBe('notes.md')
})

test('the chat plugin can register the safe open/save handler', async () => {
  const got: unknown[] = []
  setAppFileHandler((link) => void got.push(link))
  const link = appFileLink('/shepherdr/api/file?chat=p:1&path=/x/notes.md', HERE)!
  await followAppFile(link)
  expect(got).toEqual([link])
  setAppFileHandler(null)
  await followAppFile(link)
  expect(got).toHaveLength(1)
})
