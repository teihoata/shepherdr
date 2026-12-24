// /usage, /stats and /cost never reach Claude Code: its panel would swallow every message after it. A message sent while
// such a panel is open is refused, and no key is pressed. A fake hc keeps every call.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = mkdtempSync(join(tmpdir(), "shep-usage-send-")), CALLS = join(DIR, "calls"), SCREEN = join(DIR, "screen");
mkdirSync(join(DIR, "bin"));
writeFileSync(join(DIR, "bin", "hc"), `#!/bin/sh\necho "$*" >> "${CALLS}"\n[ "$1" = read ] && cat "${SCREEN}"\nexit 0\n`, { mode: 0o755 });
const was = process.env.SHEPHERDR_HC;
let act: typeof import("./actions.ts").act;
beforeAll(async () => { process.env.SHEPHERDR_HC = join(DIR, "bin", "hc"); ({ act } = await import("./actions.ts")); });
afterAll(() => { if (was === undefined) delete process.env.SHEPHERDR_HC; else process.env.SHEPHERDR_HC = was; });

const BOX = "● hi\n────\n❯ \n────\n  ⏵⏵ auto mode on";
const PANEL = "❯ /usage\n▔▔▔▔\n  Settings  Status   Config   Usage   Stats\n\n  ←/→ to switch · d to show day · w to show week · esc to close";
function world(app: string | null, screen = BOX) {
  writeFileSync(CALLS, "");
  writeFileSync(SCREEN, screen);
  const sent: string[] = [];
  const hub: any = { terminals: new Map(app ? [["t1", { address: "t1", state: "live", status: { app, state: "idle" }, labels: {} }]] : []), front: async () => "agent",
    send: async (_a: string, text: string) => { sent.push(text); return { code: 0, stdout: '{"started":true}', stderr: "" }; } };
  const compat: any = { addrOf: () => (app ? "t1" : null), taskOf: () => null, reader: () => null, tasksFor: () => [], noteSend() {} };
  return { sent, calls: () => readFileSync(CALLS, "utf8"), say: (text: string, chat = "p:sp1") => act(hub, { type: "send", chat, text }, compat) };
}

test("the usage commands answer with the view, and nothing is typed", async () => {
  for (const chat of ["p:sp1", "SHOP-1/worker"]) for (const text of ["/usage", " /stats ", "/cost"]) {
    const w = world("claude-code");
    expect(await w.say(text, chat)).toEqual({ ok: true, view: "usage" });
    expect([w.sent, w.calls()]).toEqual([[], ""]);
  }
});

test("a space without its agent doesn't start one for /usage", async () => {
  expect(await world(null).say("/usage")).toEqual({ ok: true, view: "usage" });
});

test("other words, and another CLI's /usage, go to the agent as typed", async () => {
  for (const [app, text] of [["claude-code", "/usage is stuck"], ["claude-code", "/context"], ["codex", "/usage"]]) {
    const w = world(app);
    expect(await w.say(text)).toMatchObject({ ok: true });
    expect(w.sent).toEqual([text]);
  }
});

test("a message while Claude Code's panel is open is refused with why; no key is pressed", async () => {
  const w = world("claude-code", PANEL);
  await expect(w.say("hello")).rejects.toThrow("Press Esc in its terminal");
  expect(w.sent).toEqual([]);
  expect(w.calls()).not.toMatch(/^(keys|interrupt)/m);
  // the words in a reply are no panel while the box shows
  const t = world("claude-code", `● Press esc to close\n${BOX}`);
  await t.say("hello");
  expect(t.sent).toEqual(["hello"]);
});
