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
import { Conversation } from "./chat-log.js";
import { kindOf } from "./chat-reader.js";
import { cliOf } from "./screens.js";
import { choicesFrom } from "./settings.js";
import { commandList } from "./slash.js";
import { authNotice, signInMenu, signInWords } from "../service/sign-in-screen.ts";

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
    expect(autoBuilt.argv).toEqual(["opencode", "--auto"]);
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
    expect(conv.items.map((x) => x.kind)).toEqual(["user", "tools", "agent"]);
    expect(conv.items[0].text).toBe("Hello OpenCode");
    expect(conv.items[1].steps[0].kind).toBe("read");
    expect(conv.items[2].text).toBe("Hi from OpenCode!");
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
});
