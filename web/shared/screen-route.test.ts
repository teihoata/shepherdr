import { expect, test } from 'bun:test'
import { alertUrl } from './alerts.ts'
import { screenRoute } from './screen-route.ts'

test('a Screen link names its key and whether it opens full screen and driving', () => {
  const q = new URLSearchParams('place=sp1&task=HERD-5&pane=screen&screen=task%3AHERD-5&full=1&take=1')
  expect(screenRoute(q)).toEqual({ key: 'task:HERD-5', full: true, take: true })
  expect(screenRoute(new URLSearchParams('pane=screen&place=sp1'))).toEqual({ key: 'chat:sp1', full: false, take: false })
  expect(screenRoute(new URLSearchParams('pane=screen&task=T-1'))).toEqual({ key: 'task:T-1', full: false, take: false })
  expect(screenRoute(new URLSearchParams('screen=chat:sp2'))).toEqual({ key: 'chat:sp2', full: false, take: false })
  // anything else is no Screen link
  for (const bad of ['place=sp1', 'pane=screen', 'screen=oops', 'task=T-1']) expect(screenRoute(new URLSearchParams(bad))).toBeNull()
})

test('an alert URL carries the Screen route for Needs your hands', () => {
  const url = alertUrl({ place: 'sp1', task: 'HERD-5', screen: 'task:HERD-5', full: true, take: true })
  expect(url).toBe('./?place=sp1&task=HERD-5&pane=screen&screen=task%3AHERD-5&full=1&take=1')
  expect(screenRoute(new URLSearchParams(url.split('?')[1]))).toEqual({ key: 'task:HERD-5', full: true, take: true })
})
