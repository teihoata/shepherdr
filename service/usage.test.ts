// The Usage view's numbers (service/usage.ts): Claude Code's logs in a throwaway folder, made-up sessions only.
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelName, parseAgyUsage, parseClaudeUsage, parseOpenCodeUsage, ProviderQuotas, spaceFor, UsageLogs } from "./usage.ts";

const NOW = Date.parse("2026-01-10T12:00:00Z"), H = 3600_000;
const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function world() {
  const root = mkdtempSync(join(tmpdir(), "shep-usage-"));
  made.push(root);
  const clock = { now: NOW };
  const path = (name: string) => join(root, name);
  const write = (name: string, lines: string[], mtime = NOW) => {
    mkdirSync(join(path(name), ".."), { recursive: true });
    writeFileSync(path(name), lines.map((l) => l + "\n").join(""));
    utimesSync(path(name), mtime / 1000, mtime / 1000);
  };
  return { root, clock, path, write, logs: new UsageLogs(root, () => clock.now) };
}
const line = (id: string, ago: number, o: { model?: string; out?: number; cwd?: string; session?: string } = {}) => JSON.stringify({
  type: "assistant", timestamp: new Date(NOW - ago).toISOString(), cwd: o.cwd ?? "/dev/shop", sessionId: o.session ?? "s1",
  message: { id, model: o.model ?? "claude-opus-5-6", content: [], usage: { input_tokens: 1, output_tokens: o.out ?? 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 } },
});

test("each window counts only its own replies, by model and by space", async () => {
  const w = world();
  w.write("a/s1.jsonl", [line("m1", H), line("m2", 10 * H, { model: "claude-sonnet-5-6" }), line("m3", 3 * 24 * H), line("m4", 8 * 24 * H)]);
  w.write("b/s2.jsonl", [line("m5", 2 * H, { cwd: "/dev/blog", session: "s2", out: 40 })]);
  const u = await w.logs.read([{ name: "Shop", folder: "/dev/shop" }]);
  expect([u.windows["5h"].replies, u.windows["24h"].replies, u.windows["7d"].replies]).toEqual([2, 3, 4]);
  expect(u.windows["5h"]).toMatchObject({ input: 2, output: 50, cacheWrite: 200, cacheRead: 2000, total: 2252, sessions: 2 });
  expect(u.windows["24h"].models.map((m) => [m.name, m.replies])).toEqual([["Opus 5.6", 2], ["Sonnet 5.6", 1]]);
  expect(u.windows["5h"].spaces.map((s) => s.name)).toEqual(["blog", "Shop"]);
});

test("a reply on several lines, or copied into a resumed session's log, counts once with its last output", async () => {
  const w = world();
  w.write("a/s1.jsonl", [line("m1", H, { out: 3 }), line("m1", H, { out: 30 })]);
  w.write("a/s2.jsonl", [line("m1", H, { out: 30 })]);
  expect((await w.logs.read()).windows["5h"]).toMatchObject({ replies: 1, output: 30 });
});

test("a subagent's log counts, and broken lines, other lines and quoted counts don't", async () => {
  const w = world();
  w.write("a/s1.jsonl", ["{broken \"output_tokens\"", "", JSON.stringify({ type: "user", message: { content: '"output_tokens": 5' } }), line("m0", H, { model: "<synthetic>" }), line("m1", H)]);
  w.write("a/s1/subagents/agent-x.jsonl", [line("m2", H)]);
  expect((await w.logs.read()).windows["5h"]).toMatchObject({ replies: 2, sessions: 1 });
});

test("no logs at all: zeros", async () => {
  expect((await new UsageLogs("/nowhere/at/all", () => NOW).read()).windows["7d"]).toMatchObject({ total: 0, replies: 0, models: [], spaces: [] });
});

test("a file untouched for a week is never opened", async () => {
  const w = world();
  w.write("a/old.jsonl", [line("m1", H)], NOW - 8 * 24 * H);
  expect((await w.logs.read()).windows["7d"].replies).toBe(0);
});

test("read again after 30 s or on refresh, only what was added; a half-written line waits for its end", async () => {
  const w = world();
  w.write("a/s1.jsonl", [line("m1", H)]);
  const replies = async (refresh = false) => (await w.logs.read([], refresh)).windows["5h"].replies;
  expect(await replies()).toBe(1);
  const next = line("m2", 0);
  appendFileSync(w.path("a/s1.jsonl"), next.slice(0, 50));
  expect(await replies(true)).toBe(1);
  appendFileSync(w.path("a/s1.jsonl"), next.slice(50) + "\n");
  expect(await replies()).toBe(1);
  w.clock.now += 31_000;
  expect(await replies()).toBe(2);
  // cut short and written anew: counted from its start
  writeFileSync(w.path("a/s1.jsonl"), line("m9", 0) + "\n");
  expect(await replies(true)).toBe(1);
});

test("a line longer than one read is still counted", async () => {
  const w = world();
  w.write("a/s1.jsonl", [JSON.stringify({ type: "user", message: { content: "x".repeat(2_500_000) } }), line("m1", H)]);
  expect((await w.logs.read()).windows["5h"].replies).toBe(1);
});

test("a model's name as people say it", () => {
  expect(["claude-opus-5-6", "claude-opus-5-6[1m]", "claude-haiku-4-5-20251001", "claude-3-5-sonnet-20241022", "us.anthropic.claude-fable-5-2", "my-own/model"].map(modelName))
    .toEqual(["Opus 5.6", "Opus 5.6", "Haiku 4.5", "Sonnet 3.5", "Fable 5.2", "my-own/model"]);
});

test("a session's space: the closest one, a task's worktree by its repo, never everything under home", () => {
  const spaces = [{ name: "No folder", folder: "" }, { name: "Everything", folder: "/home/sam/" }, { name: "Shop", folder: "/home/sam/dev/shop" }, { name: "Web", folder: "/home/sam/dev/shop/web" }];
  const of = (cwd: string) => spaceFor(cwd, spaces, "/home/sam");
  expect(of("/home/sam/dev/shop/web/src")).toBe("Web");
  expect(of("/home/sam/dev/shop-two")).toBe("shop-two");
  expect(of("/home/sam/.local/share/shepherdr/worktrees/shop/task-x")).toBe("Shop");
  expect(of("/home/sam/.local/share/shepherdr/worktrees/other/task-x")).toBe("other");
  expect(of("/home/sam")).toBe("Everything");
});

// Live provider quota: mocked credentials and HTTP/CLI answers, made-up numbers only.
const SECRET_CLAUDE = "secret-claude-token-xyz", SECRET_OPENCODE = "secret-opencode-key-xyz";
const AGY_JSON = {
  command: { data: { groups: [
    { name: "Gemini Models", buckets: [
      { window: "weekly", remaining_fraction: 0.92, reset_time: new Date(NOW + 42 * H).toISOString() },
      { window: "5h", remaining_fraction: 0.95, reset_time: new Date(NOW + 5 * H).toISOString() },
    ] },
    { name: "Claude and GPT models", buckets: [{ window: "weekly", remaining_fraction: 1 }] },
  ] } },
};

function quotaHome(opts: { claude?: any; opencode?: any; authFile?: any } = {}) {
  const home = mkdtempSync(join(tmpdir(), "shep-quota-"));
  made.push(home);
  if (opts.claude !== undefined) {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", ".credentials.json"), JSON.stringify(opts.claude));
  }
  if (opts.opencode !== undefined) {
    mkdirSync(join(home, ".local/share/opencode"), { recursive: true });
    const db = new Database(join(home, ".local/share/opencode/opencode.db"));
    db.run("CREATE TABLE credential (integration_id TEXT, label TEXT, value TEXT, active INTEGER)");
    if (opts.opencode !== null) db.run("INSERT INTO credential (integration_id, label, value, active) VALUES ('opencode-go', 'OpenCode Go', ?, 1)", [JSON.stringify(opts.opencode)]);
    db.close();
  }
  if (opts.authFile !== undefined) {
    mkdirSync(join(home, ".local/share/opencode"), { recursive: true });
    writeFileSync(join(home, ".local/share/opencode/auth.json"), JSON.stringify(opts.authFile));
  }
  return home;
}
const okFetch = (calls?: { url: string; auth: string }[]) => async (url: string, init?: RequestInit) => {
  calls?.push({ url, auth: new Headers(init?.headers).get("authorization") ?? "" });
  if (url.includes("anthropic.com")) return Response.json({
    five_hour: { utilization: 28, resets_at: new Date(NOW + 2 * H).toISOString() },
    seven_day: { utilization: 84.3, resets_at: new Date(NOW + 50 * H).toISOString() },
    seven_day_opus: null,
    extra_usage: { is_enabled: true, utilization: 100, monthly_limit: 25000, used_credits: 25321, currency: "NZD" },
    limits: [
      { kind: "session", group: "session", percent: 28, resets_at: new Date(NOW + 2 * H).toISOString() },
      { kind: "weekly_scoped", group: "weekly", percent: 2, resets_at: new Date(NOW + 50 * H).toISOString(), scope: { model: { display_name: "Fable" } } },
    ],
  });
  if (url.includes("opencode.ai")) return Response.json({ usage: {
    rolling: { status: "ok", percent: 6, resetsAt: new Date(NOW + 5 * H).toISOString() },
    weekly: { status: "ok", percent: 81, resetsAt: new Date(NOW + 72 * H).toISOString() },
    monthly: { status: "rate-limited", percent: 100, resetsAt: new Date(NOW + 720 * H).toISOString() },
  } });
  throw new Error("unexpected URL " + url);
};

test("live quota maps Claude, OpenCode Go and agy windows, and no credential appears in the result", async () => {
  const home = quotaHome({
    claude: { claudeAiOauth: { accessToken: SECRET_CLAUDE, expiresAt: NOW + H } },
    opencode: { type: "key", key: SECRET_OPENCODE },
  });
  const calls: { url: string; auth: string }[] = [];
  const q = new ProviderQuotas({ home, fetch: okFetch(calls), now: () => NOW, agy: async () => JSON.stringify(AGY_JSON) });
  const out = await q.read();
  expect(out.map((x) => x.provider)).toEqual(["claude", "opencode", "gemini"]);
  expect(out.map((x) => x.status)).toEqual(["ok", "ok", "ok"]);
  const cw = out[0]!.windows;
  expect(cw.map((w) => w.label)).toEqual(["5-hour", "7-day", "Extra usage", "7-day Fable"]);
  expect(cw[0]).toMatchObject({ usedPct: 28, remainingPct: 72, resetsAt: NOW + 2 * H });
  expect(cw[1]).toMatchObject({ usedPct: 84.3, remainingPct: 15.7, resetsAt: NOW + 50 * H });
  expect(cw[2]).toMatchObject({ usedPct: 100, remainingPct: 0, detail: "NZD 253.21 of 250.00" });
  expect(cw[2]!.resetsAt).toBeUndefined();
  expect(cw[3]).toMatchObject({ usedPct: 2, remainingPct: 98, resetsAt: NOW + 50 * H });
  expect(out[1]!.windows).toEqual([
    { label: "5-hour", usedPct: 6, remainingPct: 94, resetsAt: NOW + 5 * H },
    { label: "Weekly", usedPct: 81, remainingPct: 19, resetsAt: NOW + 72 * H },
    { label: "Monthly", usedPct: 100, remainingPct: 0, resetsAt: NOW + 720 * H, detail: "Limit reached" },
  ]);
  expect(out[2]!.windows.map((w) => w.label)).toEqual(["Gemini Models · Weekly", "Gemini Models · 5-hour", "Claude and GPT models · Weekly"]);
  expect(out[2]!.windows[0]).toMatchObject({ usedPct: 8, remainingPct: 92, resetsAt: NOW + 42 * H });
  expect(out[2]!.windows[2]).toMatchObject({ usedPct: 0, remainingPct: 100 });
  expect(out[2]!.windows[2]!.resetsAt).toBeUndefined();
  expect(calls.find((c) => c.url.includes("anthropic.com"))!.auth).toBe(`Bearer ${SECRET_CLAUDE}`);
  expect(calls.find((c) => c.url.includes("opencode.ai"))!.auth).toBe(`Bearer ${SECRET_OPENCODE}`);
  const text = JSON.stringify(out);
  expect(text).not.toContain(SECRET_CLAUDE);
  expect(text).not.toContain(SECRET_OPENCODE);
});

test("OpenCode Go also reads the older auth.json file when its database has no credential", async () => {
  const home = quotaHome({
    claude: null,
    authFile: { "opencode-go": { type: "oauth", access: SECRET_OPENCODE } },
  });
  const calls: { url: string; auth: string }[] = [];
  const q = new ProviderQuotas({ home, fetch: okFetch(calls), now: () => NOW, agy: async () => JSON.stringify(AGY_JSON) });
  const out = await q.read();
  expect(out[1]!.status).toBe("ok");
  expect(calls.find((c) => c.url.includes("opencode.ai"))!.auth).toBe(`Bearer ${SECRET_OPENCODE}`);
});

test("missing or expired sign-ins are clean unavailable rows and make no provider call", async () => {
  const missing = quotaHome({ claude: null, opencode: null });
  let calls = 0;
  const noFetch = async () => { calls++; throw new Error("network should not be called"); };
  const q1 = new ProviderQuotas({ home: missing, fetch: noFetch, now: () => NOW, agy: async () => { throw new Error("not signed in"); } });
  const out1 = await q1.read();
  expect(calls).toBe(0);
  expect(out1.map((x) => [x.provider, x.status])).toEqual([["claude", "unavailable"], ["opencode", "unavailable"], ["gemini", "unavailable"]]);
  expect(out1[0]!.note).toContain("Sign in with Claude Code");
  expect(out1[1]!.note).toContain("OpenCode Go");
  expect(out1[2]!.note).toContain("agy");
  expect(out1[0]!.dashboardUrl).toContain("claude.ai");
  expect(out1[1]!.dashboardUrl).toContain("opencode.ai");

  const expired = quotaHome({ claude: { claudeAiOauth: { accessToken: SECRET_CLAUDE, expiresAt: NOW - 1 } }, opencode: null });
  const q2 = new ProviderQuotas({ home: expired, fetch: noFetch, now: () => NOW, agy: async () => JSON.stringify(AGY_JSON) });
  const out2 = await q2.read();
  expect(calls).toBe(0);
  expect(out2[0]!.status).toBe("unavailable");
  expect(out2[0]!.note).toContain("expired");
  const text = JSON.stringify(out2);
  expect(text).not.toContain(SECRET_CLAUDE);
});

test("provider failures and timeouts stay per-provider and never leak raw bodies or credentials", async () => {
  const home = quotaHome({
    claude: { claudeAiOauth: { accessToken: SECRET_CLAUDE, expiresAt: NOW + H } },
    opencode: { type: "key", key: SECRET_OPENCODE },
  });
  const leak = "raw-provider-body " + SECRET_CLAUDE + " " + SECRET_OPENCODE;
  let mode: "fail" | "hang" = "fail";
  const fakeFetch = async (url: string) => {
    if (url.includes("anthropic.com")) return new Response(leak, { status: 500 });
    if (url.includes("opencode.ai")) {
      if (mode === "hang") return new Promise<Response>(() => {});
      throw new Error("connect failed " + leak);
    }
    throw new Error("unexpected URL " + url);
  };
  const q = new ProviderQuotas({ home, timeoutMs: 30, fetch: fakeFetch, now: () => NOW, agy: async () => JSON.stringify(AGY_JSON) });
  const out = await q.read();
  expect(out.map((x) => x.status)).toEqual(["error", "error", "ok"]);
  expect(out[0]!.windows).toEqual([]);
  expect(out[0]!.note).toBe("Anthropic didn't return Claude Code's live quota.");
  expect(out[1]!.note).toBe("Couldn't reach OpenCode for its live quota.");
  const text = JSON.stringify(out);
  for (const s of ["raw-provider-body", SECRET_CLAUDE, SECRET_OPENCODE, "connect failed"]) expect(text).not.toContain(s);
  // A hanging provider times out at the short limit while the others still answer.
  mode = "hang";
  const started = Date.now();
  const hung = await new ProviderQuotas({ home, timeoutMs: 30, fetch: fakeFetch, now: () => NOW + 120_000, agy: async () => JSON.stringify(AGY_JSON) }).read();
  expect(Date.now() - started).toBeLessThan(1500);
  expect(hung.map((x) => x.status)).toEqual(["error", "error", "ok"]);
  expect(hung[1]!.note).not.toContain("timeout");
});

test("unauthorized provider answers are unavailable, and malformed answers are errors", async () => {
  const home = quotaHome({
    claude: { claudeAiOauth: { accessToken: SECRET_CLAUDE, expiresAt: NOW + H } },
    opencode: { type: "key", key: SECRET_OPENCODE },
  });
  const fakeFetch = async (url: string) => new Response(url.includes("anthropic") ? "not json" : "no", { status: url.includes("opencode") ? 401 : 200 });
  const q = new ProviderQuotas({ home, fetch: fakeFetch, now: () => NOW, agy: async () => "not json" });
  const out = await q.read();
  expect(out.map((x) => x.status)).toEqual(["error", "unavailable", "error"]);
  expect(out[1]!.note).toContain("Go subscription");
  const text = JSON.stringify(out);
  expect(text).not.toContain(SECRET_CLAUDE);
  expect(text).not.toContain(SECRET_OPENCODE);
});

test("quota answers are cached for 60 s, concurrent reads share one fetch, and refresh bypasses the cache", async () => {
  const home = quotaHome({
    claude: { claudeAiOauth: { accessToken: SECRET_CLAUDE, expiresAt: NOW + 10 * H } },
    opencode: { type: "key", key: SECRET_OPENCODE },
  });
  let clock = NOW, httpCalls = 0, agyCalls = 0;
  const fetching = async (url: string, init?: RequestInit) => { httpCalls++; return okFetch()(url, init); };
  const q = new ProviderQuotas({ home, fetch: fetching, now: () => clock, agy: async () => { agyCalls++; return JSON.stringify(AGY_JSON); } });
  await Promise.all([q.read(), q.read()]);
  expect([httpCalls, agyCalls]).toEqual([2, 1]);
  clock += 59_000;
  await q.read();
  expect([httpCalls, agyCalls]).toEqual([2, 1]);
  await q.read(true);
  expect([httpCalls, agyCalls]).toEqual([4, 2]);
  clock += 61_000;
  await q.read();
  expect([httpCalls, agyCalls]).toEqual([6, 3]);
});

test("the parsers ignore weird shapes instead of throwing", () => {
  for (const bad of [null, 1, "x", [], { five_hour: null }, { limits: [null] }]) expect(parseClaudeUsage(bad)).toEqual([]);
  for (const bad of [null, {}, { usage: { rolling: { percent: "x" } } }]) expect(parseOpenCodeUsage(bad)).toEqual([]);
  for (const bad of [null, {}, { command: { data: { groups: [{ buckets: [{ remaining_fraction: "x" }] }] } } }]) expect(parseAgyUsage(bad)).toEqual([]);
});
