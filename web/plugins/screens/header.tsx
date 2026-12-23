// The thread header's Screen button: shown only while its agent has a browser or desktop open. It opens the same
// Screen as the menu row, and a second tap closes it back to the chat or the task.
import { setUI, useSnap, useUI, type Thread } from '@client/kernel.ts'
import { IB } from '@client/ui.tsx'
import { screenButton, screenKey } from './menu.ts'
import { openScreen } from './open.ts'

export function ScreenButton({ thread }: { thread: Thread }) {
  const snap = useSnap()
  const ui = useUI()
  const spec = screenButton(snap, ui, screenKey(thread.place, thread.task?.id))
  if (!spec) return null
  return <IB icon="screen" label="Screen" pressed={spec.on} onClick={() => (spec.on ? setUI(spec.key.startsWith('task:') ? { pane: 'tasks' } : { pane: null }) : openScreen(spec.key))} />
}
