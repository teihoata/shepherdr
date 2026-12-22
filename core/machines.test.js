import { expect, test } from "bun:test";
import { planRows, meterWords, windowWords, whyWords, freshWords, healthReadWords, noHealthWords, noPlanWords, cliTitle, readOld,
  meterSub, healthErrorWords, healthMeters, overflowWords, span } from "./machines.js";

const NOW = Date.UTC(2026, 10, 4, 12, 0);
const health = { cpu: 12, load: 0.5, cores: 8, memory: 40, mem_used: 8 * 2 ** 30, mem_total: 32 * 2 ** 30, disk: 22, disks: [{ path: "/", pct: 22, free_gb: 300 }] };

test("a machine's meter says its health, then each plan's least left", () => {
  const s = { health, limits: { claude: { state: "ok", at: NOW, windows: [{ name: "5-hour", used: 30, resets_at: NOW + 3600e3 }, { name: "Weekly", used: 81 }] } } };
  expect(meterWords(s)).toBe("CPU 12% · Memory 40% · Disk 22% · Claude Code 19% left");
});

test("the meters say New tasks wait when shepherdr-task holds them: sustained load, memory pressure", () => {
  const level = (name, over, hold) => healthMeters({ health: { ...health, ...over }, hold }).find((m) => m.name === name).level;
  expect(level("CPU", { load: 9, load5: 1 })).toBe("ok");
  expect(level("CPU", { load: 9, load5: 7 })).toBe("busy");
  expect(level("CPU", { load: 9 })).toBe("busy");   // a machine on an older version sends no load5
  expect(level("CPU", { load: 9, load5: 9 }, { start_load: null })).toBe("ok");
  expect(level("Memory", { mem_pressure_avg60: 23.4 })).toBe("busy");
  expect(level("Memory", { mem_pressure_avg60: 10 })).toBe("ok");
  expect(level("Memory", { mem_pressure_avg60: null })).toBe("ok");
  expect(level("Memory", { mem_pressure_avg60: 23.4 }, { start_memory: null })).toBe("ok");
  expect(healthMeters({ health: { ...health, mem_pressure_avg60: 23.4 } })[1].detail).toBe("8 GB of 32 GB · Programs waited on it 23% of the last minute");
});

test("a task that moved to another machine, or couldn't: where to, or why", () => {
  const from = "laptop";
  expect(overflowWords(undefined)).toBe(null);
  expect(overflowWords({ from, to: "desktop", ref: "APP-4" })).toBe("laptop is busy · moved to desktop");
  expect(overflowWords({ from, to: "desktop" })).toBe("laptop is busy · moving to desktop");
  expect(overflowWords({ from: null, to: "desktop", ref: "APP-4" })).toBe("This computer is busy · moved to desktop");
  expect(overflowWords({ from, tried: { desktop: { code: "busy", why: "desktop's CPU is 200% busy." } } })).toBe("laptop is busy · desktop can't take it: it's busy too");
  expect(overflowWords({ from, tried: { desktop: { code: "unreachable" }, vm: { code: "refused", why: "Its Shepherdr needs an update." } } }))
    .toBe("laptop is busy · desktop can't take it: it can't be reached · vm can't take it: Its Shepherdr needs an update");
  expect(overflowWords({ from, stays: { code: "in-folder", why: "It works in the folder itself, not in a worktree of its own." } }))
    .toBe("laptop is busy · It works in the folder itself, not in a worktree of its own");
});

test("an agent with no usage source says so; one with a source is never listed twice", () => {
  const rows = planRows({ limits: {}, agents: [{ key: "pi", name: "Pi" }, { key: "claude", name: "Claude Code" }] });
  expect(rows).toEqual([{ cli: "pi", name: "Pi", none: true }]);
});

test("the details' words, as the window's popup says them", () => {
  expect(freshWords(NOW - 5000, false, NOW)).toBe("Updated just now");
  expect(freshWords(NOW - 5 * 60e3, false, NOW)).toBe("Updated 5m ago");
  expect(freshWords(NOW, true, NOW)).toBe("Updating…");
  expect(healthReadWords({ error: "x" }, NOW)).toBe("Couldn't read it now");
  expect(healthReadWords({ at: NOW - 120e3 }, NOW)).toBe("Read 2m ago");
  expect(noHealthWords({ error: "timed out" })).toBe("Couldn't read it: timed out");
  expect(noPlanWords({ limitsAt: 1 })).toBe("No agent CLIs here.");
  expect(noPlanWords({})).toBe("Reading plan usage…");
  expect(whyWords({ state: "signed-out" })).toBe("Not signed in on this machine.");
  expect(whyWords({ state: "no-plan" })).toBe("No plan limits: not signed in to a subscription.");
  expect(cliTitle({ name: "Codex", read: { plan: "pro" } })).toBe("Codex · Pro");
  expect(readOld({ at: NOW - 20 * 60e3 }, NOW)).toBe(true);
  expect(meterSub({ detail: "Load 9.0 on 8 cores", level: "over" })).toBe("Load 9.0 on 8 cores · Over its alert limit");
  expect(healthErrorWords("No answer")).toBe("Couldn't read its health: No answer");
  expect(span(3 * 3600e3 + 10 * 60e3)).toBe("3h 10m");
});

test("a plan window: its numbers and refill, or that it refilled since", () => {
  const w = windowWords({ name: "Weekly", used: 81.4, resets: "Nov 9" }, NOW);
  expect(w).toEqual({ name: "Weekly", pct: 19, level: "busy", words: "19% left · 81% used", refill: "Refills Nov 9" });
  expect(windowWords({ name: "5-hour", used: 10 }, NOW).refill).toBe("No refill time reported");
  expect(windowWords({ name: "5-hour", used: 10, resets_at: NOW - 1 }, NOW).dead).toMatch(/^5-hour: refilled .+, not read since\.$/);
});
