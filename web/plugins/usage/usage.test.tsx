import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { usageTyped } from '../chat/slash.tsx'
import { leftPct, Numbers, quotaTone, Quotas, resetText, short } from './client.tsx'
import type { ProviderQuota } from '../../shared/usage.ts'

test('token counts are short', () => {
  expect([0, 950, 1000, 12_345, 999_960, 4_100_000, 1_234_000_000].map(short)).toEqual(['0', '950', '1K', '12.3K', '1M', '4.1M', '1.2B'])
})

test('remaining quota text and tones use the low-quota thresholds', () => {
  expect([0, 0.4, 1, 20, 72, 100].map(leftPct)).toEqual(['0% left', '<1% left', '1% left', '20% left', '72% left', '100% left'])
  expect([0, 5, 5.1, 20, 20.1, 72].map(quotaTone)).toEqual(['crit', 'crit', 'warn', 'warn', '', ''])
  const now = Date.parse('2026-12-25T12:00:00Z')
  expect(resetText(now + (2 * 60 + 14) * 60_000, now)).toBe('resets in 2h 14m')
  expect(resetText(now + 14 * 60_000, now)).toBe('resets in 14m')
  expect(resetText(now + 45_000, now)).toBe('resets in 45s')
  expect(resetText(now + 2 * 3_600_000, now)).toBe('resets in 2h')
  expect(resetText(now + (3 * 24 + 4) * 3_600_000, now)).toBe('resets in 3d 4h')
  expect(resetText(now - 1_000, now)).toBe('resets now')
})

test('quota remaining shows % left, reset countdowns and warning/critical meters; unavailable rows explain why', () => {
  const now = Date.parse('2026-12-25T12:00:00Z')
  const quotas: ProviderQuota[] = [
    { provider: 'claude', label: 'Claude Code', status: 'ok', windows: [
      { label: '5-hour', usedPct: 28, remainingPct: 72, resetsAt: now + (2 * 60 + 14) * 60_000 },
      { label: '7-day', usedPct: 84, remainingPct: 16, resetsAt: now + (3 * 24 + 4) * 3_600_000 },
    ] },
    { provider: 'opencode', label: 'OpenCode Go', status: 'ok', windows: [
      { label: 'Monthly', usedPct: 96, remainingPct: 4, resetsAt: now + 23 * 3_600_000, detail: 'Limit almost reached' },
    ] },
    { provider: 'gemini', label: 'Gemini / Antigravity', status: 'unavailable', windows: [], note: 'Sign in with Antigravity (`agy`).', dashboardUrl: 'https://example.test/usage' },
  ]
  const html = renderToStaticMarkup(<Quotas quotas={quotas} now={now} />)
  for (const s of ['Quota remaining', 'Claude Code', '72% left', 'resets in 2h 14m', '16% left', 'resets in 3d 4h', 'OpenCode Go', '4% left', 'Limit almost reached', 'Gemini / Antigravity', 'Sign in with Antigravity', 'Open dashboard', 'href="https://example.test/usage"']) expect(html).toContain(s)
  expect(html).toContain('qwin warn')
  expect(html).toContain('qwin crit')
  expect(html).toContain('qmeter crit')
  expect(html).toContain('--w:4%')
  expect(html).toContain('role="progressbar"')
  expect(html).toContain('aria-valuenow="4"')
  expect(html).toContain('aria-label="OpenCode Go Monthly remaining"')
  expect(renderToStaticMarkup(<Quotas quotas={[]} />)).toBe('')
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
