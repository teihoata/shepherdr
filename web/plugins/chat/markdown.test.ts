import { expect, test } from 'bun:test'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Marked } from 'marked'
// its own copy of the rule: other tests replace markdown.tsx's module, but keep its real exports
const { rawHtmlAsText, serverPath, loopbackUrl, linkPlan, withLinks } = (await import('./markdown.tsx' + '?own')) as typeof import('./markdown.tsx')
const marked = new Marked({ gfm: true, breaks: false }).use(rawHtmlAsText)

// #1549: raw HTML in an agent's reply shows as typed and never styles the rest of the message
test('a placeholder in angle brackets stays text', () => {
  const html = marked.parse('Answer "yes <code>" when asked.\n\nThen a **second** paragraph.', { async: false }) as string
  expect(html).toContain('yes &lt;code&gt;')
  expect(html).not.toContain('<code>')
  expect(html).toContain('<strong>second</strong>')
})

test('a block of raw HTML stays text, a line break still breaks', () => {
  expect(marked.parse('<div onclick="x">hi</div>', { async: false })).toContain('&lt;div')
  expect(marked.parse('| a |\n|---|\n| one<br>two |', { async: false })).toContain('one<br>two')
})

test('markdown code is still code', () => {
  expect(marked.parse('run `<id>` now', { async: false })).toContain('<code>&lt;id&gt;</code>')
})

// F4: raw server paths and loopback links in chat markdown never leave the app or land on the app's index.html
test('server paths are recognised, app routes and web addresses are not', () => {
  expect(serverPath('/home/sam/shop/notes.md')).toBe('/home/sam/shop/notes.md')
  expect(serverPath('/Users/sam/notes.md')).toBe('/Users/sam/notes.md')
  expect(serverPath('~/shop/notes.md')).toBe('~/shop/notes.md')
  expect(serverPath('file:///home/sam/shop/notes.md')).toBe('/home/sam/shop/notes.md')
  expect(serverPath('file://localhost/home/sam/shop/notes.md')).toBe('/home/sam/shop/notes.md')
  expect(serverPath('/home/sam/shop/a%20b.md')).toBe('/home/sam/shop/a b.md')
  expect(serverPath('./notes.py')).toBe('./notes.py')
  expect(serverPath('../logs/run.log')).toBe('../logs/run.log')
  for (const no of ['/shepherdr/?artifact=a1', '/api/file?chat=p:1&path=/x', '/assets/app.js', '/', './', '../', '/?task=t1', '//example.com/x', 'https://example.com/home/a.md', '#task=t1', 'space:p1'])
    expect(serverPath(no)).toBeNull()
})

test('loopback links are routed through the service; https and other hosts are not', () => {
  for (const yes of ['http://127.0.0.1:4100/approvals/waiting?x=1#top', 'http://localhost:5173/', 'http://[::1]:8080/a'])
    expect(loopbackUrl(yes)).toBe(true)
  for (const no of ['https://127.0.0.1:4100/', 'http://10.0.0.5:4100/', 'http://example.com/', 'http://user:pw@127.0.0.1:4100/', 'http://127.0.0.1.evil.com/', 'file:///home/sam/x.md'])
    expect(loopbackUrl(no)).toBe(false)
})

test('link plans: named files open in the app, unnamed server paths render as text, loopback pages open through the service', () => {
  const named = new Set(['/home/sam/shop/notes.md', '/tmp/attached.pdf', '~/remote/plan.md'])
  expect(linkPlan('http://127.0.0.1:4100/approvals', named)).toEqual({ kind: 'page', url: 'http://127.0.0.1:4100/approvals' })
  expect(linkPlan('/home/sam/shop/notes.md', named)).toEqual({ kind: 'file', path: '/home/sam/shop/notes.md', name: 'notes.md' })
  expect(linkPlan('file:///home/sam/shop/notes.md', named)).toEqual({ kind: 'file', path: '/home/sam/shop/notes.md', name: 'notes.md' })
  expect(linkPlan('~/remote/plan.md', named)).toEqual({ kind: 'file', path: '~/remote/plan.md', name: 'plan.md' })
  expect(linkPlan('~/shop/notes.md', new Set(['/home/sam/shop/notes.md']))).toEqual({ kind: 'file', path: '/home/sam/shop/notes.md', name: 'notes.md' })
  expect(linkPlan('/home/sam/other.md', named)).toEqual({ kind: 'raw', path: '/home/sam/other.md' })
  expect(linkPlan('file:///etc/passwd', named)).toEqual({ kind: 'raw', path: '/etc/passwd' })
  expect(linkPlan('/shepherdr/?artifact=a1', named)).toEqual({ kind: 'other' })
  expect(linkPlan('https://example.com/x', named)).toEqual({ kind: 'other' })
})

test('loopback links in your own words never keep a raw href; external ones still open in a new tab', () => {
  const html = renderToStaticMarkup(createElement(Fragment, null, ...withLinks('see http://127.0.0.1:4100/x and https://example.com/y')))
  expect(html).toContain('class="lk"')
  expect(html).not.toContain('href="http://127.0.0.1:4100/x')
  expect(html).toContain('href="https://example.com/y"')
})
