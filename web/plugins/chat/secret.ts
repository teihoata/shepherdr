// The message box's + menu can give a secret: it is kept for the chat's space (Everywhere for Everything), and the
// chat's agent hears it's kept by name only; the value never enters the chat.
import type { Snapshot } from '@shared/types.ts'
import { isEverything } from '@shared/view.ts'

export const secretScope = (snap: Snapshot, place: string) => (isEverything(snap, place) ? 'all' : place)

export const secretFromBox = (snap: Snapshot, place: string, chat: string) => {
  const level = secretScope(snap, place)
  return { level, opts: { card: { chat, tell: true } } as const }
}
