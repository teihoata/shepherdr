import { expect, test } from 'bun:test'
import { getState, setUI } from '@client/kernel.ts'
import { screenButton, screenKey } from './menu.ts'
import { openScreen, sourceOf } from './open.ts'

const snap = {
  host: 'mini', places: [], tasks: [], machines: [],
  screens: {
    'chat:shop': { b: { url: 'http://localhost:3000' } },
    'task:T-1': { d: { of: 'mini', own: true }, active: true },
    'task:T-2': { hands: { what: 'Sign in' } },
    'task:T-3': { b: { url: 'https://shop.example' }, d: { of: 'mini', own: false } },
  },
} as never
const ui = { pane: null, scr: null } as { pane: string | null; scr: { key: string; src: 'b' | 'd'; drive: boolean } | null }

test('the header Screen button shows only while its agent has a browser or desktop open', () => {
  expect(screenButton(snap, ui, screenKey('shop'))).toEqual({ key: 'chat:shop', on: false })
  expect(screenButton(snap, ui, screenKey('shop', 'T-1'))).toEqual({ key: 'task:T-1', on: false })
  // hands with no browser or desktop open yet, or no screen entry at all: no button
  expect(screenButton(snap, ui, 'task:T-2')).toBeNull()
  expect(screenButton(snap, ui, 'task:NOPE')).toBeNull()
  expect(screenButton(snap, ui, 'task:T-3')).toEqual({ key: 'task:T-3', on: false })
  // checked while that Screen is the open pane
  expect(screenButton(snap, { pane: 'screen', scr: { key: 'chat:shop', src: 'b', drive: true } }, 'chat:shop')).toEqual({ key: 'chat:shop', on: true })
})

test('opening a Screen picks the source its agent has open, and can open driving', () => {
  expect(sourceOf(snap, 'chat:shop')).toBe('b')
  expect(sourceOf(snap, 'task:T-1')).toBe('d')
  expect(sourceOf(snap, 'task:T-3', 'd')).toBe('d')
  expect(sourceOf(snap, 'task:T-3', 'b')).toBe('b')
  const state = getState()
  const was = { snap: state.snap, ui: state.ui }
  try {
    Object.assign(state, { snap })
    openScreen('task:T-1')
    expect(getState().ui).toMatchObject({ pane: 'screen', task: 'T-1', scr: { key: 'task:T-1', src: 'd', drive: false } })
    openScreen('chat:shop', true)
    expect(getState().ui).toMatchObject({ pane: 'screen', task: null, scr: { key: 'chat:shop', src: 'b', drive: true } })
  } finally {
    Object.assign(state, was)
  }
})
