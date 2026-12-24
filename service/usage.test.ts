// The Usage view's numbers (service/usage.ts): Claude Code's logs in a throwaway folder, made-up sessions only.
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelName, spaceFor, UsageLogs } from "./usage.ts";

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
