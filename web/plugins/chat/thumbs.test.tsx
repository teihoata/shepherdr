import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  decodeViewerResponse,
  errorWords,
  FileViewer,
  fileFromResponse,
  mimeOf,
  PIC,
  picBox,
  responseError,
  ViewerError,
  viewKindOf,
} from './thumbs.tsx'

// a sent picture's box is known before it draws, so nothing under it moves when it does
test('a sent picture keeps its box before it has loaded', () => {
  expect(picBox(4000, 3000)).toEqual({ width: PIC, maxWidth: '100%', height: 'auto', aspectRatio: '4000 / 3000' })
  expect(picBox(1000, 2000).width).toBe(PIC / 2)
  expect(picBox(100, 50).width).toBe(100)
})

test('the viewer knows each file by its name', () => {
  expect(viewKindOf('notes.md')).toBe('markdown')
  expect(viewKindOf('NOTES.MD')).toBe('markdown')
  expect(viewKindOf('README.markdown')).toBe('markdown')
  for (const name of ['notes.txt', 'app.log', 'quotes.csv', 'rows.tsv', 'data.json', 'patch.diff', 'script.py', 'styles.css'])
    expect(viewKindOf(name)).toBe('text')
  expect(viewKindOf('report.pdf')).toBe('pdf')
  expect(viewKindOf('page.html')).toBe('html')
  expect(viewKindOf('page.htm')).toBe('html')
  expect(viewKindOf('shot.PNG')).toBe('image')
  expect(viewKindOf('clip.webm')).toBe('video')
  expect(viewKindOf('archive.zip')).toBe('other')
  expect(mimeOf('report.pdf')).toBe('application/pdf')
  expect(mimeOf('page.html')).toBe('text/html')
  expect(mimeOf('notes.md')).toBe('text/markdown')
  expect(mimeOf('quotes.csv')).toBe('text/plain; charset=utf-8')
})

test('a failed file becomes readable words, never a JSON blob or an HTML error page', async () => {
  expect(await responseError(Response.json({ error: 'not found' }, { status: 404 }))).toBe("This file isn't there any more.")
  expect(await responseError(Response.json({ error: "It isn't there any more." }, { status: 404 }))).toBe("It isn't there any more.")
  expect(await responseError(Response.json({ error: 'Files is off in Settings › Plugins.' }, { status: 404 }))).toBe('Files is off in Settings › Plugins.')
  expect(await responseError(new Response('<!doctype html><h1>Bad gateway</h1>', { status: 502, headers: { 'content-type': 'text/html' } }))).toBe("Shepherdr couldn't open this file just now. Try again.")
  expect(await responseError(new Response('no', { status: 403 }))).toBe("You can't open this file.")
  expect(await responseError(new Response('', { status: 401 }))).toBe('You need to sign in again to open this file.')
  expect(errorWords(new ViewerError("This file isn't there any more."))).toBe("This file isn't there any more.")
  expect(errorWords(new TypeError('fetch failed'))).toBe("Shepherdr can't be reached.")
})

test('text, markdown, CSV and JSON are decoded as text; binary is recognized', async () => {
  const source = { name: 'notes.md', url: 'api/file?path=notes.md' }
  const text = await decodeViewerResponse(new Response('# Hello\n\n| a | b |\n|---|---|\n| 1 | 2 |\n'), source)
  expect(text).toEqual({ sort: 'text', text: '# Hello\n\n| a | b |\n|---|---|\n| 1 | 2 |\n', cut: false, binary: false, size: undefined })
  const csv = await decodeViewerResponse(new Response('supplier,price\nBrightpack,2.40\n'), { name: 'quotes.csv', url: 'x' })
  expect(csv.sort === 'text' && csv.text).toContain('Brightpack,2.40')
  const json = await decodeViewerResponse(new Response('{"ok":true}'), { name: 'data.json', url: 'x' })
  expect(json.sort === 'text' && json.text).toBe('{"ok":true}')
  const binary = await decodeViewerResponse(new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])), { name: 'notes.md', url: 'x' })
  expect(binary).toMatchObject({ sort: 'text', binary: true, text: '' })
  const badUtf8 = await decodeViewerResponse(new Response(new Uint8Array([0xff, 0xfe, 0xfd])), { name: 'notes.md', url: 'x' })
  expect(badUtf8).toMatchObject({ sort: 'text', binary: true })
})

test('a long text file is cut at the viewer limit and says so', async () => {
  const big = `${'a'.repeat(400_000)}tail`
  const cut = await decodeViewerResponse(new Response(big), { name: 'app.log', url: 'x', size: big.length }, 'text')
  expect(cut.sort).toBe('text')
  expect(cut.sort === 'text' && cut.cut).toBe(true)
  expect(cut.sort === 'text' && cut.text?.length).toBe(400_000)
  expect(cut.sort === 'text' && cut.size).toBe(big.length)
})

function visLen(s: string) {
  return new TextEncoder().encode(s).length
}

test('PDF and HTML become blobs with the type their frame needs; a failed fetch throws words', async () => {
  const pdf = await decodeViewerResponse(new Response('%PDF-1.4\nhello', { headers: { 'content-type': 'application/octet-stream' } }), { name: 'report.pdf', url: 'x' })
  expect(pdf.sort).toBe('blob')
  if (pdf.sort === 'blob') {
    expect(pdf.blob.type).toBe('application/pdf')
    expect(pdf.size).toBe(visLen('%PDF-1.4\nhello'))
  }
  const html = await decodeViewerResponse(new Response('<!doctype html><h1>Hi</h1>', { headers: { 'content-type': 'text/plain' } }), { name: 'page.html', url: 'x' })
  expect(html.sort).toBe('blob')
  if (html.sort === 'blob') expect(html.blob.type.startsWith('text/html')).toBe(true)
  await expect(decodeViewerResponse(Response.json({ error: 'not found' }, { status: 404 }), { name: 'missing.pdf', url: 'x' })).rejects.toThrow("This file isn't there any more.")
  await expect(decodeViewerResponse(new Response('', { status: 200 }), { name: 'empty.pdf', url: 'x' })).rejects.toThrow('This file is empty.')
})

test('Share / Save only ever gets a real file: a 404 is never turned into a download', async () => {
  const source = { name: 'report.pdf', url: 'api/files?what=file&path=report.pdf' }
  await expect(fileFromResponse(Response.json({ error: 'not found' }, { status: 404 }), source)).rejects.toThrow("This file isn't there any more.")
  await expect(fileFromResponse(new Response('<html>error</html>', { status: 500 }), source)).rejects.toThrow("Shepherdr couldn't open this file just now. Try again.")
  const file = await fileFromResponse(new Response('%PDF-1.4\nhello'), source)
  expect(file.name).toBe('report.pdf')
  expect(file.type).toBe('application/pdf')
  expect(await file.text()).toBe('%PDF-1.4\nhello')
})

test('a file the viewer cannot show says so, and Share / Save is the last button in the bar', () => {
  const html = renderToStaticMarkup(<FileViewer source={{ name: 'archive.zip', url: 'blob:archive' }} close={() => {}} />)
  expect(html).toContain('This file can&#x27;t be shown here')
  expect(html).toContain('Share / Save')
  expect(html.indexOf('aria-label="Close"')).toBeGreaterThan(-1)
  expect(html.indexOf('aria-label="Close"')).toBeLessThan(html.indexOf('aria-label="Share / Save"'))
  const save = html.indexOf('<button type="button" class="btn fv-save"')
  expect(save).toBeGreaterThan(-1)
  expect(html.lastIndexOf('<button')).toBe(save)
})
