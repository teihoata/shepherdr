import { describe, expect, test } from "bun:test";
import {
  ALL_AGENTS,
  NAMES,
  parseDefaults,
  current,
  menuFor,
  argvFor,
  resumeArgv,
  forkArgv,
  freshArgv,
  sessionOf,
  permAcross,
  modelSections,
} from "./agents.js";
import { Conversation, FIND, LOG, records, resultText } from "./chat-log.js";
import { ChatReader, kindOf } from "./chat-reader.js";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliOf } from "./screens.js";
import { choicesFrom } from "./settings.js";
import { commandList } from "./slash.js";
import { authNotice, signInMenu, signInWords } from "../service/sign-in-screen.ts";

// Runs LOG (core/chat-log.js's shell reader) the way ChatReader does: script name "log", then mode, file, args.
const runLog = (mode, file, ...args) => execFileSync("sh", ["-c", LOG, "log", mode, file, ...args.map(String)], { encoding: "utf8" });
const J = (obj) => JSON.stringify(obj);
const ocRec = (over) => J({ _opencode: true, parts: [], data: {}, ...over });

// A tiny OpenCode database (session_v2/session_message/session_part), built by python3 in a temp dir.
function ocDb() {
  const dir = mkdtempSync(join(tmpdir(), "shepherdr-oclog-"));
  const home = join(dir, "home");
  const db = join(home, ".local", "share", "opencode", "opencode.db");
  mkdirSync(join(home, ".local", "share", "opencode"), { recursive: true });
  const py = `
import json, sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.executescript('''
CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, parent_id TEXT, time_created INTEGER, time_updated INTEGER);
CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, data TEXT);
''')
con.execute("INSERT INTO session_v2 VALUES ('ses_test', '/proj', NULL, 1000, 1000)")
con.commit()
`;
  execFileSync("python3", ["-c", py, db]);
  const sql = (code) => execFileSync("python3", ["-c", `import json,sqlite3,sys\ncon=sqlite3.connect(sys.argv[1])\n${code}\ncon.commit()`, db]);
  return { dir, home, db, sql };
}
const ocMsg = (id, type, seq, data) =>
  `con.execute("INSERT INTO session_message VALUES (?,?,?,?,?,?)", (${J(id)}, 'ses_test', ${J(type)}, ${seq}, ${seq * 1000}, json.dumps(${JSON.stringify(data)})))`;
const ocPart = (mid, ord, data) =>
  `con.execute("INSERT INTO session_part VALUES (?,?,?,?)", (${J(mid)}, 'ses_test', ${ord}, json.dumps(${JSON.stringify(data)})))`;

describe("agy and opencode first-party support", () => {
  test("ALL_AGENTS and NAMES include agy and opencode", () => {
    expect(ALL_AGENTS).toEqual(["claude", "codex", "agy", "opencode"]);
    expect(NAMES.agy).toBe("Antigravity");
    expect(NAMES.opencode).toBe("OpenCode");
  });

  test("kindOf and cliOf detect agy and opencode terminals", () => {
    expect(kindOf({ foreground: { name: "agy" } })).toBe("agy");
    expect(kindOf({ status: { app: "antigravity" } })).toBe("agy");
    expect(kindOf({ foreground: { name: "opencode" } })).toBe("opencode");
    expect(cliOf({ foreground: { name: "agy" } })).toBe("agy");
    expect(cliOf({ foreground: { name: "opencode" } })).toBe("opencode");
  });

  test("parseDefaults, menuFor, and current for agy", () => {
    const dflt = parseDefaults("agy", "model\tGemini 4 Neon (Medium)\neffort\tmedium\nmode\tauto\nmodels\tgemini-4-neon-medium\tGemini 4 Neon (Medium)\nmodels\tgemini-5-future\tGemini 5 Future\n");
    expect(dflt.model).toBe("Gemini 4 Neon (Medium)");
    expect(dflt.effort).toBe("medium");
    expect(dflt.mode).toBe("auto");

    const m = menuFor("agy", dflt);
    expect(m.name).toBe("Antigravity");
    expect(m.models.some((x) => x.id === "gemini-4-neon-medium")).toBe(true);
    expect(m.models.some((x) => x.id === "gemini-5-future" && x.name === "Gemini 5 Future")).toBe(true);
    expect(m.perms.map((p) => p.id)).toEqual(["manual", "auto", "accept-edits", "plan", "bypassPermissions"]);

    const cur = current("agy", ["agy", "--model", "gemini-4-neon-high", "--effort", "high", "--mode", "accept-edits"], {}, dflt);
    expect(cur.agent).toBe("agy");
    expect(cur.model).toBe("gemini-4-neon-high");
    expect(cur.effort).toBe("high");
    expect(cur.perm).toBe("accept-edits");
  });

  test("opencode fallback includes free models", () => {
    const m = menuFor("opencode", {});
    expect(m.models.some((x) => x.id === "opencode/iceman-free")).toBe(true);
    expect(m.models.some((x) => x.id === "opencode/deepseek-v4.1-flash-free")).toBe(true);
  });

  test("parseDefaults, menuFor, and current for opencode", () => {
    const dflt = parseDefaults("opencode", "model\topencode-go/kimi-k3.1-pro\nmodels\topencode-go/kimi-k3.1-pro\nmodels\topencode/big-pickle\n");
    expect(dflt.model).toBe("opencode-go/kimi-k3.1-pro");
    expect(dflt.models.map((x) => x.id)).toEqual(["opencode-go/kimi-k3.1-pro", "opencode/big-pickle"]);

    const m = menuFor("opencode", dflt);
    expect(m.name).toBe("OpenCode");
    expect(m.models.map((x) => x.id)).toEqual(["opencode-go/kimi-k3.1-pro", "opencode/big-pickle"]);
    expect(m.perms.map((p) => p.id)).toEqual(["manual", "auto", "plan"]);

    const cur = current("opencode", ["opencode", "mini", "--model", "opencode/big-pickle", "--agent", "plan"], {}, dflt);
    expect(cur.agent).toBe("opencode");
    expect(cur.model).toBe("opencode/big-pickle");
    expect(cur.perm).toBe("plan");
  });

  test("argvFor, resumeArgv, forkArgv, freshArgv, sessionOf for agy", () => {
    const sid = "dce3c381-0088-4ba0-9761-cf2e67b8d8f8";
    const built = argvFor(
      { agent: "agy", model: "gemini-4-neon-high", effort: "high", perm: "accept-edits" },
      { agent: "agy", argv: ["agy", "--sandbox"], session: sid },
    );
    expect(built.resume).toBe(true);
    expect(built.argv).toEqual(["agy", "--sandbox", "--model", "gemini-4-neon-high", "--effort", "high", "--mode", "accept-edits", "--resume", sid]);
    expect(freshArgv("agy", built.argv)).toEqual(["agy", "--sandbox", "--model", "gemini-4-neon-high", "--effort", "high", "--mode", "accept-edits"]);
    expect(resumeArgv("agy", ["agy", "--model", "gemini-4-neon-high"], sid)).toEqual(["agy", "--model", "gemini-4-neon-high", "--resume", sid]);
    expect(forkArgv("agy", ["agy", "--model", "gemini-4-neon-high"], sid)).toEqual(["agy", "--model", "gemini-4-neon-high", "--resume", sid]);
    expect(sessionOf("agy", `/tmp/brain/${sid}/.system_generated/logs/transcript.jsonl`)).toBe(sid);
  });

  test("argvFor, resumeArgv, forkArgv, freshArgv, sessionOf for opencode", () => {
    const sid = "ses_db78ed133ffeiVCOMOY4zNqQAF";
    const built = argvFor(
      { agent: "opencode", model: "opencode-go/kimi-k3.1-pro", perm: "plan" },
      { agent: "opencode", argv: ["opencode", "--standalone"], session: sid },
    );
    expect(built.resume).toBe(true);
    expect(built.argv).toEqual(["opencode", "mini", "--standalone", "--model", "opencode-go/kimi-k3.1-pro", "--agent", "plan", "--session", sid]);
    expect(freshArgv("opencode", built.argv)).toEqual(["opencode", "mini", "--standalone", "--model", "opencode-go/kimi-k3.1-pro", "--agent", "plan"]);
    expect(resumeArgv("opencode", ["opencode", "--auto"], sid)).toEqual(["opencode", "--auto", "--session", sid]);
    expect(forkArgv("opencode", ["opencode", "mini", "--model", "opencode/big-pickle"], sid)).toEqual(["opencode", "mini", "--model", "opencode/big-pickle", "--session", sid, "--fork"]);
    expect(sessionOf("opencode", `/tmp/.local/share/opencode/opencode.db#${sid}`)).toBe(sid);

    const autoBuilt = argvFor({ agent: "opencode", perm: "auto" }, { agent: null, argv: [] });
    // A fresh launch names its own session (created by opencode when it does not exist), so the
    // chat reader binds by cmdline exactly; resume keeps the old session instead (above).
    expect(autoBuilt.argv.slice(0, 3)).toEqual(["opencode", "--auto", "--session"]);
    expect(autoBuilt.argv[3]).toMatch(/^ses_[A-Za-z0-9]{22}$/);
    expect(autoBuilt.resume).toBe(false);
    expect(autoBuilt.base).toEqual(["opencode", "--auto"]);
    const again = argvFor({ agent: "opencode", perm: "auto" }, { agent: null, argv: [] });
    expect(again.argv[3]).not.toBe(autoBuilt.argv[3]);
    expect(freshArgv("opencode", autoBuilt.argv)).toEqual(["opencode", "--auto"]);
  });

  test("opencode's first prompt is not kept flags: resume, fresh and switch drop it", () => {
    const sid = "ses_db78ed133ffeiVCOMOY4zNqQAF";
    // a bare positional prompt is rejected by opencode mini, and --prompt is its spelling: the
    // launch that adds a brief (shepherdr-task's) says it once, so nothing here carries the old
    // one into a resume, a fresh start or a switch's kept flags
    expect(resumeArgv("opencode", ["opencode", "mini", "--model", "opencode/big-pickle", "--prompt", "the brief"], sid))
      .toEqual(["opencode", "mini", "--model", "opencode/big-pickle", "--session", sid]);
    expect(resumeArgv("opencode", ["opencode", "--auto", "-p", "the brief"], sid))
      .toEqual(["opencode", "--auto", "--session", sid]);
    expect(freshArgv("opencode", ["opencode", "--auto", "--prompt=the brief", "--session", sid])).toEqual(["opencode", "--auto"]);
    const switched = argvFor({ agent: "opencode", perm: "auto" },
      { agent: "opencode", argv: ["opencode", "--prompt", "the brief"], session: sid });
    expect(switched.resume).toBe(true);
    expect(switched.argv).toEqual(["opencode", "--auto", "--session", sid]);
    expect(switched.base).toEqual(["opencode", "--auto"]);
  });

  test("permAcross maps permissions across all four agents", () => {
    expect(permAcross("acceptEdits", "agy")).toBe("accept-edits");
    expect(permAcross("accept-edits", "claude")).toBe("acceptEdits");
    expect(permAcross("bypassPermissions", "opencode")).toBe("auto");
    expect(permAcross("read-only", "opencode")).toBe("plan");
  });

  test("modelSections accepts provider/model typed queries", () => {
    const menus = { opencode: menuFor("opencode", {}) };
    const sections = modelSections(menus, "opencode", { pinned: [], recent: [] }, "anthropic/claude-opus-5-5");
    const typed = sections.find((s) => s.key === "typed");
    expect(typed?.rows.some((r) => r.agent === "opencode" && r.id === "anthropic/claude-opus-5-5")).toBe(true);
  });

  test("choicesFrom and commandList include agy and opencode", () => {
    const ch = choicesFrom({}, { claude: true, codex: true, agy: true, opencode: true }, "auto");
    expect(Object.keys(ch.menus)).toEqual(["claude", "codex", "agy", "opencode"]);
    expect(commandList("agy").some((c) => c.name === "model")).toBe(true);
    expect(commandList("opencode").some((c) => c.name === "sessions")).toBe(true);
  });

  test("Conversation parses agy transcript records", () => {
    const conv = new Conversation("agy");
    conv.feed([
      {
        off: 0,
        kind: "J",
        data: JSON.stringify({
          step_index: 0,
          type: "USER_INPUT",
          created_at: "2026-12-05T23:31:20Z",
          content: "<USER_REQUEST>\nHello Antigravity\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nignored",
        }),
      },
      {
        off: 100,
        kind: "J",
        data: JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-05T23:31:21Z",
          model: "gemini-4-neon-medium",
          input_tokens: 1000,
          output_tokens: 50,
          tool_calls: [{ name: "read_file", args: { Path: "/tmp/foo.ts" } }],
        }),
      },
      {
        off: 200,
        kind: "J",
        data: JSON.stringify({
          step_index: 2,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-05T23:31:22Z",
          model: "gemini-4-neon-medium",
          content: "Done reading!",
        }),
      },
    ]);
    expect(conv.items.map((x) => x.kind)).toEqual(["user", "tools", "agent"]);
    expect(conv.items[0].text).toBe("Hello Antigravity");
    expect(conv.items[1].steps[0].kind).toBe("read");
    expect(conv.items[2].text).toBe("Done reading!");
    expect(conv.meta.model).toBe("gemini-4-neon-medium");
    expect(conv.meta.used).toBe(1050);
  });

  test("Conversation parses opencode records", () => {
    const conv = new Conversation("opencode");
    conv.feed([
      {
        off: 4,
        kind: "J",
        data: JSON.stringify({
          _opencode: true,
          id: "msg_1",
          type: "user",
          seq: 4,
          time_created: 1796511706981,
          data: { text: "Hello OpenCode" },
          parts: [],
        }),
      },
      {
        off: 7,
        kind: "J",
        data: JSON.stringify({
          _opencode: true,
          id: "msg_2",
          type: "assistant",
          seq: 7,
          time_created: 1796511707022,
          data: { model: { providerID: "opencode-go", id: "kimi-k3.1-pro" } },
          parts: [
            { type: "reasoning", text: "Thinking..." },
            { type: "tool", id: "call_1", name: "read", state: { status: "completed", input: { path: "README.md" } } },
            { type: "text", text: "Hi from OpenCode!" },
          ],
        }),
      },
      {
        off: 15,
        kind: "J",
        data: JSON.stringify({
          _opencode: true,
          id: "msg_3",
          type: "idle",
          seq: 15,
          time_created: 1796511709418,
          data: { outcome: "succeeded" },
          parts: [],
        }),
      },
    ]);
    // Reasoning with text is shown (the TUI shows it), between the user's message and its tool.
    expect(conv.items.map((x) => x.kind)).toEqual(["user", "agent", "tools", "agent"]);
    expect(conv.items[0].text).toBe("Hello OpenCode");
    expect(conv.items[1].text).toBe("Thinking...");
    expect(conv.items[2].steps[0].kind).toBe("read");
    expect(conv.items[3].text).toBe("Hi from OpenCode!");
    expect(conv.meta.model).toBe("opencode-go/kimi-k3.1-pro");
  });

  test("sign-in detection handles agy and opencode", () => {
    const agyNeed = signInMenu("agy", "Please sign in with Google to continue");
    expect(agyNeed?.cli).toBe("Antigravity");
    expect(signInWords(agyNeed).how).toContain("Antigravity");

    const ocNeed = authNotice("opencode", "Not authenticated. Run opencode auth login.");
    expect(ocNeed?.cli).toBe("OpenCode");
    expect(signInWords(ocNeed).how).toContain("opencode auth login");
  });

  test("opencode: streamed text and a late tool completion arrive whole, once (two tails)", async () => {
    const { dir, db, sql } = ocDb();
    try {
      sql([
        ocMsg("m1", "user", 1, { text: "hi there" }),
        ocMsg("m2", "assistant", 2, { model: { providerID: "opencode", id: "big-pickle" } }),
        ocPart("m2", 0, { type: "text", text: "Hello wor" }),
        ocPart("m2", 1, { type: "tool", id: "call_1", name: "shell", state: { status: "running", input: { command: "echo done" }, content: [] } }),
      ].join("\n"));
      const file = `${db}#ses_test`;
      // The real LOG tail, unfinished: its end must not pass the streaming message.
      const head1 = runLog("tail", file, 0).split("\n")[0];
      expect(head1).toBe("T 2 0 1");
      // The reader over the same LOG, as the service drives it.
      const io = { sh: async (_s, args) => ({ code: 0, stdout: runLog(args[1], args[2], ...args.slice(3)) }) };
      const reader = new ChatReader(io, "here");
      reader.fixed(file, "opencode");
      await reader.pull();
      const said = () => reader.conv.items.filter((x) => x.kind === "agent").map((x) => x.text);
      expect(said()).toEqual(["Hello wor"]);
      expect(reader.conv.items.find((x) => x.kind === "user")?.text).toBe("hi there");
      // The text finishes growing and the tool completes, after seq 2 was already read.
      sql([
        `con.execute("UPDATE session_part SET data=? WHERE message_id='m2' AND ordinal=0", (json.dumps({"type":"text","text":"Hello world"}),))`,
        `con.execute("UPDATE session_part SET data=? WHERE message_id='m2' AND ordinal=1", (json.dumps({"type":"tool","id":"call_1","name":"shell","state":{"status":"completed","input":{"command":"echo done"},"content":[{"type":"text","text":"done\\n"}],"metadata":{"exit":0}}}),))`,
        `con.execute("UPDATE session_message SET data=? WHERE id='m2'", (json.dumps({"model":{"providerID":"opencode","id":"big-pickle"},"finish":"stop"}),))`,
      ].join("\n"));
      await reader.pull();
      expect(said()).toEqual(["Hello world"]);
      const step = reader.conv.items.find((x) => x.kind === "tools")?.steps[0];
      expect(step?.kind).toBe("run");
      expect(step?.out).toBe(2);
      expect(reader.conv.open.size).toBe(0);
      // A further tail re-reads the wing (identical): still once, still closed.
      await reader.pull();
      expect(said()).toEqual(["Hello world"]);
      expect(reader.conv.items.filter((x) => x.kind === "tools")).toHaveLength(1);
      // Opening the tool row fetches its output from the DB.
      const out = runLog("results", file, 2);
      const line = out.split("\x1e")[1].split("\n").slice(1).join("\n");
      expect(resultText(line, "call_1")).toBe("done");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("opencode: reasoning text shows, empty encrypted reasoning does not; commentary survives", () => {
    const conv = new Conversation("opencode");
    conv.feed([
      { off: 1, kind: "J", data: ocRec({ id: "m1", type: "assistant", seq: 1, time_created: 1000, parts: [
        { type: "reasoning", text: "I should check the file first." },
        { type: "reasoning", text: "", native: { reasoningDetails: [{ type: "reasoning.encrypted", data: "zzz" }] } },
        { type: "text", text: "Checking now.", native: { phase: "commentary" } },
      ] }) },
      { off: 2, kind: "J", data: ocRec({ id: "m2", type: "assistant", seq: 2, time_created: 2000, parts: [
        { type: "reasoning", text: "", native: { reasoningDetails: [{ type: "reasoning.encrypted", data: "zzz" }] } },
      ] }) },
    ]);
    const agents = conv.items.filter((x) => x.kind === "agent");
    expect(agents).toHaveLength(1);
    expect(agents[0].text).toBe("I should check the file first.\n\nChecking now.");
    expect(conv.doing).toBe("Thinking");
  });

  test("opencode: synthetic background results show, bookkeeping hidden, model-switched updates meta", () => {
    const conv = new Conversation("opencode");
    conv.feed([
      { off: 1, kind: "J", data: ocRec({ id: "m1", type: "synthetic", seq: 1, time_created: 1000,
        data: { metadata: { source: "shell", shellID: "sh_1", state: "completed" }, text: '<shell id="sh_1" state="completed" command="ls">\nfile-a\nfile-b\n</shell>' } }) },
      { off: 2, kind: "J", data: ocRec({ id: "m2", type: "synthetic", seq: 2, time_created: 2000,
        data: { metadata: { source: "subagent", childID: "ses_child" }, text: '<subagent sessionID="ses_child" state="completed" description="look">\nFound the bug in parser.js.\n</subagent>' } }) },
      { off: 3, kind: "J", data: ocRec({ id: "m3", type: "synthetic", seq: 3, time_created: 3000,
        data: { text: "The server restarted while you were working." } }) },
      { off: 4, kind: "J", data: ocRec({ id: "m4", type: "system", seq: 4, time_created: 4000,
        data: { metadata: { notice: "instructions" }, text: "Tool catalog changed." } }) },
      { off: 5, kind: "J", data: ocRec({ id: "m5", type: "model-switched", seq: 5, time_created: 5000,
        data: { model: { id: "deepseek-v4.1-flash", providerID: "opencode-go" } } }) },
    ]);
    expect(conv.items.map((x) => x.text)).toEqual(["file-a\nfile-b", "Found the bug in parser.js."]);
    expect(conv.meta.model).toBe("opencode-go/deepseek-v4.1-flash");
  });

  test("opencode: the question tool is an ask, closed by its answer in the terminal", () => {
    const conv = new Conversation("opencode");
    const ask = (off, seq, state) => ({ off, kind: "J", data: ocRec({ id: `m${seq}`, type: "assistant", seq, time_created: seq * 1000, parts: [
      { type: "tool", id: "call_q", name: "question", state },
    ] }) });
    const input = { questions: [{ question: "Which database?", header: "DB", options: [{ label: "Postgres" }, { label: "SQLite" }] }] };
    conv.feed([ask(1, 1, { status: "running", input })]);
    expect(conv.items).toHaveLength(1);
    expect(conv.items[0].kind).toBe("ask");
    expect(conv.items[0].text).toBe("Which database?");
    expect(conv.doing).toBe("Asking you something");
    conv.feed([ask(1, 1, { status: "completed", input,
      content: [{ type: "text", text: 'User has answered your questions: "Which database?"="Postgres".' }],
      metadata: { answers: [["Postgres"]] } })]);
    expect(conv.items).toHaveLength(1);
    expect(conv.items[0].closed).toBe("answered");
    expect(conv.doing).not.toBe("Asking you something");
  });

  test("opencode: a shell send to another agent is a sent item, delivered", () => {
    const conv = new Conversation("opencode");
    conv.feed([
      { off: 1, kind: "J", data: ocRec({ id: "m1", type: "assistant", seq: 1, time_created: 1000, parts: [
        { type: "tool", id: "call_s", name: "shell", state: { status: "completed",
          input: { command: 'shepherdr-task tell-assistant vm/sp1 "ship it please"' },
          content: [{ type: "text", text: "Delivered to vm/sp1" }], metadata: { exit: 0 } } },
      ] }) },
    ]);
    const sentItem = conv.items.find((x) => x.kind === "sent");
    expect(sentItem).toMatchObject({ to: "vm/sp1", text: "ship it please", how: "assistant", state: "delivered" });
    const step = conv.items.find((x) => x.kind === "tools")?.steps[0];
    expect(step?.kind).toBe("run");
    expect(step?.out).toBe(1);
  });

  test("opencode: FIND binds the process's own session, not a child's or an older one", () => {
    if (!existsSync("/proc/self/stat")) return; // Linux only (this machine's /proc); macOS has no /proc to read.
    const { dir, home, db, sql } = ocDb();
    const proj = join(dir, "proj");
    mkdirSync(proj, { recursive: true });
    const sleeper = spawn("sleep", ["20"], { cwd: proj });
    try {
      const stat = readFileSync(`/proc/${sleeper.pid}/stat`, "utf8");
      const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
      const btime = Number(/^btime (\d+)/m.exec(readFileSync("/proc/stat", "utf8"))[1]);
      const startMs = Math.floor((btime + ticks / 100) * 1000);
      const real = realpathSync(proj);
      sql([
        `con.execute("INSERT INTO session_v2 VALUES ('ses_old', ?, NULL, ?, ?)", (${J(real)}, ${startMs - 100000}, ${startMs + 9500}))`,
        `con.execute("INSERT INTO session_v2 VALUES ('ses_own', ?, NULL, ?, ?)", (${J(real)}, ${startMs + 1000}, ${startMs + 2000}))`,
        `con.execute("INSERT INTO session_v2 VALUES ('ses_child', ?, 'ses_own', ?, ?)", (${J(real)}, ${startMs + 3000}, ${startMs + 9000}))`,
        `con.execute("INSERT INTO session_v2 VALUES ('ses_other', '/elsewhere', NULL, ?, ?)", (${startMs + 4000}, ${startMs + 9900}))`,
      ].join("\n"));
      const out = execFileSync("sh", ["-c", FIND, "chat", "opencode", String(sleeper.pid)], {
        encoding: "utf8", env: { ...process.env, HOME: home },
      }).trim();
      expect(out).toBe(`${db}#ses_own`);
    } finally {
      sleeper.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("agy: thinking with tool calls shows, a GENERIC result closes the step, errors show", () => {
    const conv = new Conversation("agy");
    const generic = { step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", created_at: "2026-12-05T23:31:22Z",
      content: "Created At: 2026-12-06T12:31:22+13:00\nCompleted At: 2026-12-06T12:31:23+13:00\nCreated At: 2026-12-06T12:31:22+13:00\nCompleted At: 2026-12-06T12:31:23+13:00\nthe file's body" };
    conv.feed([
      { off: 0, kind: "J", data: J({ step_index: 0, type: "USER_INPUT", created_at: "2026-12-05T23:31:20Z", content: "<USER_REQUEST>\nlook\n</USER_REQUEST>" }) },
      { off: 100, kind: "J", data: J({ step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-05T23:31:21Z",
        thinking: "Let me read that file first.",
        tool_calls: [{ name: "read_file", args: { Path: "/tmp/foo.ts" } }] }) },
      { off: 200, kind: "J", data: J(generic) },
      { off: 300, kind: "J", data: J({ step_index: 3, source: "SYSTEM", type: "ERROR_MESSAGE", status: "DONE", created_at: "2026-12-05T23:31:23Z", error: "API error: stream reset" }) },
    ]);
    expect(conv.items.map((x) => x.kind)).toEqual(["user", "agent", "tools", "error"]);
    expect(conv.items[1].text).toBe("Let me read that file first.");
    const step = conv.items[2].steps[0];
    expect(step.kind).toBe("read");
    expect(step.out).toBe(200);
    expect(conv.items[3].text).toContain("stream reset");
    expect(resultText(J(generic), step.id)).toBe("the file's body");
  });

  test("LOG keeps agy GENERIC and ERROR_MESSAGE lines, drops SYSTEM_MESSAGE", () => {
    const dir = mkdtempSync(join(tmpdir(), "shepherdr-agylog-"));
    try {
      const file = join(dir, "transcript.jsonl");
      const lines = [
        { step_index: 0, type: "USER_INPUT", created_at: "2026-12-05T00:00:00Z", content: "hi" },
        { step_index: 1, type: "SYSTEM_MESSAGE", created_at: "2026-12-05T00:00:01Z", content: "bookkeeping" },
        { step_index: 2, type: "PLANNER_RESPONSE", created_at: "2026-12-05T00:00:02Z", thinking: "t", tool_calls: [{ name: "read_file", args: {} }] },
        { step_index: 3, type: "GENERIC", status: "DONE", created_at: "2026-12-05T00:00:03Z", content: "result words" },
        { step_index: 4, type: "ERROR_MESSAGE", status: "DONE", created_at: "2026-12-05T00:00:04Z", error: "boom" },
      ].map((x) => J(x)).join("\n") + "\n";
      writeFileSync(file, lines);
      const { records: recs } = { records: records(runLog("tail", file, 0)).records };
      const types = recs.map((r) => JSON.parse(r.data).type);
      expect(types).toEqual(["USER_INPUT", "PLANNER_RESPONSE", "GENERIC", "ERROR_MESSAGE"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("opencode results-on-open caps a huge tool output", () => {
    const big = "x".repeat(90000);
    const rec = ocRec({ id: "m1", type: "assistant", seq: 1, time_created: 1000, parts: [
      { type: "tool", id: "call_b", name: "shell", state: { status: "completed", input: { command: "yes" }, content: [{ type: "text", text: big }], metadata: { exit: 0 } } },
    ] });
    const text = resultText(rec, "call_b");
    expect(text.length).toBeLessThan(200);
    expect(text.startsWith("x".repeat(50))).toBe(true);
  });
});
