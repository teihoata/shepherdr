// iPhone Safari offers "AutoFill Contact" over a text box it takes for a contact field, whatever autocomplete says.
// The chat box and the Feedback box each carry a label and the name "search", and keep what the app relies on. What
// Safari does with them only shows on a real iPhone.
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { feedbackDialog } from '@client/list.tsx'
import { closeAll, layersNow } from '@client/overlay.tsx'

/** the textarea drawn, and the words of the label tied to it */
function field(html: string) {
  const tag = html.match(/<textarea[^>]*>/)![0]
  const id = tag.match(/ id="([^"]+)"/)![1]
  return { tag, label: html.match(new RegExp(`<label class="vh" for="${id}">([^<]*)</label>`))?.[1] }
}

// the chat box needs a live store to draw, so its own code is read, as box.test.tsx does
test('the chat box is labelled and named so Safari offers no contact, and keeps its hint, draft key and Send key', async () => {
  const src = await Bun.file(new URL('./client.tsx', import.meta.url)).text()
  const tag = src.slice(src.indexOf('        <textarea\n'), src.indexOf('defaultValue={start.current}'))
  // the label is fixed words: a space's name, or a message on screen, can't turn the box into a contact field
  expect(src).toContain('<label className="vh" htmlFor={boxId}>Chat</label>')
  for (const kept of ['id={boxId}', 'name="search"', 'autoComplete="off"', '{...ment.box}', '{...(slash.list ? slash.box : {})}', 'data-box={key}', 'aria-label={hint}', 'placeholder={hint}', "enterKeyHint={adds ? 'enter' : 'send'}"])
    expect(tag).toContain(kept)
  // nothing that turns dictation, autocorrect or spelling off
  expect(tag).not.toMatch(/autoCorrect|spellCheck|inputMode/)
})

test('the Feedback box is labelled and named the same way', () => {
  feedbackDialog()
  const layer = layersNow().at(-1)!
  const html = renderToStaticMarkup(<>{layer.render(() => {})}</>)
  closeAll()
  const { tag, label } = field(html)
  expect(label).toBe('Feedback')
  expect(tag).toContain('name="search"')
  expect(tag).toMatch(/autocomplete="off"/i)
  expect(tag).toContain('aria-label="Your feedback"')
})
