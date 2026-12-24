// The Usage view: tokens counted from Claude Code's own session logs on this machine (~/.claude/projects), for the last 5
// hours, 24 hours and 7 days. Reading local logs contacts no provider (docs/agents-and-terms.md); the plan's limits,
// sign-ins and settings are never read. Read only.
//
// A week of logs can be gigabytes: files untouched for a week are skipped by their mtime, each file is read in pieces,
// and only what was added since is read next time.
import { open, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Named, Tokens, Usage, WindowName } from "../web/shared/usage.ts";
import { folderKey } from "../core/spaces.js";
import { HOME } from "./paths.ts";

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
    return { at: this.last?.at ?? now, windows };
  }
}
