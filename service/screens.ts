// Screens (3.2): an agent's browser and desktop, to watch and to take over. A screen is named by a key:
// "chat:<space id>" (the space's chat's own agent), "task:<task id>" or "machine:<machine key>" (a real screen).
//   Browser: each space has one headless Chrome on one profile (bin/shepherdr-browser); each chat and task has its own
//   page in it, driven by its own agent-browser session, whose stream (frames out; mouse, keys and touches in) is
//   relayed here from 127.0.0.1 to the page over the app's own connection.
//   Desktop: its screen server's bytes, relayed by service/desktop.ts; bin/shepherdr-desktop says where it listens.
//   "You're driving": Take over sets <name>.you beside the browser's files; the agent's shepherdr-browser AND
//   shepherdr-desktop refuse to act or read while it is there. Hand back (or "I'm done") removes it and tells the agent to
//   look again; ten minutes without input hand back by themselves, and say so.
//   Needs your hands: <name>.hands (the agent asked through its tools), its report "blocked, auth" while a browser
//   or desktop is open, or its latest plain-text ask to sign in, solve a captcha, enter a code or pay (plainTextHands).
//   Skip tells the agent to find another way.
// Another machine's screens (SHEP-347) come through service/link.ts: its helpers run there over the machine's own link
// (ssh or its `via` command), and its browser stream and screen server are forwarded from that machine's 127.0.0.1 to
// this one's. They are view-only until Take over, which sets the same <name>.you there (the agent there is refused).
// Its files can't be read here every few seconds, so the snapshot marks it as the agent's while a page watches it.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DATA, HOME, where } from "./paths.ts";
import { desktopRelay as relayDesktop, vnc, type Bytes, type DesktopCode, type DesktopDriver, type DesktopPage, type DesktopTarget } from "./desktop.ts";
import { forward as linkForward, runThere, type Forward, type Link } from "./link.ts";
import { spawn } from "./spawn.ts";
import { NAME as SECRET_NAME } from "../core/secrets.js";

/** ten minutes without input hand a screen back by themselves (the plan's constant; the page counts the same) */
export const HAND_BACK_MS = 10 * 60_000;
/** an agent that ran a browser or desktop command this recently is "using it now" */
export const ACTIVE_MS = 3 * 60_000;
/** how long a settled Needs your hands stays in the thread ("You did this step") */
export const SETTLED_MS = 60 * 60_000;
const INPUT = new Set(["input_mouse", "input_keyboard", "input_touch"]);

export type ScreenInfo = {
  b?: { url: string; title?: string };
  d?: { of: string; own: boolean; busy?: string };
  active?: boolean;
  driver?: "agent" | "you";
  hands?: { what: string; settled?: "done" | "skip" };
};
/** the page's end of api/screen: JSON text both ways */
export type Page = { send(text: string): void; close(): void; buffered(): number };
/** a message for an agent's terminal: the service delivers it (hc send) */
export type Send = { address: string; text: string };
/** Whose screen a key names. */
export type Who = {
  /** the task's shepherdr.task key ("<slug>#<id>"); none: the space's chat's own agent */
  task?: string;
  /** its space's id on its own machine (bare: "sp12", not "vm/sp12") */
  space: string;
  /** the machine it runs on (null: this one) */
  machine: string | null;
  /** its agent's terminal, to tell it things */
  address?: string | null;
  /** the task's title (a shared desktop says who is using it) */
  title?: string;
  /** its agent reports blocked, auth (OSC 7501) */
  auth?: boolean;
  /** its agent's latest message (a plain-text ask for hands raises the card when a screen is open too) */
  latest?: string | null;
};

// ---- plain-text asks for the person's hands (service/screens.ts) ---------------------------------------------
// An agent that asks the person to sign in, solve a captcha, enter a one-time code or pay in its message, and forgot
// shepherdr-browser/desktop hands: the open screen raises the same Needs your hands card. Code blocks and quoted or
// indented lines are not its ask; normal talk about login/auth code (I fixed the login page) stays out.
const LIST_LINE = /^\s*(?:[-*•]|\d+[.)])\s/;
const HANDS_NEGATED = /\bplease\s+note\b|\bno need\b|\bnot (?:necessary|needed)\b|\b(?:don['’]?t|do not)\s+(?!forget\b)\w+[^.!?]{0,70}\b(?:sign|log|enter|type|solve|complete|captcha|2fa|mfa|verification|payment|pay|checkout|code)\b|\b(?:no longer|never)\s+(?:need|have to|asks?|requires?)\b/i;
const HANDS_CODING = /\b(?:add|implement|support|enable|configure|set\s+up|update|fix|refactor|change|rename|remove|delete|test|build|create)\b[^.!?]{0,60}\b(?:sign[\s-]*in|log[\s-]*in|login|captcha|2fa|mfa|one[- ]time|verification code|payment|checkout|auth)\b/i;
const HANDS_START = /^(?:please\s+|kindly\s+)?(?:sign|log|enter|type|solve|complete|finish|approve|confirm|provide|give|submit|fill|verify|pay|purchase|checkout|handle|pass|do|answer|respond|click|tap|select|get\s+past|get\s+through|deal\s+with|don['’]?t\s+forget\s+to)\b/i;
const HANDS_REQUEST = /\b(?:please|kindly|can you|could you|would you|will you|need(?:s)? you to|require(?:s)? you to|i need you to|we need you to|help me|assist me|go ahead and|take over and|you(?:\s+will|(?:'|’)?ll)?\s+(?:need to|have to|must)|you must|don['’]?t forget to|(?:is|are)\s+(?:asking|prompting)\s+(?:me|us|you)\s+(?:for|to))\b/i;
const HANDS_NEED = /\b(?:i|we)\s+(?:also\s+|still\s+|just\s+)?(?:need|want|require)\s+(?:you\s+to\s+|your\s+|the\s+|a\s+|an\s+|this\s+|that\s+|it\s+|some\s+)/i;
const HANDS_STUCK = /\b(?:stuck|blocked|stopped|held up)\s+(?:on|at|by|waiting for)\b|\b(?:is|are)\s+(?:blocking|holding up|stopping|preventing)\s+(?:me|us)\b/i;
const HANDS_SIGNIN = /\b(?:sign|log)[\s-]*(?:in|into)\b(?!\s+(?:page|form|button|flow|screen|test|tests|bug|error|code|codebase|component|endpoint|handler|redirect|middleware|feature|logic|module|service|api|route|provider|link|field|input|prompt|dialog|modal|popup|banner|wall|method|option|setting|config|documentation|docs|issue|problem|works?|fails?|failed|is|was|are|were)\b)/i;
const HANDS_CAPTCHA = /\b(?:captcha|recaptcha|hcaptcha|turnstile|i['’]?m not a robot|not a robot|verify (?:that )?you(?:'|’)?re (?:a )?human|human verification)\b/i;
const HANDS_CAPTCHA_DO = /\b(?:solv(?:e|ed|ing)|complet(?:e|ed|ing)|enter(?:ed|ing)?|typ(?:e|ed|ing)|fill(?:ed|ing)?(?:\s+in)?|pass(?:ed|ing)?|handl(?:e|ed|ing)|clear(?:ed|ing)?|do(?:es|ne|ing)?|answer(?:ed|ing)?|verify|check(?:ed|ing)?|tick|click|get\s+(?:past|through)|deal\s+with|take\s+care\s+of|finish(?:ed|ing)?|need|want)\b/i;
const HANDS_CODE = /\b(?:2fa|2[- ]?factor|two[- ]factor|mfa|multi[- ]factor|one[- ]time (?:code|password|pin|token)|otp|verification code|security code|confirmation code|authentication code|auth code|sms code|login code|sign[- ]?in code)\b|\bcode\s+(?:(?:was\s+|has\s+been\s+)?sent\s+to|from|on|for)\s+(?:your|the)\s+(?:phone|mobile|email|authenticator|app)\b/i;
const HANDS_CODE_DO = /\b(?:enter(?:ed|ing)?|typ(?:e|ed|ing)|provide[ds]?|give|sent|send|tell|read|share|paste|submit|fill|confirm|use|check|get|need|want)\b/i;
const HANDS_PAYMENT = /\b(?:payment|purchase|checkout|card(?:\s+(?:details|number|info(?:rmation)?))?|credit card|debit card|cvv|cvc|billing(?: details)?|3[- ]?d secure|3ds)\b/i;
const HANDS_PAY_DO = /\b(?:complet(?:e|ed|ing)|finish(?:ed|ing)?|mak(?:e|ing)|made|confirm(?:ed|ing)?|approv(?:e|ed|ing)|submit(?:ted|ting)?|authoriz(?:e|ed|ing)|authoris(?:e|ed|ing)|enter(?:ed|ing)?|provide[ds]?|fill(?:ed|ing)?(?:\s+in)?|purchas(?:e|ed|ing)|buy|need|want|require)\b/i;
const HANDS_PAY_VERB = /\bpay(?:ing)?\s+(?:for|the|my|this|it|now|here|with)\b|\b(?:please|can you|could you|need you to|i need you to)\s+pay\b(?!\s+attention\b)/i;
const HANDS_NOT_OBJECT = /\b(?:captcha|2fa|mfa|two[- ]factor|one[- ]time|verification|security|payment|checkout|card|login|sign[- ]?in|auth)\b(?:\s+[\w-]+){0,3}\s+(?:library|package|module|service|provider|component|tool|plugin|function|class|test|tests|setting|config|option|feature|endpoint|api|handler|codebase|directory|folder|input|field|flow|logic)\b/i;

/** The short "Needs your hands" label when an agent's plain message asks the person to sign in, solve a captcha,
 *  enter a 2FA/one-time code, or complete a payment. Returns null for anything else. */
export function plainTextHands(text: string): string | null {
  // code blocks (fenced or indented) and quoted lines are someone else's words
  const clean = String(text ?? "")
    .replace(/^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))/gm, "")
    .split("\n").filter((l) => l.trim() && !/^\s*>/.test(l) && (LIST_LINE.test(l) || !/^(?: {4}|\t)/.test(l))).join("\n");
  const parts = clean.split(/(?<=[.!?])\s+|\n+/).map((s) => s.replace(/[*_`#]+/g, "").replace(/\s+/g, " ").trim()).filter(Boolean);
  let prev: string | null = null;
  for (const s of parts) {
    if (HANDS_NEGATED.test(s)) { prev = null; continue; }
    const asking = HANDS_START.test(s) || HANDS_REQUEST.test(s) || HANDS_NEED.test(s) || HANDS_STUCK.test(s);
    const coding = HANDS_CODING.test(s);
    const skipKind = HANDS_NOT_OBJECT.test(s);
    const signIn = HANDS_SIGNIN.test(s);
    const captcha = HANDS_CAPTCHA.test(s);
    const code = HANDS_CODE.test(s);
    const pay = HANDS_PAYMENT.test(s) || HANDS_PAY_VERB.test(s);
    const labels: string[] = [];
    const raw: string | null = coding ? null : signIn ? "Sign in" : captcha && !skipKind ? "Solve the captcha"
      : code && !skipKind ? (/\b(?:2fa|2[- ]?factor|two[- ]factor|mfa|multi[- ]factor)\b/i.test(s) ? "Enter the 2FA code" : "Enter the verification code")
      : pay && !skipKind ? "Complete the payment" : null;
    if (raw) {
      if (raw === "Sign in") labels.push(raw);
      else if (raw === "Solve the captcha" && (HANDS_CAPTCHA_DO.test(s) || HANDS_STUCK.test(s))) labels.push(raw);
      else if (raw.startsWith("Enter the") && (HANDS_CODE_DO.test(s) || HANDS_STUCK.test(s))) labels.push(raw);
      else if (raw === "Complete the payment" && (HANDS_PAY_DO.test(s) || HANDS_STUCK.test(s) || HANDS_PAY_VERB.test(s))) labels.push(raw);
    }
    if (asking && labels.length) return labels[0]!;
    // "The page is showing a captcha. Please solve it.": an ask about it/this after the thing it names
    if (asking && !labels.length && prev && /\b(?:it|this|that|one|them|there|help)\b/i.test(s)) return prev;
    if (labels.length) prev = labels[0]!;
    else if (raw && !asking) prev = raw;
    else if (!asking || !prev) prev = null;
  }
  return null;
}
export type Deps = {
  /** a key's owner, from the service's own lists: "chat:<space id>" and "task:<id>"; null: no such */
  who(key: string): Who | null;
  /** the screen key of what shepherdr-browser calls a task ("<slug>#<id>") or a chat ("chat:<space>") on this machine */
  keyOf(who: string): string | null;
  /** this machine's key, as the snapshot names it */
  machine: string;
  /** delivers a message the person didn't trigger with an action (the 10-minute hand back) */
  send?(s: Send): void;
  /** the screens changed (a hand back by itself): build the snapshot again */
  changed?(): void;
  /** a Mac's Screen Sharing password ("VNC viewers may control screen with password"): the secret
   *  SCREEN_SHARING_PASSWORD (Settings › Secrets), never shown */
  password?(): string | undefined | Promise<string | undefined>;
  /** a kept secret's value for typing into a screen: its name and the screen's space (null: none), server-side only;
   *  its value never leaves the service except as keystrokes to the browser or desktop */
  secret?(name: string, space: string | null): Promise<string | undefined>;
  /** the other machines as herdr-core reaches them (hc machine ls) */
  machines?(): Promise<Link[]>;
  /** how another machine is reached (tests give their own) */
  there?: { run: typeof runThere; forward(m: Link, port: number): Forward };
  root?: string;
  browserBin?: string;
  desktopBin?: string;
  /** where "Save a screenshot to the task" puts its pictures */
  shots?: string;
  shared?: boolean;
  driver?: DesktopDriver;
  now?(): number;
  env?: Record<string, string | undefined>;
  /** the screen keys open now (the service keeps their chats' latest messages readable) */
  seen?(keys: string[]): void;
};

export const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-/, "").replace(/-$/, "");
/** agent-browser's session, as bin/shepherdr-browser names it: a name over 32 characters is cut to its last 20 and 8 hex of
 *  its key's sha256 (SHEP-178: a long one overflows agent-browser's socket path) */
export const sessionOf = (key: string, name = safe(key)) =>
  name.length <= 32 ? `shepherdr-${name}` : `shepherdr-${name.slice(-20).replace(/^-+/, "")}-${createHash("sha256").update(key).digest("hex").slice(0, 8)}`;
/** the name its files carry, as bin/shepherdr-browser and bin/shepherdr-desktop make it */
export const nameOf = (w: Pick<Who, "task" | "space">) => (w.task ? safe(w.task) : `chat-${safe(w.space)}`);
/** what Desktop › check answers: it can be shown, or why not */
export type DesktopCheck = { ok: true } | { ok: false; code: DesktopCode; why: string };
/** the secret that holds a Mac's Screen Sharing password (shepherdr-desktop's doctor looks for the same name) */
export const SCREEN_PASSWORD = "SCREEN_SHARING_PASSWORD";
// a take-over of another machine's screen is kept here under this name (its <name>.you is there)
const farName = (key: string) => `@${key}`;
const far = (name: string) => name.startsWith("@");
// (a throwaway service names its own: SHEPHERDR_HERDR_BROWSER / SHEPHERDR_HERDR_DESKTOP, as SHEPHERDR_HC for hc)
const bin = (name: string) => process.env[`SHEPHERDR_${name.toUpperCase().replace(/-/g, "_")}`] || ([join(import.meta.dir, "..", "bin", name), join(HOME, ".local", "bin", name)].find(existsSync) ?? name);

export function createScreens(deps: Deps) {
  const root = deps.root ?? where().browser;
  const now = deps.now ?? Date.now;
  const HB = deps.browserBin ?? bin("shepherdr-browser"), HD = deps.desktopBin ?? bin("shepherdr-desktop");
  const shared = deps.shared ?? process.platform === "darwin";
  const driver = deps.driver ?? vnc;
  const there = deps.there ?? { run: runThere, forward: linkForward };
  const file = (name: string, ext: string) => join(root, name + ext);
  const read = (f: string) => { try { return readFileSync(f, "utf8").trim(); } catch { return ""; } };
  const age = (f: string) => { const st = statSync(f, { throwIfNoEntry: false }); return st ? now() - st.mtimeMs : Infinity; };
  const touch = (f: string) => { const t = new Date(now()); try { utimesSync(f, t, t); } catch { try { mkdirSync(root, { recursive: true, mode: 0o700 }); writeFileSync(f, ""); } catch {} } };
  const drop = (f: string) => { try { rmSync(f, { force: true }); } catch {} };

  /** who drives: name -> the last input's time */
  const driving = new Map<string, { at: number; key: string }>();
  /** each space's pages, as its Chrome lists them: target id -> address and title */
  const tabs = new Map<string, { url: string; title: string }>();
  /** the last frame a page was sent, by name: the small picture in a thread */
  const frames = new Map<string, { at: number; jpeg: Bytes }>();
  /** a Mac's Screen Sharing answers (asked by the sweep) */
  let realScreen = false;

  const local = (w: Who | null): w is Who => !!w && !w.machine;
  const args = (w: Who) => (w.task ? ["--task", w.task, "--space", w.space] : ["--chat", "--space", w.space]);
  /** how its machine is reached now, or why it can't be */
  async function reach(machine: string): Promise<{ ok: true; link: Link } | { ok: false; code: DesktopCode; why: string }> {
    const m = (await deps.machines?.().catch(() => []) ?? []).find((x) => x.name === machine);
    if (!m) return { ok: false, code: "elsewhere", why: `This is on ${machine}, which this machine doesn't reach.` };
    if (m.state && m.state !== "connected") return { ok: false, code: "offline", why: m.state === "needs_login" ? `${machine} needs you to log in again (Settings › Machines).` : `${machine} can't be reached now.` };
    return { ok: true, link: m };
  }
  /** a helper (shepherdr-browser, shepherdr-desktop) on the machine `w` runs on: here, or there over its link */
  async function helper(w: Who | null, argv: string[], env: Record<string, string> = {}, ms = 120_000): Promise<{ code: number; out: string; err: string; offline?: string; unreached?: { code: DesktopCode; why: string } }> {
    if (!w?.machine) return run(argv, env, ms);
    const at = await reach(w.machine);
    if (!at.ok) return { code: 255, out: "", err: at.why, offline: at.why, unreached: at };
    const r = await there.run(at.link, [argv[0]!.replace(/^.*\//, ""), ...argv.slice(1)], { env, ms });
    return { ...r, err: r.err.replace(/^shepherdr-(browser|desktop): /, "") };
  }
  async function run(argv: string[], env: Record<string, string> = {}, ms = 120_000) {
    const p = spawn(argv, { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...(deps.env ?? process.env), ...env } as Record<string, string> });
    const timer = setTimeout(() => p.kill(), ms);
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    await p.exited;
    clearTimeout(timer);
    return { code: p.exitCode ?? 1, out, err: err.trim().replace(/^shepherdr-(browser|desktop): /, "") };
  }
  const json = (s: string) => { try { return JSON.parse(s); } catch { return null; } };
  /** shepherdr-browser as Shepherdr's own: never refused, never counted as the agent's use */
  const hb = (w: Who, rest: string[], env?: Record<string, string>) => helper(w, [HB, "--own", ...args(w), ...rest], env);
  const hd = (key: string, w: Who | null, rest: string[]) => helper(w, [HD, "--own", ...(key.startsWith("machine:") ? ["--machine"] : args(w!)), ...rest], {}, 30_000);
  /** sets or clears <name>.you on another machine, where its agent's shepherdr-browser and shepherdr-desktop look */
  const youThere = (w: Who, on: boolean) => helper(w, ["sh", "-c", `j=$(shepherdr-browser --own "$@" --name) || exit 1
f=$(printf %s "$j" | python3 -c 'import json,os,sys; d=json.load(sys.stdin); print(os.path.join(os.path.dirname(os.path.dirname(d["profile"])), d["name"]))') || exit 1
if [ "$Y" = 1 ]; then mkdir -p "$(dirname "$f")" && touch "$f.you"; else rm -f "$f.you"; fi`, "sh", ...args(w)], { Y: on ? "1" : "0" }, 30_000).catch(() => null);
  /** another machine's screens a page watches now: key -> how many pages */
  const watching = new Map<string, number>();
  const watch = (key: string, d: 1 | -1) => { const n = (watching.get(key) ?? 0) + d; if (n > 0) watching.set(key, n); else watching.delete(key); deps.changed?.(); };

  const isDriving = (name: string) => driving.has(name) || (!far(name) && existsSync(file(name, ".you")));
  const handsOf = (name: string): { what: string; src?: string; settled?: "done" | "skip"; at?: number; for?: string } | null => {
    const h = json(read(file(name, ".hands")));
    return h && typeof h.what === "string" ? h : null;
  };
  /** the plain-text ask on a screen's latest agent message, when one is open and the ask is not settled for that message */
  const askedInWords = (w: Who | null, open: boolean, h: { what: string; settled?: "done" | "skip"; at?: number; for?: string } | null) => {
    if (!w || !open || !w.latest) return null;
    const what = plainTextHands(w.latest);
    if (!what) return null;
    const forMsg = createHash("sha1").update(w.latest).digest("hex");
    if (h?.settled && h.for === forMsg) return null;
    return { what, forMsg };
  };
  const agentActive = (name: string) => Math.min(age(file(name, ".used")), age(file(name, ".dused"))) < ACTIVE_MS;
  /** its page in the space's browser, when that browser runs and it has one */
  const tabOf = (name: string) => {
    const cdp = read(file(name, ".cdp")), sp = read(file(name, ".space"));
    if (!cdp || !sp || cdp !== read(join(root, "spaces", sp + ".cdp"))) return null;
    return tabs.get(read(file(name, ".tab"))) ?? null;
  };
  const holder = () => (shared ? read(join(root, "desktop.holder")) : "");
  const titleOf = (who: string) => { const k = deps.keyOf(who), w = k ? deps.who(k) : null; return w?.title ?? who; };
  const nameOfKey = (key: string) => { if (key.startsWith("machine:")) return key === `machine:${deps.machine}` ? "machine" : null; const w = deps.who(key); return local(w) ? nameOf(w) : w ? farName(key) : null; };
  /** the person's input keeps their take-over fresh: here its file, there (over the link) every two minutes */
  const farTouched = new Map<string, number>();
  function fresh(name: string) {
    const d = driving.get(name);
    if (!d) return;
    if (!far(name)) { if (now() - d.at > 5000) touch(file(name, ".you")); }
    else if (now() - (farTouched.get(name) ?? 0) > 120_000) { farTouched.set(name, now()); const w = deps.who(d.key); if (w) void youThere(w, true); }
    d.at = now();
  }

  function take(name: string, key: string) {
    driving.set(name, { at: now(), key });
    if (!far(name)) return touch(file(name, ".you"));
    farTouched.set(name, now());                     // (screenAction set its file there first)
  }
  /** Ends a take-over and settles what the agent asked for. Returns what to tell the agent, if anything. */
  function release(name: string, key: string, how: "back" | "done" | "skip" | "idle"): Send | undefined {
    const was = isDriving(name), w = key.startsWith("machine:") ? null : deps.who(key);
    const h = far(name) ? null : handsOf(name);
    const declared = h && !h.settled ? h : null;
    const asked = !declared && !far(name) ? askedInWords(w, true, h) : null;
    const open = declared ?? (asked ? { what: asked.what, for: asked.forMsg } : null);
    driving.delete(name);
    if (far(name)) { farTouched.delete(name); const fw = deps.who(key); if (fw) void youThere(fw, false); }
    else drop(file(name, ".you"));
    if (open && how !== "back" && how !== "idle") { try { writeFileSync(file(name, ".hands"), JSON.stringify({ ...open, settled: how, at: Math.floor(now() / 1000) }) + "\n"); } catch {} }
    if (!w?.address) return undefined;
    const again = "Look again (snapshot) before you carry on.";
    const text = how === "skip" ? (open ? `The person skipped the step you asked their hands for ("${open.what}"): they won't do it. Find another way, or say plainly what you can't finish without it.` : "")
      : how === "done" && open ? `The person did the step you asked their hands for ("${open.what}") and handed your browser and desktop back. ${again}`
      : !was ? ""
      : how === "idle" ? `The person had taken over your browser and desktop; it was handed back to you by itself after 10 minutes without input. ${again}`
      : `The person handed your browser and desktop back to you. ${again}`;
    return text ? { address: w.address, text } : undefined;
  }

  /** The snapshot's screens: every key on this machine with a page open, a desktop up, a driver or a call for hands. */
  function screensOf(): Record<string, ScreenInfo> {
    const out: Record<string, ScreenInfo> = {};
    let names: string[] = [];
    try { names = readdirSync(root).filter((f) => f.endsWith(".task")).map((f) => f.slice(0, -5)); } catch {}
    const held = holder();
    for (const name of names) {
      const who = read(file(name, ".task"));
      const key = who ? deps.keyOf(who) : null;
      if (!key) continue;
      const info: ScreenInfo = {};
      const tab = tabOf(name);
      if (tab) info.b = { url: tab.url === "about:blank" ? "" : tab.url, ...(tab.title && tab.title !== tab.url ? { title: tab.title } : {}) };
      if (shared) {
        const waits = age(file(name, ".waits")) < 30_000;
        if (held === who || waits) info.d = { of: deps.machine, own: false, ...(waits && held && held !== who ? { busy: titleOf(held) } : {}) };
      } else if (existsSync(file(name, ".display"))) info.d = { of: deps.machine, own: true };
      const h = handsOf(name), w = deps.who(key), open = !!(info.b || info.d);
      if (h && (!h.settled || now() - (h.at ?? 0) * 1000 < SETTLED_MS)) info.hands = { what: h.what, ...(h.settled ? { settled: h.settled } : {}) };
      else if (w?.auth && open) info.hands = { what: "Sign in" };
      else if (open) {
        const asked = askedInWords(w, open, h);
        if (asked) info.hands = { what: asked.what };
      }
      if (isDriving(name)) info.driver = "you";
      if ((info.b || info.d) && agentActive(name)) { info.active = true; info.driver ??= "agent"; }
      if (info.b || info.d || info.hands || info.driver) out[key] = info;
    }
    // another machine's screen a page watches or the person drives: the agent's until Take over
    for (const key of new Set([...watching.keys(), ...[...driving.entries()].filter(([n]) => far(n)).map(([, d]) => d.key)])) {
      if (out[key]) continue;
      const you = isDriving(farName(key));
      out[key] = { active: true, driver: you ? "you" : "agent" };
    }
    if (shared && realScreen) {
      const k = `machine:${deps.machine}`;
      out[k] = { d: { of: deps.machine, own: false, ...(held ? { busy: titleOf(held) } : {}) }, ...(isDriving("machine") ? { driver: "you" as const } : {}) };
    }
    return out;
  }
  /** the tasks waiting for a Mac's one desktop (the snapshot's Task.waitsDesktop), as screen keys */
  function waiting(): string[] {
    if (!shared) return [];
    let names: string[] = [];
    try { names = readdirSync(root).filter((f) => f.endsWith(".waits")).map((f) => f.slice(0, -6)); } catch {}
    return names.filter((n) => age(file(n, ".waits")) < 30_000).map((n) => deps.keyOf(read(file(n, ".task")))).filter((k): k is string => !!k);
  }
  /** the machines with a real screen whose desktop can be opened (Settings › Machines "Open desktop") */
  const desktops = () => (shared && realScreen ? [deps.machine] : []);

  /** Every few seconds: what each space's Chrome shows, take-overs nobody touched for ten minutes, a real screen. */
  let last = "";
  async function sweep() {
    const seen = new Map<string, { url: string; title: string }>();
    let spaces: string[] = [];
    try { spaces = readdirSync(join(root, "spaces")).filter((f) => f.endsWith(".cdp")); } catch {}
    await Promise.all(spaces.map(async (f) => {
      const port = /^ws:\/\/127\.0\.0\.1:(\d+)\//.exec(read(join(root, "spaces", f)))?.[1];
      if (!port) return;
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
        for (const t of (await r.json()) as any[]) if (t.type === "page") seen.set(String(t.id), { url: String(t.url ?? ""), title: String(t.title ?? "") });
      } catch {}
    }));
    tabs.clear();
    for (const [k, v] of seen) tabs.set(k, v);
    // a flag left by a service that stopped: taken up, counted from when it was last touched
    try {
      for (const f of readdirSync(root)) if (f.endsWith(".you") && !driving.has(f.slice(0, -4))) {
        const name = f.slice(0, -4), key = name === "machine" ? `machine:${deps.machine}` : deps.keyOf(read(file(name, ".task")));
        if (key) driving.set(name, { at: now() - age(file(name, ".you")), key }); else drop(file(name, ".you"));
      }
    } catch {}
    for (const [name, d] of [...driving]) {
      if (now() - d.at < HAND_BACK_MS) continue;
      const send = release(name, d.key, "idle");
      if (send) deps.send?.(send);
    }
    if (shared) realScreen = (json((await hd(`machine:${deps.machine}`, null, ["--state"])).out)?.ok) === true;
    for (const [n, f] of [...frames]) if (now() - f.at > 60_000) frames.delete(n);
    const snap = screensOf();
    deps.seen?.(Object.entries(snap).filter(([, i]) => i.b || i.d).map(([k]) => k));
    const next = JSON.stringify(snap);
    if (next !== last) { last = next; deps.changed?.(); }
  }
  let timer: ReturnType<typeof setInterval> | null = null;
  /** starts the sweep (every 3 s); stop() ends it */
  function start(every = 3000) { if (!timer) { timer = setInterval(() => void sweep().catch(() => {}), every); (timer as any).unref?.(); } void sweep().catch(() => {}); }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  /** the space key a secret is kept under for a screen's owner ("sp1" here, "vmb/sp9" on another machine) */
  const secretSpace = (w: Who | null) => (w ? (w.machine ? `${w.machine}/${w.space}` : w.space) : null);
  /** Resolves a picked secret's name server-side. Invalid or missing names fail cleanly, with no value ever logged or
   *  sent back; the value stays in the service (only keystrokes leave it). */
  async function resolveSecret(w: Who | null, raw: unknown): Promise<{ ok: true; name: string; value: string } | { ok: false; name?: string; error: string }> {
    if (typeof raw !== "string" || !SECRET_NAME.test(raw)) return { ok: false, error: "That secret isn't kept here." };
    let value: string | undefined;
    try { value = await deps.secret?.(raw, secretSpace(w)); } catch { value = undefined; }
    if (typeof value !== "string" || !value) return { ok: false, name: raw, error: "That secret isn't kept here." };
    return { ok: true, name: raw, value };
  }
  /** Typed text for a browser as agent-browser's stream input_keyboard takes it: one down/up per character, with text
   *  for the down event (what the Screen view's own keyboard sends). Never printed or put in a command line. */
  function browserKeyEvents(text: string) {
    const out: Record<string, unknown>[] = [];
    for (const ch of text) {
      if (ch === "\r") continue;                  // CRLF is one Enter, as on a desktop
      const special = ch === "\n" ? { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }
        : ch === "\t" ? { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, text: "\t" } : null;
      const code = special?.code ?? (ch === " " ? "Space" : /^[a-z]$/i.test(ch) ? `Key${ch.toUpperCase()}` : /^[0-9]$/.test(ch) ? `Digit${ch}` : "");
      const base = special ? { key: special.key, code: special.code, windowsVirtualKeyCode: special.windowsVirtualKeyCode, modifiers: 0 }
        : { key: ch, code, modifiers: 0 };
      out.push({ type: "input_keyboard", eventType: "keyDown", ...base, text: special?.text ?? ch });
      out.push({ type: "input_keyboard", eventType: "keyUp", ...base });
    }
    return out;
  }

  /** One page's view of a key's browser (ws api/screen), speaking web/shared/browser.ts. */
  function screenRelay(key: string, page: Page) {
    const w = deps.who(key);
    let ended = false, stream: WebSocket | null = null, looping = false, wake: (() => void) | null = null;
    let state: Record<string, unknown> = { type: "state", driver: "agent", url: "", title: "", connected: false, viewport: { w: 1280, h: 800 } };
    const say = (m: object) => { if (!ended && page.buffered() < 2 << 20) page.send(JSON.stringify(m)); };
    if (!w) {
      say({ ...state, closed: true, error: "There is no such screen." });
      return { message(_raw: string) {}, end() { ended = true; } };
    }
    const name = local(w) ? nameOf(w) : farName(key);
    // another machine's: its stream through a forward to its 127.0.0.1, while this page watches
    let fwd: Forward | null = null, fwdTo = 0;
    if (far(name)) watch(key, 1);
    const streamPort = async (port: number) => {
      if (!w.machine) return port;
      if (fwd && fwdTo === port) return fwd.port;
      fwd?.close();
      const at = await reach(w.machine);
      if (!at.ok) return 0;
      fwd = there.forward(at.link, port);
      fwdTo = port;
      return fwd.port;
    };
    const show = () => say({ ...state, driver: isDriving(name) ? "you" : "agent" });
    const set = (p: Record<string, unknown>) => { state = { ...state, ...p }; show(); };

    async function connect() {
      if (looping) return;
      looping = true;
      while (!ended) {
        const ran = await hb(w!, ["--state"]);
        const st = json(ran.out);
        if (st?.open) {
          const got = json((await hb(w!, ["stream", "status", "--json"])).out)?.data;
          const port = await streamPort(Number(got?.port) || 0);
          if (port && !ended) {
            await new Promise<void>((done) => {
              const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
              stream = ws;
              ws.onopen = () => set({ connected: true, closed: false, error: undefined });
              ws.onmessage = (e) => {
                let m: any;
                try { m = JSON.parse(String(e.data)); } catch { return; }
                if (m.type === "frame") {
                  say(m);
                  if (typeof m.data === "string") frames.set(name, { at: now(), jpeg: new Uint8Array(Buffer.from(m.data, "base64")) });
                } else if (m.type === "tabs") {
                  const t = (m.tabs ?? []).find((x: any) => x.targetId === st.tab) ?? (m.tabs ?? []).find((x: any) => x.active);
                  if (t) set({ url: t.url === "about:blank" ? "" : (t.url ?? state.url), title: t.title ?? "" });
                } else if (m.type === "url") set({ url: String(m.url ?? "") });
                else if (m.type === "status" && m.viewportWidth) set({ viewport: { w: m.viewportWidth, h: m.viewportHeight } });
              };
              ws.onclose = () => { if (stream === ws) stream = null; set({ connected: false }); done(); };
              ws.onerror = () => ws.close();
            });
            continue;
          }
        } else set({ connected: false, closed: true, ...(st ? { error: st.desk ? "The person is signing in on the desktop: see the Desktop tab." : undefined } : { error: ran.offline ?? (ran.code === 127 ? `Shepherdr's browser tool isn't on ${w!.machine ?? "this machine"} yet.` : "shepherdr-browser didn't answer.") }) });
        if (ended) break;
        await new Promise<void>((r) => { wake = r; setTimeout(r, 3000); });
        wake = null;
      }
    }
    void connect();
    /** the person's own command on the page (the address bar, Back, Reload, a paste): opens the browser when it is closed */
    const own = async (rest: string[]) => {
      const r = await hb(w, rest);
      if (!w.machine) touch(join(root, "spaces", safe(w.space) + ".used"));
      if (r.code) set({ error: r.err || "The browser didn't answer." });
      wake?.();
    };
    /** may the person act: they took over, or the agent isn't using it (then it is simply theirs); another
     *  machine's: only once they took over */
    const may = () => isDriving(name) || (!far(name) && !agentActive(name));
    const spaceUsed = join(root, "spaces", safe(w.space) + ".used");
    const bump = () => {
      if (!far(name) && age(spaceUsed) > 30_000) touch(spaceUsed);   // the person's use keeps the space's browser from its idle close
      fresh(name);
    };
    return {
      message(raw: string) {
        if (ended || raw.length > 65_536) return;
        let m: any;
        try { m = JSON.parse(raw); } catch { return; }
        if (m.type === "take") { if (!far(name)) take(name, key); show(); deps.changed?.(); return; }   // another machine's: screen › take sets it there
        if (m.type === "handback") { const s = release(name, key, "back"); if (s) deps.send?.(s); show(); deps.changed?.(); return; }
        if (m.type === "start") return void connect();
        if (m.type === "type-secret") {
          if (!may()) { say({ type: "secret-typed", ok: false, ...(typeof m.name === "string" ? { name: m.name } : {}), error: "Take over to type a secret." }); return; }
          bump();
          const picked = typeof m.name === "string" ? m.name : "";
          void resolveSecret(w, m.name).then((r) => {
            if (ended) return;
            if (!r.ok) return say({ type: "secret-typed", ok: false, ...(r.name ? { name: r.name } : {}), error: r.error });
            if (stream?.readyState !== WebSocket.OPEN) return say({ type: "secret-typed", ok: false, name: r.name, error: "The browser isn't connected yet." });
            try {
              for (const ev of browserKeyEvents(r.value)) stream.send(JSON.stringify(ev));
              say({ type: "secret-typed", ok: true, name: r.name });
            } catch {
              say({ type: "secret-typed", ok: false, name: r.name, error: "The browser isn't connected yet." });
            }
          }).catch(() => { if (!ended) say({ type: "secret-typed", ok: false, ...(picked && SECRET_NAME.test(picked) ? { name: picked } : {}), error: "That secret isn't kept here." }); });
          return;
        }
        if (!may()) return;                       // the agent drives: watching only
        bump();
        if (INPUT.has(m.type)) { if (stream?.readyState === WebSocket.OPEN) stream.send(JSON.stringify(m)); }
        else if (m.type === "text" && typeof m.text === "string" && m.text) void own(["keyboard", "inserttext", m.text]);
        else if (m.type === "go" && typeof m.url === "string" && /^(https?|file|about):/i.test(m.url)) void own(["open", m.url]);
        else if (m.type === "back") void own(["back"]);
        else if (m.type === "forward") void own(["forward"]);
        else if (m.type === "reload") void own(["reload"]);
        else if (m.type === "open") void own(["open", String(state.url || "about:blank")]);
      },
      end() {
        if (ended) return;
        ended = true;
        wake?.();
        stream?.close();
        fwd?.close();
        if (far(name)) watch(key, -1);
      },
    };
  }

  /** Where a key's desktop can be watched (start: its own display is started when it has none), or why it can't. */
  async function desktopOf(key: string, start = true): Promise<DesktopTarget> {
    const machine = key.startsWith("machine:"), w = machine ? null : deps.who(key);
    const fail = (code: DesktopCode, why: string): DesktopTarget => ({ ok: false, code, why });
    if (machine && key !== `machine:${deps.machine}`) return fail("elsewhere", "This desktop is on another machine: open it from a chat or a task there.");
    if (machine && !shared) return fail("no-screen", "This machine has no screen of its own: each agent has its own desktop.");
    if (!machine && !w) return fail("elsewhere", "There is no such screen.");
    const on = w?.machine ?? "this machine";
    const r = await hd(key, w, [start ? "--up" : "--state"]);
    if (r.unreached) return fail(r.unreached.code, r.unreached.why);
    const st = json(r.out);
    if (!st) {
      if (r.code === 127) return fail("no-tool", `Shepherdr's desktop tool isn't on ${on} yet.`);
      if (r.code === 255 && w?.machine) return fail("offline", `${w.machine} can't be reached now.`);
      return fail("start", r.err || "The desktop tool didn't answer.");
    }
    if (!st.ok || !st.port) {
      const why = String(st.why ?? "");
      if (st.driver === "shared") return fail("sharing-off", "Screen Sharing is off on this Mac.");
      if (!why) return fail("starting", "Starting the desktop…");                       // --state: nothing started yet
      if (/has no /.test(why)) return fail("missing", `${on === "this machine" ? "This machine" : on} has no virtual display to show: it needs Xvnc (TigerVNC), or Xvfb with x11vnc.`);
      return fail("start", `The desktop didn't start: ${why}`);
    }
    const password = st.own ? undefined : await deps.password?.();
    const target = { ok: true as const, port: Number(st.port), own: !!st.own, ...(password ? { password } : {}) };
    if (!w?.machine) return target;
    const at = await reach(w.machine);
    if (!at.ok) return fail(at.code, at.why);
    const f = there.forward(at.link, target.port);
    return { ...target, port: f.port, close: f.close };
  }

  /** a display starting for a page that asked (key -> its result once there): the page hears "Starting" meanwhile */
  const starting = new Map<string, { done?: DesktopTarget }>();
  /** Can a key's desktop be shown now (POST api/action screen › check)? Starts its own display when it has none, and
   *  tries the screen's sign-in, so the page can say why not in plain words before it connects. */
  async function desktopCheck(key: string): Promise<DesktopCheck> {
    let t: DesktopTarget;
    const job = starting.get(key);
    if (job && !job.done) return { ok: false, code: "starting", why: "Starting the desktop…" };
    if (job?.done) { starting.delete(key); t = job.done.ok ? await desktopOf(key, false) : job.done; }   // (its forward is closed)
    else {
      t = await desktopOf(key, false);
      if (!t.ok && t.code === "starting") {
        const j: { done?: DesktopTarget } = {};
        starting.set(key, j);
        void desktopOf(key, true).catch((): DesktopTarget => ({ ok: false, code: "start", why: "The desktop didn't start." })).then((d) => { if (d.ok) d.close?.(); j.done = d; });
        return { ok: false, code: "starting", why: "Starting the desktop…" };
      }
    }
    if (!t.ok) return { ok: false, code: t.code, why: t.why };
    try {
      const no = await driver.check?.(t);
      return no ? { ok: false, ...no } : { ok: true };
    } finally { t.close?.(); }
  }
  /** One page's view of a key's desktop (ws api/desktop): the screen server's own bytes; view-only until Take over. */
  function desktopRelay(key: string, page: DesktopPage) {
    const name = nameOfKey(key) ?? "";
    const remote = far(name);
    if (remote) watch(key, 1);
    const gate = {
      driving: () => !!name && (isDriving(name) || (name !== "machine" && !remote && !agentActive(name))),
      input: () => fresh(name),
    };
    const r = relayDesktop(desktopOf(key), page, gate, driver);
    let left = false, ended = false;
    const say = (m: object) => { if (!ended) try { page.text?.(JSON.stringify(m)); } catch {} };
    const control = (raw: string) => {
      let m: any;
      try { m = JSON.parse(raw); } catch { return; }
      if (m?.type !== "type-secret") return;
      const picked = typeof m.name === "string" ? m.name : "";
      const w = key.startsWith("machine:") ? null : deps.who(key);
      void (async () => {
        if (!gate.driving()) return say({ type: "secret-typed", ok: false, ...(SECRET_NAME.test(picked) ? { name: picked } : {}), error: "Take over to type a secret." });
        const res = await resolveSecret(w, m.name);
        if (ended) return;
        if (!res.ok) return say({ type: "secret-typed", ok: false, ...(res.name ? { name: res.name } : {}), error: res.error });
        const ok = r.type?.(res.value) ?? false;
        if (ok) say({ type: "secret-typed", ok: true, name: res.name });
        else say({ type: "secret-typed", ok: false, name: res.name, error: "The desktop isn't connected yet." });
      })().catch(() => { if (!ended) say({ type: "secret-typed", ok: false, ...(SECRET_NAME.test(picked) ? { name: picked } : {}), error: "That secret isn't kept here." }); });
    };
    return {
      message(b: Bytes | ArrayBuffer | string) {
        if (typeof b === "string") return control(b);
        r.message(b);
      },
      end() { ended = true; r.end(); if (remote && !left) { left = true; watch(key, -1); } },
    };
  }

  /** The latest picture of a key's browser (JPEG) or desktop (PNG), for cards and thumbnails; null: nothing to show. */
  async function shotOf(key: string, src: "b" | "d"): Promise<{ type: string; body: Bytes } | null> {
    const name = nameOfKey(key);
    if (!name) return null;
    if (src === "d") {
      if (far(name)) return null;                                   // another machine's: no thumbnail over its link
      const w = key.startsWith("machine:") ? null : deps.who(key);
      const st = json((await hd(key, w, ["--state"])).out);       // a thumbnail never starts a display
      if (!st?.ok || !st.port) return null;
      const body = await driver.shot({ ok: true, port: Number(st.port), own: !!st.own, ...(st.own ? {} : { password: await deps.password?.() }) });
      return body ? { type: "image/png", body } : null;
    }
    const f = frames.get(name);
    if (f && now() - f.at < 4000) return { type: "image/jpeg", body: f.jpeg };
    const w = deps.who(key);
    if (!local(w) || far(name) || !tabOf(name)) return null;
    const tmp = join(root, `.shot-${name}-${now()}.jpg`);
    try {
      const r = await hb(w, ["screenshot", tmp, "--screenshot-format", "jpeg", "--screenshot-quality", "60"]);
      if (r.code || !existsSync(tmp)) return null;
      const jpeg = new Uint8Array(readFileSync(tmp));
      frames.set(name, { at: now(), jpeg });
      return { type: "image/jpeg", body: jpeg };
    } finally { drop(tmp); }
  }

  /** POST api/action {type:"screen", key, op, …}. `send`: a message the service delivers to the agent (hc send). */
  async function screenAction(body: any): Promise<{ ok: boolean; error?: string; path?: string; send?: Send }> {
    const key = String(body?.key ?? ""), op = String(body?.op ?? "");
    if (op === "check") return { ...(await desktopCheck(key)) } as any;
    const name = nameOfKey(key);
    if (!name) return { ok: false, error: "There is no such screen." };
    const w = key.startsWith("machine:") ? null : deps.who(key);
    if (op === "take") {
      // another machine's: its agent there is refused only once <name>.you is set there
      if (far(name) && w) {
        const r = await youThere(w, true);
        if (!r || r.code) return { ok: false, error: r?.offline ?? `Couldn't take over on ${w.machine}${r?.err ? `: ${r.err}` : "."}` };
      }
      take(name, key);
      return { ok: true };
    }
    if (op === "handback" || op === "skip") {
      const send = release(name, key, op === "skip" ? "skip" : body.done ? "done" : "back");
      // the person was signing in on the desktop: the space's own browser starts again, signed in, with its next command
      if (w && !w.machine && existsSync(join(root, "spaces", safe(w.space) + ".desk"))) await hb(w, ["--desk-end"]);
      return { ok: true, ...(send ? { send } : {}) };
    }
    if (op === "shot") {
      const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data ?? ""));
      if (!m || m[2]!.length > 24_000_000) return { ok: false, error: "There is no picture to save." };
      if (far(name)) return { ok: false, error: `A screenshot can be saved for ${w?.machine}'s agent only on ${w?.machine}, for now.` };
      const dir = join(deps.shots ?? join(DATA, "screens"), name);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, `${body.src === "d" ? "desktop" : "browser"}-${new Date(now()).toISOString().replace(/[:.]/g, "-")}.${m[1] === "png" ? "png" : "jpg"}`);
      writeFileSync(path, Buffer.from(m[2]!, "base64"));
      return { ok: true, path, ...(w?.address ? { send: { address: w.address, text: `The person saved a screenshot of your ${body.src === "d" ? "desktop" : "browser"} for you to look at: ${path}` } } : {}) };
    }
    if (op === "desktop") {
      // Open on the desktop instead: a site that refuses an automated browser, opened in a normal one on its desktop
      if (!w) return { ok: false, error: "Open it from a chat's or a task's screen." };
      const url = String(body.url ?? "");
      if (!/^https?:\/\//i.test(url)) return { ok: false, error: "There is no address to open yet." };
      const t = await desktopOf(key);
      if (!t.ok) return { ok: false, error: t.why };
      t.close?.();
      const st = json((await hd(key, w, ["--state"])).out);
      const r = await hb(w, ["--desk", url], st?.display ? { DISPLAY: String(st.display) } : {});
      return r.code ? { ok: false, error: r.err || "Couldn't open it on the desktop." } : { ok: true };
    }
    return { ok: false, error: "Unknown screen action." };
  }

  return { screensOf, waiting, desktops, sweep, start, stop, screenRelay, desktopRelay, desktopOf, desktopCheck, shotOf, screenAction };
}
