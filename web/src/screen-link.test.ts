import { afterEach, expect, test } from 'bun:test'
import type { Snapshot } from '@shared/types.ts'
import { getState, openLink, setUI } from './kernel.ts'

Object.assign(globalThis, { location: { href: 'https://box.example.test/shepherdr/' } })

const snap = {
  name: '', host: 'mini', user: '', everything: 'home',
  places: [{ id: 'home', name: 'home', machine: 'mini', level: 0, status: 'idle', chat: 'home' }, { id: 'sp1', name: 'shop', machine: 'mini', level: 0, status: 'idle', chat: 'sp1' }],
  tasks: [{ id: 'HERD-5', name: 'Fix login', place: 'sp1', status: 'need', state: 'need', on: 'mini', created: '', age: '', agent: { chat: 'HERD-5/worker' } }],
  screens: {}, machines: [], automations: {}, artifacts: [], asks: {}, needs: [], settings: [],
} as unknown as Snapshot

afterEach(() => {
  Object.assign(getState(), { snap })
  setUI({ at: 'sp1', pane: null, task: null, max: null, art: null, scr: null, scrFull: false, chatLink: null, jump: null })
})

test("a Needs your hands link opens its thread's Screen full screen, already driving", () => {
  setUI({ at: 'home', pane: null, task: null, scr: null, scrFull: false })
  openLink('./?place=sp1&task=HERD-5&pane=screen&screen=task%3AHERD-5&full=1&take=1')
  expect(getState().ui).toMatchObject({
    at: 'sp1', pane: 'screen', task: 'HERD-5',
    scr: { key: 'task:HERD-5', src: 'b', drive: true }, scrFull: true, chatLink: null,
  })
})

test('a Screen link keeps its chosen source for the same Screen, and an ordinary link leaves full screen', () => {
  setUI({ at: 'sp1', pane: 'screen', scr: { key: 'task:HERD-5', src: 'd', drive: false } })
  openLink('./?place=sp1&task=HERD-5&pane=screen&screen=task%3AHERD-5')
  expect(getState().ui).toMatchObject({ pane: 'screen', scr: { key: 'task:HERD-5', src: 'd', drive: false }, scrFull: false })
  setUI({ at: 'sp1', pane: 'screen', scr: { key: 'task:HERD-5', src: 'b', drive: true }, scrFull: true })
  openLink('./?place=sp1&task=HERD-5')
  expect(getState().ui).toMatchObject({ pane: 'tasks', task: 'HERD-5', scrFull: false })
})
