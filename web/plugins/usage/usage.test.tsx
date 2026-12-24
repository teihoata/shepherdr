import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { usageTyped } from '../chat/slash.tsx'
import { Numbers, short } from './client.tsx'

test('token counts are short', () => {
  expect([0, 950, 1000, 12_345, 999_960, 4_100_000, 1_234_000_000].map(short)).toEqual(['0', '950', '1K', '12.3K', '1M', '4.1M', '1.2B'])
})

test('a window shows its totals, models and spaces', () => {
  const t = { input: 1000, output: 2000, cacheWrite: 3000, cacheRead: 4000, total: 10_000, replies: 3 }
  const html = renderToStaticMarkup(<Numbers w={{ ...t, sessions: 2, models: [{ ...t, name: 'Opus 5.6' }], spaces: [{ ...t, name: 'shop' }], moreSpaces: 4 }} />)
  for (const s of ['Total tokens', '10K', 'Cache read', 'Opus 5.6', 'shop', '100%', 'And 4 more.']) expect(html).toContain(s)
})

test("the box opens the view for Claude Code's usage commands only, and before anything is sent", () => {
  expect([usageTyped('claude', '/usage'), usageTyped('claude', '/stats '), usageTyped('claude', '/usage now'), usageTyped('codex', '/usage')]).toEqual([true, true, false, false])
  const chat = readFileSync(new URL('../chat/client.tsx', import.meta.url), 'utf8')
  const go = chat.slice(chat.indexOf('const reallyGo'), chat.indexOf('const keepInstead'))
  expect(go.indexOf('openUsage()')).toBeGreaterThan(0)
  expect(go.indexOf('openUsage()')).toBeLessThan(go.indexOf('send(key, key, expandPicked'))
})
