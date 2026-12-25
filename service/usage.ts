// The Usage view: tokens counted from Claude Code's own session logs on this machine (~/.claude/projects), for the last 5
// hours, 24 hours and 7 days, alongside live provider quota read server-side from the providers signed in here (Claude
// Code, OpenCode Go and Antigravity's `agy`). Credentials stay on the server and are never logged or returned; see
// docs/agents-and-terms.md. Read only.
//
// A week of logs can be gigabytes: files untouched for a week are skipped by their mtime, each file is read in pieces,
// and only what was added since is read next time.
import { open, readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { Database } from "bun:sqlite";
import type { Named, ProviderQuota, QuotaStatus, QuotaWindow, Tokens, Usage, WindowName } from "../web/shared/usage.ts";
import { folderKey } from "../core/spaces.js";
import { HOME } from "./paths.ts";
import { spawn } from "./spawn.ts";

const H = 3600_000;
export const WINDOWS: Record<WindowName, number> = { "5h": 5 * H, "24h": 24 * H, "7d": 7 * 24 * H };
const LONGEST = WINDOWS["7d"];
const FRESH = 30_000;
const PIECE = 1 << 20;
const TOP_SPACES = 8;

type SpaceAt = { name: string; folder: string };

/** one reply of a model: its log repeats it on a line per block, always under the same id */
interface Reply { at: number; model: string; session: string; input: number; output: number; cacheWrite: number; cacheRead: number }
interface Log { ino: number; read: number; cwd: string; replies: Map<string, Reply> }

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** "claude-opus-5-6[1m]" → "Opus 5.6", "claude-haiku-4-5-20251001" → "Haiku 4.5"; one it doesn't know, as it is */
export function modelName(id: string): string {
  const bare = id.replace(/\[.*\]$/, "").replace(/^.*claude-/, "").replace(/[-@]\d{8}.*$/, "");
  const now = /^([a-z]+)((?:-\d{1,2})*)$/.exec(bare), old = /^(\d{1,2}(?:-\d{1,2})?)-([a-z]+)$/.exec(bare);
  const [word, version] = now ? [now[1], now[2].slice(1)] : old ? [old[2], old[1]] : [null, ""];
  return word ? `${word[0].toUpperCase()}${word.slice(1)}${version ? ` ${version.replace("-", ".")}` : ""}` : id;
}

/** The space a session's folder belongs to: the space it is in (the closest), a task's worktree by its repo, else its
 *  own folder's name. A space on the home folder takes only sessions started right there. */
export function spaceFor(cwd: string, spaces: SpaceAt[], home = HOME): string {
  if (!cwd) return "Unknown folder";
  // (a space with no folder kept is nowhere: its empty prefix would take everything)
  const within = spaces.map((s) => ({ ...s, folder: folderKey(s.folder, home) as string })).filter((s) => s.folder && (cwd === s.folder || (s.folder !== home && cwd.startsWith(`${s.folder}/`)))).sort((a, b) => b.folder.length - a.folder.length)[0];
  if (within) return within.name;
  const repo = /\/shepherdr\/worktrees\/([^/]+)/.exec(cwd)?.[1];
  if (repo) return spaces.find((s) => basename(s.folder) === repo)?.name ?? repo;
  return cwd === home ? "Home folder" : basename(cwd) || cwd;
}

const none = (): Tokens => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0, replies: 0 });
function add(t: Tokens, r: Reply) {
  t.input += r.input; t.output += r.output; t.cacheWrite += r.cacheWrite; t.cacheRead += r.cacheRead;
  t.total += r.input + r.output + r.cacheWrite + r.cacheRead;
  t.replies++;
}
const ranked = (m: Map<string, Tokens>): Named[] => [...m].map(([name, t]) => ({ name, ...t })).sort((a, b) => b.total - a.total);

const MARK = Buffer.from('"output_tokens"');
const NL = 10;

export class UsageLogs {
  private logs = new Map<string, Log>();
  private last: { at: number } | null = null;
  private reading: Promise<void> | null = null;

  constructor(private root = join(process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude"), "projects"), private now = Date.now) {}

  /** The three windows. The logs are looked at again after 30 s, or now with `refresh`; asked while reading, it waits
   *  for that same read. */
  async read(spaces: SpaceAt[] = [], refresh = false): Promise<Usage> {
    if (this.reading) await this.reading;
    else if (refresh || !this.last || this.now() - this.last.at >= FRESH) {
      this.reading = this.scan().finally(() => { this.reading = null; });
      await this.reading;
    }
    return this.sum(spaces);
  }

  private async scan() {
    const at = this.now(), since = at - LONGEST, seen = new Set<string>();
    const names = await readdir(this.root, { recursive: true }).catch(() => [] as string[]);
    // one at a time: more at once is no faster and holds up the service's other work
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      const path = join(this.root, name), s = await stat(path).catch(() => null);
      if (!s?.isFile() || s.mtimeMs < since) continue;
      seen.add(path);
      let log = this.logs.get(path);
      // another file under its name, or cut short: from the start
      if (!log || log.ino !== s.ino || s.size < log.read) this.logs.set(path, (log = { ino: s.ino, read: 0, cwd: "", replies: new Map() }));
      if (s.size > log.read) await this.more(path, log, since).catch(() => undefined);
      for (const [id, r] of log.replies) if (r.at < since) log.replies.delete(id);
    }
    for (const path of this.logs.keys()) if (!seen.has(path)) this.logs.delete(path);
    this.last = { at };
  }

  /** What was added to a log since it was last read, up to its last whole line. */
  private async more(path: string, log: Log, since: number) {
    const f = await open(path, "r");
    try {
      const piece = Buffer.allocUnsafe(PIECE);
      // a line longer than a piece (a picture) waits here in parts
      let parts: Buffer[] = [], pos = log.read;
      for (;;) {
        const { bytesRead } = await f.read(piece, 0, PIECE, pos);
        if (!bytesRead) return;
        pos += bytesRead;
        const got = piece.subarray(0, bytesRead), end = got.lastIndexOf(NL);
        if (end < 0) { parts.push(Buffer.from(got)); continue; }
        this.lines(parts.length ? Buffer.concat([...parts, got.subarray(0, end + 1)]) : got.subarray(0, end + 1), log, since);
        parts = end + 1 < bytesRead ? [Buffer.from(got.subarray(end + 1))] : [];
        log.read = pos - (bytesRead - end - 1);
      }
    } finally { await f.close(); }
  }

  /** Whole lines: only those that carry a reply's token counts are parsed. */
  private lines(b: Buffer, log: Log, since: number) {
    for (let at = 0; (at = b.indexOf(MARK, at)) >= 0;) {
      const start = b.lastIndexOf(NL, at) + 1, end = b.indexOf(NL, at);
      at = end + 1;
      let d: any;
      try { d = JSON.parse(b.toString("utf8", start, end)); } catch { continue; }
      const m = d?.message, u = m?.usage, when = Date.parse(d?.timestamp);
      if (d?.type !== "assistant" || !u || typeof m.model !== "string" || m.model === "<synthetic>" || !Number.isFinite(when)) continue;
      // the folder it started in: an agent's `cd` doesn't move its session to another space
      if (!log.cwd && typeof d.cwd === "string") log.cwd = d.cwd;
      const id = m.id ?? d.requestId ?? d.uuid;
      if (when < since || typeof id !== "string") continue;
      const was = log.replies.get(id);
      log.replies.set(id, {
        at: was?.at ?? when, model: m.model, session: String(d.sessionId ?? ""),
        input: n(u.input_tokens), output: Math.max(n(u.output_tokens), was?.output ?? 0), cacheWrite: n(u.cache_creation_input_tokens), cacheRead: n(u.cache_read_input_tokens),
      });
    }
  }

  private sum(spaces: SpaceAt[]): Usage {
    const now = this.now(), windows = {} as Usage["windows"];
    const sums = (Object.keys(WINDOWS) as WindowName[]).map((name) => ({ name, from: now - WINDOWS[name], all: none(), sessions: new Set<string>(), models: new Map<string, Tokens>(), spaces: new Map<string, Tokens>() }));
    // a resumed or forked session copies its history into a new log: each reply counts once
    const counted = new Set<string>();
    const into = (m: Map<string, Tokens>, key: string, r: Reply) => { let t = m.get(key); if (!t) m.set(key, (t = none())); add(t, r); };
    for (const log of this.logs.values()) {
      const space = spaceFor(log.cwd, spaces);
      for (const [id, r] of log.replies) {
        if (counted.has(id)) continue;
        counted.add(id);
        const model = modelName(r.model);
        for (const w of sums) {
          if (r.at < w.from) continue;
          add(w.all, r);
          if (r.session) w.sessions.add(r.session);
          into(w.models, model, r);
          into(w.spaces, space, r);
        }
      }
    }
    for (const w of sums) {
      const all = ranked(w.spaces);
      windows[w.name] = { ...w.all, sessions: w.sessions.size, models: ranked(w.models), spaces: all.slice(0, TOP_SPACES), moreSpaces: Math.max(0, all.length - TOP_SPACES) };
    }
    return { at: this.last?.at ?? now, windows, quotas: [] };
  }
}

const QUOTA_TTL = 60_000;
const QUOTA_TIMEOUT = 5_000;

type ProviderId = "claude" | "opencode" | "gemini";
const PROVIDER_META: Record<ProviderId, { label: string; dashboardUrl?: string }> = {
  claude: { label: "Claude Code", dashboardUrl: "https://claude.ai/settings/usage" },
  opencode: { label: "OpenCode Go", dashboardUrl: "https://opencode.ai/console" },
  gemini: { label: "Gemini / Antigravity" },
};
const PROVIDER_ORDER: ProviderId[] = ["claude", "opencode", "gemini"];

const clampPct = (v: number) => Math.max(0, Math.min(100, v));
const round1 = (v: number) => Math.round(v * 10) / 10;
const titleWords = (s: string) => s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

function quotaWindow(label: string, usedPct: number, reset?: unknown, detail?: string): QuotaWindow {
  const used = round1(clampPct(usedPct));
  const w: QuotaWindow = { label, usedPct: used, remainingPct: round1(100 - used) };
  const at = typeof reset === "number" ? reset : typeof reset === "string" ? Date.parse(reset) : NaN;
  if (Number.isFinite(at) && at > 0) w.resetsAt = at;
  if (detail) w.detail = detail;
  return w;
}

function quotaOf(id: ProviderId, status: QuotaStatus, windows: QuotaWindow[] = [], note?: string): ProviderQuota {
  const meta = PROVIDER_META[id];
  return {
    provider: id, label: meta.label, status, windows,
    ...(note ? { note } : {}),
    ...(meta.dashboardUrl ? { dashboardUrl: meta.dashboardUrl } : {}),
  };
}
const unavailable = (id: ProviderId, note: string) => quotaOf(id, "unavailable", [], note);
const errorQuota = (id: ProviderId, note: string) => quotaOf(id, "error", [], note);

const CLAUDE_LABELS: Record<string, string> = {
  five_hour: "5-hour",
  seven_day: "7-day",
  seven_day_opus: "7-day Opus",
  seven_day_sonnet: "7-day Sonnet",
  seven_day_oauth_apps: "7-day OAuth apps",
  seven_day_cowork: "7-day Cowork",
  extra_usage: "Extra usage",
};
function claudeLabel(key: string): string {
  if (CLAUDE_LABELS[key]) return CLAUDE_LABELS[key];
  return titleWords(key).replace(/^Five Hour\b/, "5-hour").replace(/^Seven Day\b/, "7-day");
}

/** Anthropic's OAuth usage answer: each limit is an object with `utilization` (percentage used) and `resets_at`. */
export function parseClaudeUsage(body: unknown): QuotaWindow[] {
  if (!body || typeof body !== "object") return [];
  const b = body as Record<string, unknown>, out: QuotaWindow[] = [], seen = new Set<string>();
  const add = (w: QuotaWindow) => {
    if (!w.label || seen.has(w.label)) return;
    seen.add(w.label);
    out.push(w);
  };
  for (const [key, raw] of Object.entries(b)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const v = raw as Record<string, unknown>;
    if (key === "extra_usage" && v.is_enabled === false) continue;
    const used = Number(v.utilization);
    if (!Number.isFinite(used)) continue;
    let detail: string | undefined;
    if (key === "extra_usage" && typeof v.currency === "string" && Number.isFinite(Number(v.monthly_limit)) && Number.isFinite(Number(v.used_credits))) {
      detail = `${v.currency} ${(Number(v.used_credits) / 100).toFixed(2)} of ${(Number(v.monthly_limit) / 100).toFixed(2)}`;
    }
    add(quotaWindow(claudeLabel(key), used, v.resets_at, detail));
  }
  if (Array.isArray(b.limits)) {
    for (const raw of b.limits) {
      if (!raw || typeof raw !== "object") continue;
      const v = raw as any, kind = String(v.kind ?? "");
      if (kind === "session" || kind === "weekly_all") continue; // the same windows as five_hour / seven_day
      const model = typeof v.scope?.model?.display_name === "string" ? v.scope.model.display_name : "";
      const used = Number.isFinite(Number(v.percent)) ? Number(v.percent) : Number(v.percent_precise);
      if (!Number.isFinite(used)) continue;
      const group = v.group === "weekly" ? "7-day" : v.group === "session" ? "5-hour" : v.group ? titleWords(String(v.group)) : "";
      const label = model ? `${group ? `${group} ` : ""}${model}` : kind ? titleWords(kind) : "";
      if (label) add(quotaWindow(label, used, v.resets_at));
    }
  }
  return out;
}

/** OpenCode Go's usage answer: `percent` is how much of each limit is used (0..100). */
export function parseOpenCodeUsage(body: unknown): QuotaWindow[] {
  if (!body || typeof body !== "object") return [];
  const usage = (body as any).usage;
  if (!usage || typeof usage !== "object") return [];
  const labels: Record<string, string> = { rolling: "5-hour", weekly: "Weekly", monthly: "Monthly" };
  const out: QuotaWindow[] = [];
  const add = (key: string, raw: unknown) => {
    if (!raw || typeof raw !== "object") return;
    const v = raw as any, used = Number(v.percent);
    if (!Number.isFinite(used)) return;
    out.push(quotaWindow(labels[key] ?? titleWords(key), used, v.resetsAt, v.status === "rate-limited" ? "Limit reached" : undefined));
  };
  for (const key of ["rolling", "weekly", "monthly"]) if (key in usage) add(key, usage[key]);
  for (const [key, raw] of Object.entries(usage)) if (!(key in labels)) add(key, raw);
  return out;
}

/** Antigravity `agy usage --json`: groups of buckets with `remaining_fraction` and `reset_time`. */
export function parseAgyUsage(body: unknown): QuotaWindow[] {
  if (!body || typeof body !== "object") return [];
  const d = body as any, groups = d.command?.data?.groups ?? d.groups;
  if (!Array.isArray(groups)) return [];
  const out: QuotaWindow[] = [];
  for (const raw of groups) {
    if (!raw || typeof raw !== "object") continue;
    const g = raw as any, name = typeof g.name === "string" ? g.name.trim() : "";
    if (!Array.isArray(g.buckets)) continue;
    for (const r of g.buckets) {
      if (!r || typeof r !== "object") continue;
      const b = r as any, frac = Number(b.remaining_fraction);
      if (!Number.isFinite(frac)) continue;
      const rem = Math.max(0, Math.min(1, frac));
      const win = b.window === "5h" || b.window === "five_hour" ? "5-hour" : b.window === "weekly" ? "Weekly" : b.window === "monthly" ? "Monthly" : titleWords(String(b.window ?? "Quota"));
      out.push(quotaWindow(name ? `${name} · ${win}` : win, (1 - rem) * 100, b.reset_time));
    }
  }
  return out;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface QuotaDeps {
  home?: string;
  fetch?: FetchLike;
  now?: () => number;
  /** Returns the stdout of `agy usage --json`; tests stand in for the CLI. */
  agy?: () => Promise<string>;
  ttlMs?: number;
  timeoutMs?: number;
  claudeCredentials?: string;
  opencodeDb?: string;
  opencodeAuthFiles?: string[];
}

/** Live remaining quota for the providers signed in on this machine. Each provider is read concurrently with its own
 *  short timeout and failures become a status row; results are cached for 60 seconds (refresh bypasses the cache).
 *  Credentials are only used in the server's own requests and never appear in a response or note. */
export class ProviderQuotas {
  private home: string;
  private fetchFn: FetchLike;
  private now: () => number;
  private agy: () => Promise<string>;
  private ttlMs: number;
  private timeoutMs: number;
  private claudeCred: string;
  private opencodeDb: string;
  private opencodeAuth: string[];
  private last: { at: number; quotas: ProviderQuota[] } | null = null;
  private reading: Promise<ProviderQuota[]> | null = null;

  constructor(deps: QuotaDeps = {}) {
    this.home = deps.home ?? HOME;
    this.fetchFn = deps.fetch ?? ((url, init) => fetch(url, init));
    this.now = deps.now ?? Date.now;
    this.ttlMs = deps.ttlMs ?? QUOTA_TTL;
    this.timeoutMs = deps.timeoutMs ?? QUOTA_TIMEOUT;
    this.claudeCred = deps.claudeCredentials ?? join(deps.home ? join(deps.home, ".claude") : process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude"), ".credentials.json");
    this.opencodeDb = deps.opencodeDb ?? join(this.home, ".local/share/opencode/opencode.db");
    this.opencodeAuth = deps.opencodeAuthFiles ?? [join(this.home, ".local/share/opencode/auth.json"), join(this.home, ".config/opencode/auth.json")];
    this.agy = deps.agy ?? (() => this.runAgy());
  }

  /** Every provider's live quota (ok, unavailable or error), cached for the TTL unless `refresh`. */
  async read(refresh = false): Promise<ProviderQuota[]> {
    if (this.reading) return this.reading;
    if (!refresh && this.last && this.now() - this.last.at < this.ttlMs) return this.last.quotas;
    this.reading = this.fetchAll()
      .then((quotas) => { this.last = { at: this.now(), quotas }; return quotas; })
      .finally(() => { this.reading = null; });
    return this.reading;
  }

  private async fetchAll(): Promise<ProviderQuota[]> {
    const jobs: Record<ProviderId, () => Promise<ProviderQuota>> = {
      claude: () => this.claude(),
      opencode: () => this.opencode(),
      gemini: () => this.gemini(),
    };
    const settled = await Promise.allSettled(PROVIDER_ORDER.map((id) => Promise.resolve().then(jobs[id])));
    return PROVIDER_ORDER.map((id, i) => {
      const r = settled[i]!;
      return r.status === "fulfilled" ? r.value : errorQuota(id, "Live quota couldn't be read just now.");
    });
  }

  /** One provider request, timeout covering both the response and its body. Never exposes the raw answer or error. */
  private async fetchBody(url: string, headers: Record<string, string>): Promise<{ status: number; ok: boolean; text: string }> {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try { ctl.abort(); } catch {}
        reject(new Error("timeout"));
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([
        (async () => {
          const r = await this.fetchFn(url, { headers, signal: ctl.signal, redirect: "error" });
          return { status: r.status, ok: r.ok, text: await r.text() };
        })(),
        timeout,
      ]);
    } finally { clearTimeout(timer); }
  }

  private async claude(): Promise<ProviderQuota> {
    let raw: string;
    try { raw = await readFile(this.claudeCred, "utf8"); }
    catch { return unavailable("claude", "Sign in with Claude Code to see live quota."); }
    let cred: any;
    try { cred = JSON.parse(raw); } catch { return unavailable("claude", "Claude Code's saved sign-in couldn't be read. Open Claude Code to sign in again."); }
    const o = cred?.claudeAiOauth, token = typeof o?.accessToken === "string" ? o.accessToken : "";
    if (!token) return unavailable("claude", "Sign in with Claude Code to see live quota.");
    if (typeof o?.expiresAt === "number" && o.expiresAt <= this.now()) return unavailable("claude", "Claude Code's sign-in expired. Open Claude Code to sign in again.");
    let r: { status: number; ok: boolean; text: string };
    try {
      r = await this.fetchBody("https://api.anthropic.com/api/oauth/usage", {
        Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", "Content-Type": "application/json", Accept: "application/json", "User-Agent": "shepherdr",
      });
    } catch { return errorQuota("claude", "Couldn't reach Anthropic for Claude Code's live quota."); }
    if (r.status === 401 || r.status === 403) return unavailable("claude", "Claude Code needs you to sign in again.");
    if (!r.ok) return errorQuota("claude", "Anthropic didn't return Claude Code's live quota.");
    let body: unknown;
    try { body = JSON.parse(r.text); } catch { return errorQuota("claude", "Anthropic's quota answer couldn't be read."); }
    const windows = parseClaudeUsage(body);
    if (!windows.length) return unavailable("claude", "Anthropic returned no Claude Code usage windows for this plan.");
    return quotaOf("claude", "ok", windows);
  }

  private async opencode(): Promise<ProviderQuota> {
    const token = await this.opencodeKey();
    if (!token) return unavailable("opencode", "Sign in to OpenCode Go to see live quota.");
    let r: { status: number; ok: boolean; text: string };
    try {
      r = await this.fetchBody("https://opencode.ai/inference/go/v1/usage", {
        Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": "shepherdr",
      });
    } catch { return errorQuota("opencode", "Couldn't reach OpenCode for its live quota."); }
    if (r.status === 401 || r.status === 403) return unavailable("opencode", "OpenCode Go needs a signed-in Go subscription to show live quota.");
    if (!r.ok) return errorQuota("opencode", "OpenCode didn't return its live quota.");
    let body: unknown;
    try { body = JSON.parse(r.text); } catch { return errorQuota("opencode", "OpenCode's quota answer couldn't be read."); }
    const windows = parseOpenCodeUsage(body);
    if (!windows.length) return unavailable("opencode", "OpenCode returned no Go usage windows for this account.");
    return quotaOf("opencode", "ok", windows);
  }

  private async opencodeKey(): Promise<string | null> {
    const dbKey = this.opencodeDbKey();
    if (dbKey) return dbKey;
    for (const path of this.opencodeAuth) {
      let raw: string;
      try { raw = await readFile(path, "utf8"); } catch { continue; }
      try {
        const d = JSON.parse(raw), c = d?.["opencode-go"] ?? d?.opencodeGo ?? d?.opencode_go;
        const token = typeof c === "string" ? c : c?.type === "oauth" ? c?.access : (c?.key ?? c?.access);
        if (typeof token === "string" && token) return token;
      } catch {}
    }
    return null;
  }

  private opencodeDbKey(): string | null {
    let db: Database | undefined;
    try {
      db = new Database(this.opencodeDb, { readonly: true });
      const row = db.query("SELECT value FROM credential WHERE integration_id = 'opencode-go' AND active = 1 LIMIT 1").get() as { value?: unknown } | null;
      if (typeof row?.value !== "string") return null;
      const c = JSON.parse(row.value);
      const token = c?.type === "oauth" ? c?.access : (c?.key ?? c?.access);
      return typeof token === "string" && token ? token : null;
    } catch { return null; } finally { try { db?.close(); } catch {} }
  }

  private async gemini(): Promise<ProviderQuota> {
    let text: string;
    try { text = await this.agy(); }
    catch { return unavailable("gemini", "Sign in with Antigravity (`agy`), or run `agy usage` to check its quota."); }
    let body: unknown;
    try { body = JSON.parse(text); } catch { return errorQuota("gemini", "Antigravity's quota answer couldn't be read."); }
    const windows = parseAgyUsage(body);
    if (!windows.length) return unavailable("gemini", "Sign in with Antigravity (`agy`), or run `agy usage` to check its quota.");
    return quotaOf("gemini", "ok", windows);
  }

  private async runAgy(): Promise<string> {
    const bin = process.env.SHEPHERDR_AGY || Bun.which("agy") || join(this.home, ".local/bin/agy");
    const p = spawn([bin, "usage", "--json"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try { p.kill(); } catch {}
        reject(new Error("timeout"));
      }, this.timeoutMs);
    });
    try {
      const out = await Promise.race([new Response(p.stdout).text(), timeout]);
      const code = await Promise.race([p.exited, timeout]);
      if (code !== 0) throw new Error("agy usage failed");
      return out;
    } finally { clearTimeout(timer); }
  }
}
