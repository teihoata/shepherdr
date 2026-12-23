import { expect, test } from 'bun:test'
import { snapshot } from '../../demo/data.ts'
import { secretFromBox, secretScope } from './secret.ts'

// Phase 2 S2: Give a secret in the message box's + menu is scoped to the current space (Everywhere for Everything),
// opens the masked secret dialog, and tells that chat's agent by name only when saved.

const snap = snapshot()
const shop = snap.places.find((p) => p.id === 'p:mac-mini:shop')!

test('a secret given in a space chat is kept for that space and tells that chat', () => {
  expect(secretScope(snap, shop.id)).toBe(shop.id)
  expect(secretFromBox(snap, shop.id, shop.chat)).toEqual({
    level: shop.id,
    opts: { card: { chat: shop.chat, tell: true } },
  })
})

test('a secret given in Everything is kept for Everywhere and tells its chat', () => {
  expect(secretScope(snap, snap.everything!)).toBe('all')
  expect(secretFromBox(snap, snap.everything!, 'p:mac-mini:~')).toEqual({
    level: 'all',
    opts: { card: { chat: 'p:mac-mini:~', tell: true } },
  })
})

test('the + menu opens the masked secret dialog through secretFromBox', async () => {
  const src = await Bun.file(new URL('./client.tsx', import.meta.url)).text()
  expect(src).toContain('const { level, opts } = secretFromBox(snap, thread.place, key)')
  expect(src).toContain('secretDialog(snap, level, undefined, level, opts)')
})
