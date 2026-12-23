// The message box's + menu can give a secret: it is kept for the chat's space (Everywhere for Everything), and the
// chat's agent hears it's kept by name only; the value never enters the chat.
import type { Snapshot } from '@shared/types.ts'
import { isEverything } from '@shared/view.ts'

export const secretScope = (snap: Snapshot, place: string) => (isEverything(snap, place) ? 'all' : place)

export const secretFromBox = (snap: Snapshot, place: string, chat: string) => {
  const level = secretScope(snap, place)
  return { level, opts: { card: { chat, tell: true } } as const }
}

/** What a pasted value looks like: the value to keep, a guessed secret name, and words for the confirmation. */
export interface SecretHit {
  value: string
  name: string
  what: string
}

/** Patterns for tokens that are recognizable on their own. The value is group 1 when one is named, else the match. */
const TOKENS: { re: RegExp; name: string; what: string; group?: number }[] = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, name: 'PRIVATE_KEY', what: 'a private key' },
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, name: 'PRIVATE_KEY', what: 'a private key' },
  { re: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{20,}/g, name: 'ANTHROPIC_API_KEY', what: 'an Anthropic API key' },
  { re: /(?<![A-Za-z0-9_-])sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, name: 'OPENAI_API_KEY', what: 'an OpenAI API key' },
  { re: /(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{20,}/g, name: 'GITHUB_TOKEN', what: 'a GitHub token' },
  { re: /(?<![A-Za-z0-9_-])gh[pousr]_[A-Za-z0-9]{20,}/g, name: 'GITHUB_TOKEN', what: 'a GitHub token' },
  { re: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{30,}/g, name: 'GOOGLE_API_KEY', what: 'a Google API key' },
  { re: /(?<![A-Za-z0-9_-])ya29\.[A-Za-z0-9_-]{20,}/g, name: 'GOOGLE_OAUTH_TOKEN', what: 'a Google sign-in token' },
  { re: /(?<![A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]{10,}/g, name: 'SLACK_TOKEN', what: 'a Slack token' },
  { re: /(?<![A-Za-z0-9_-])(?:AKIA|ASIA)[0-9A-Z]{16}/g, name: 'AWS_ACCESS_KEY_ID', what: 'an AWS access key' },
  { re: /(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20,}/g, name: 'GITLAB_TOKEN', what: 'a GitLab token' },
  { re: /(?<![A-Za-z0-9_-])npm_[A-Za-z0-9]{20,}/g, name: 'NPM_TOKEN', what: 'an npm token' },
  { re: /(?<![A-Za-z0-9_-])pypi-[A-Za-z0-9_-]{20,}/g, name: 'PYPI_TOKEN', what: 'a PyPI token' },
  { re: /(?<![A-Za-z0-9_-])hf_[A-Za-z0-9]{20,}/g, name: 'HUGGINGFACE_TOKEN', what: 'a Hugging Face token' },
  { re: /(?<![A-Za-z0-9_-])(?:sk|rk)_live_[A-Za-z0-9]{20,}/g, name: 'STRIPE_SECRET_KEY', what: 'a Stripe secret key' },
  { re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, name: 'AUTH_TOKEN', what: 'a sign-in token' },
  { re: /(?<![A-Za-z0-9_-])Bearer\s+([A-Za-z0-9._~+/-]{20,}=*)/gi, name: 'API_TOKEN', what: 'a bearer token', group: 1 },
]

/** A key assignment: a name that sounds like a credential, followed by a long random-looking value. */
const ASSIGN = /(^|[\s"'`(,{;\[])([A-Za-z][A-Za-z0-9_.-]{0,48})\s*[:=]\s*(["'`]?)([A-Za-z0-9_\-./+=]{16,})\3/gm
const KEYNAME = /(?:^|[_.-])(?:api[_.-]?key|access[_.-]?key(?:[_.-]?id)?|secret[_.-]?key|private[_.-]?key|signing[_.-]?key|token|access[_.-]?token|auth[_.-]?token|refresh[_.-]?token|id[_.-]?token|secret|client[_.-]?secret|password|passwd|passphrase|credentials?|auth(?:orization)?)(?:$|[_.-])/i

const PLACEHOLDER = /^(?:x+|y+|z+|0+|1+|a+|test|example|sample|dummy|fake|placeholder|changeme|change_me|todo|none|null|undefined|redacted|secret|password|token|apikey|api_key|your[_-]?.*|replace[_-]?me|<.*>|\$\{.*\}|\{\{.*\}\})$/i

const entropy = (s: string) => {
  const n = new Map<string, number>()
  for (const c of s) n.set(c, (n.get(c) ?? 0) + 1)
  let h = 0
  for (const k of n.values()) {
    const p = k / s.length
    h -= p * Math.log2(p)
  }
  return h
}

/** A value that could be a real key, not a commit id, UUID, placeholder or repeated filler. */
const looksSecret = (v: string) => {
  if (v.length < 16 || new Set(v).size < 6) return false
  if (/^[0-9]+$/.test(v)) return false
  if (/^[0-9a-f]{7,64}$/i.test(v)) return false
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return false
  // a reference or a placeholder name, not a value: process.env.OPENAI_API_KEY, req.headers.token, YOUR_KEY_HERE
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(v)) return false
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(v)) return false
  if (PLACEHOLDER.test(v) || /example|placeholder|changeme|replace[_-]?me/i.test(v)) return false
  return entropy(v) >= 3
}

const nameOf = (key: string) => key.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'API_KEY'

/** The first secret-looking value in text, or null. Never returns prose, URLs, commit SHAs or UUIDs by themselves. */
export function findSecret(text: string): SecretHit | null {
  if (!text) return null
  const hits: { index: number; hit: SecretHit }[] = []
  for (const p of TOKENS) {
    p.re.lastIndex = 0
    for (const m of text.matchAll(p.re)) {
      const value = p.group ? m[p.group] : m[0]
      if (value) hits.push({ index: m.index ?? 0, hit: { value, name: p.name, what: p.what } })
    }
  }
  ASSIGN.lastIndex = 0
  for (const m of text.matchAll(ASSIGN)) {
    const key = m[2] ?? ''
    const value = m[4] ?? ''
    if (!KEYNAME.test(key) || !looksSecret(value)) continue
    const name = nameOf(key)
    hits.push({ index: m.index ?? 0, hit: { value, name, what: `a secret named ${name}` } })
  }
  hits.sort((a, b) => a.index - b.index)
  return hits[0]?.hit ?? null
}

/** Send text unless it looks like a secret: then ask first, and only send if the person says Send anyway. */
export function guardSecret(text: string, send: () => void, ask: (hit: SecretHit, sendAnyway: () => void) => void) {
  const hit = findSecret(text)
  if (hit) ask(hit, send)
  else send()
}

/** What keeping a pasted secret opens: the masked dialog for this chat's space, pre-filled with the guessed name and
 *  the value, and telling this chat by name only when saved. */
export const keepSecret = (snap: Snapshot, place: string, chat: string, hit: SecretHit, done?: () => void) => {
  const { level, opts } = secretFromBox(snap, place, chat)
  return { level, opts: { ...opts, guessed: hit.name, value: hit.value, ...(done ? { done } : {}) } }
}
