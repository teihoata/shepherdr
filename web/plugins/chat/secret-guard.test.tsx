import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { snapshot } from '../../demo/data.ts'
import { closeAll, layersNow } from '../../src/overlay.tsx'
import { secretDialog } from '../../src/settings.tsx'
import { findSecret, guardSecret, keepSecret, type SecretHit } from './secret.ts'

// Phase 2 S3: before a pasted API key or secret is sent to a chat, offer to keep it as a secret instead; when kept,
// the raw value never reaches the chat log and only the kept-by-name notice goes to the chat's agent.

// Fake values are built from pieces so secret scanners don't flag the test file.
const j = (...p: string[]) => p.join('')
const RAND = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'
const KEY = j('sk-ant-', 'api03-', RAND)
const OPENAI = j('sk-', 'proj-', RAND)
const GHP = j('ghp_', RAND)
const GPAT = j('github_pat_', '11ABCDEFG0', RAND)
const GOOGLE = j('AIza', 'Sy', RAND)
const SLACK = j('xoxb', '-123456789012-123456789012-', 'AbCdEfGhIjKlMnOp')
const AWS = j('AKIA', '1234567890ABCDEF')
const JWT = j('eyJ', 'hbGciOiJIUzI1NiJ9.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c')
const BEARER = j('Bearer ', RAND)
const PEM = j('-----BEGIN ', 'PRIVATE KEY-----\n', 'AbCdEfGhIjKlMnOp\n', '-----END ', 'PRIVATE KEY-----')
const PW = 'Zx9Qw8Er7Ty6Ui5Op4As3Df2'

test('recognizes common API keys and tokens with a guessed secret name', () => {
  const cases: [string, string, string][] = [
    [KEY, 'ANTHROPIC_API_KEY', KEY],
    [OPENAI, 'OPENAI_API_KEY', OPENAI],
    [GHP, 'GITHUB_TOKEN', GHP],
    [GPAT, 'GITHUB_TOKEN', GPAT],
    [GOOGLE, 'GOOGLE_API_KEY', GOOGLE],
    [SLACK, 'SLACK_TOKEN', SLACK],
    [AWS, 'AWS_ACCESS_KEY_ID', AWS],
    [JWT, 'AUTH_TOKEN', JWT],
    [BEARER, 'API_TOKEN', RAND],
    [PEM, 'PRIVATE_KEY', PEM],
  ]
  for (const [text, name, value] of cases) {
    const hit = findSecret(text)
    expect(hit).not.toBeNull()
    expect(hit!.name).toBe(name)
    expect(hit!.value).toBe(value)
    expect(hit!.what).not.toContain(value)
  }
})

test('recognizes high-entropy key assignments and guesses a name from the key', () => {
  const cases: [string, string, string][] = [
    [j('OPENAI_API_KEY=', RAND), 'OPENAI_API_KEY', RAND],
    [j('api_key: "', RAND, '"'), 'API_KEY', RAND],
    [j('db_password = ', PW), 'DB_PASSWORD', PW],
    [j('MY_SECRET=', PW), 'MY_SECRET', PW],
    [j('token: ', PW), 'TOKEN', PW],
  ]
  for (const [text, name, value] of cases) {
    const hit = findSecret(text)
    expect(hit).not.toBeNull()
    expect(hit!.name).toBe(name)
    expect(hit!.value).toBe(value)
  }
})

test('ordinary prose, URLs, commit SHAs, UUIDs and placeholders are not secrets', () => {
  const safe = [
    '',
    'Please fix the login page; the token expired and the key rotation is done.',
    'Set your API key in Settings, not here.',
    'Use Bearer auth for that endpoint.',
    'sk-learn is a library for machine learning.',
    'https://example.com/path/to/page?foo=bar&id=12345',
    'https://github.com/owner/repo/pull/123/files',
    'http://127.0.0.1:4100/api/state?token=short',
    'commit 3f2a1b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a',
    'short sha abc1234',
    '550e8400-e29b-41d4-a716-446655440000',
    'API_KEY=your_api_key_here',
    'PASSWORD=changeme',
    'TOKEN=xxxxxxxxxxxxxxxx',
    'SECRET=aaaaaaaaaaaaaaaa',
    'API_KEY=process.env.OPENAI_API_KEY',
    'token = req.headers.authorization',
    'password = user.password',
    'token=3f2a1b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a',
    'API_KEY=550e8400-e29b-41d4-a716-446655440000',
    'xoxb-short',
    'ghp_short',
  ]
  for (const text of safe) expect(findSecret(text)).toBeNull()
})

test('a secret is intercepted and never sent unless Send anyway is chosen', () => {
  let sent = 0
  const got: { hit?: SecretHit; anyway?: () => void } = {}
  guardSecret(`here is my key: ${KEY}`, () => sent++, (hit, go) => {
    got.hit = hit
    got.anyway = go
  })
  expect(sent).toBe(0)
  expect(got.hit ?? null).toEqual(findSecret(KEY))
  // the confirmation closed without Send anyway (Keep it as a secret instead): nothing was sent
  expect(sent).toBe(0)
  // Send anyway sends it once
  got.anyway!()
  expect(sent).toBe(1)
})

test('plain text sends at once without a prompt', () => {
  let sent = 0
  let asked = 0
  guardSecret('please fix the login page', () => sent++, () => asked++)
  expect(sent).toBe(1)
  expect(asked).toBe(0)
})

test('keeping a pasted secret opens the masked dialog for this space with the guessed name and value, telling the chat by name only', () => {
  const snap = snapshot()
  const shop = snap.places.find((p) => p.id === 'p:mac-mini:shop')!
  const hit = findSecret(KEY)!
  let cleared = false
  const keep = keepSecret(snap, shop.id, shop.chat, hit, () => {
    cleared = true
  })
  expect(keep.level).toBe(shop.id)
  expect(keep.opts.card).toEqual({ chat: shop.chat, tell: true })
  expect(keep.opts.guessed).toBe('ANTHROPIC_API_KEY')
  expect(keep.opts.value).toBe(KEY)
  keep.opts.done?.()
  expect(cleared).toBe(true)
})

test('the secret dialog is prefilled with the guessed name and a masked value, and its title says Keep it as a secret', () => {
  const snap = snapshot()
  const hit = findSecret(KEY)!
  const keep = keepSecret(snap, 'all', 'p:mac-mini:~', hit)
  secretDialog(snap, keep.level, undefined, keep.level, keep.opts)
  const layer = layersNow().at(-1)!
  const html = renderToStaticMarkup(<>{layer.render(() => {})}</>)
  closeAll()
  expect(html).toContain('Keep it as a secret')
  expect(html).toContain('name="secret-name"')
  expect(html).toContain('value="ANTHROPIC_API_KEY"')
  expect(html).toMatch(new RegExp(`<input[^>]*type="password"[^>]*name="secret-value"[^>]*value="${KEY}"`))
})

test('the send box guards before sending and offers both Keep it as a secret instead and Send anyway', async () => {
  const src = await Bun.file(new URL('./client.tsx', import.meta.url)).text()
  expect(src).toContain('guardSecret(t, () => reallyGo(wait, t), (hit, sendAnyway) => {')
  expect(src).toContain('Keep it as a secret instead')
  expect(src).toContain('Send anyway')
  expect(src).toContain('keepInstead(hit)')
})
