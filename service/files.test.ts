import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import * as files from "./files.ts";
import { LINKS_JS } from "./artifact-links.ts";

// the helper as herdr-core runs it, here (machine.exec: argv, stdin in base64, output in base64)
const hub: any = { call: async (_m: string, p: any) => {
  const pr = Bun.spawn(p.argv, { stdin: p.input ? Buffer.from(p.input, "base64") : "ignore", stdout: "pipe", stderr: "pipe" });
  const [o, e] = [await new Response(pr.stdout).arrayBuffer(), await new Response(pr.stderr).arrayBuffer()];
  return { code: await pr.exited, stdout: Buffer.from(o).toString("base64"), stderr: Buffer.from(e).toString("base64") };
} };
const top = mkdtempSync(join(tmpdir(), "shep-files-")), root = join(top, "space");
mkdirSync(join(root, "src", "lib"), { recursive: true });
mkdirSync(join(root, ".git"));
mkdirSync(join(top, "private"));
writeFileSync(join(top, "private", "key.txt"), "secret");
writeFileSync(join(root, "src", "a.ts"), "export const a = 1\n");
symlinkSync("../private", join(root, "out"));
symlinkSync("src", join(root, "in"));
const at = { folder: root, machine: null };

test("a folder lists folders first, .git left out, a link out of the folder marked and never followed", async () => {
  expect(await files.list(hub, at, "")).toEqual({ entries: [{ name: "in", kind: "dir" }, { name: "src", kind: "dir" }, { name: "out", kind: "link" }] });
  expect((await files.list(hub, at, "out")).error).toContain("leads out");
  expect((await files.read(hub, at, "out/key.txt")).error).toBeDefined();
  expect((await files.read(hub, at, "in/a.ts")).text).toBe("export const a = 1\n");
  expect(() => files.relPath("../private/key.txt")).toThrow();
  expect(() => files.relPath("/etc/passwd")).toThrow();
  const r = await files.file(hub, at, "out/key.txt", true);
  expect(r.status).toBe(404);
});

test("a dropped file goes in its folder, asks before replacing, and a drag moves it", async () => {
  expect(await files.put(hub, at, "src", new File(["hi"], "note.txt"), false)).toEqual({ ok: true });
  expect(await files.put(hub, at, "src", new File(["again"], "note.txt"), false)).toEqual({ exists: true });
  expect(await files.put(hub, at, "src", new File(["again"], "note.txt"), true)).toEqual({ ok: true });
  expect(readFileSync(join(root, "src", "note.txt"), "utf8")).toBe("again");
  expect((await files.put(hub, at, "out", new File(["x"], "x.txt"), false)).error).toBeDefined();
  expect(existsSync(join(top, "private", "x.txt"))).toBe(false);
  expect(await files.move(hub, at, "src/note.txt", "src/lib")).toEqual({ ok: true });
  expect(existsSync(join(root, "src", "lib", "note.txt"))).toBe(true);
  expect((await files.move(hub, at, "src", "src/lib")).error).toContain("inside itself");
  expect((await files.move(hub, at, "src/a.ts", "out")).error).toBeDefined();
});

test("a file downloads as it is, a folder as a zip", async () => {
  const f = await files.file(hub, at, "src/a.ts", true);
  expect(f.headers.get("content-disposition")).toContain('attachment; filename="a.ts"');
  expect(await f.text()).toBe("export const a = 1\n");
  const z = await files.zip(hub, at, "src");
  expect(z.headers.get("content-type")).toBe("application/zip");
  const bytes = new Uint8Array(await z.arrayBuffer());
  expect(String.fromCharCode(bytes[0]!, bytes[1]!)).toBe("PK");
});

// another machine: herdr-core's machine.exec carries at most about 8 MB in one call, so a bigger file is read in
// CHUNK-byte pieces, streamed as they arrive, and a Range request reads only the slice asked for.
test("a remote file over 8 MB is read in chunks and a Range asks for just its part", async () => {
  const size = 9 * 1024 * 1024 + 123;
  const big = Buffer.alloc(size);
  for (let i = 0; i < big.length; i++) big[i] = i % 251;
  writeFileSync(join(root, "big.bin"), big);
  const CAP = 8 * 1024 * 1024;
  let calls = 0, biggest = 0;
  const remoteHub: any = { call: async (m: string, p: any) => {
    calls++;
    const r = await hub.call(m, p);
    const out = Buffer.from(r.stdout ?? "", "base64");
    biggest = Math.max(biggest, out.length);
    // herdr-core cuts a call whose output is too big; the old single cat would fail here
    return out.length > CAP ? { code: 0, stdout: "", stderr: "", truncated: true } : r;
  } };
  const far = { folder: root, machine: "vm" };
  const r = await files.file(remoteHub, far, "big.bin", true);
  expect(r.status).toBe(200);
  expect(r.headers.get("content-length")).toBe(String(size));
  expect(r.headers.get("accept-ranges")).toBe("bytes");
  const got = Buffer.from(await r.arrayBuffer());
  expect(got.equals(big)).toBe(true);
  expect(calls).toBeGreaterThan(2);
  expect(biggest).toBeLessThanOrEqual(files.CHUNK);

  // a video asking for a byte range only reads that piece, not the whole file
  calls = 0;
  const part = await files.file(remoteHub, far, "big.bin", false, "bytes=5000000-5000010");
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe(`bytes 5000000-5000010/${size}`);
  expect(part.headers.get("content-length")).toBe("11");
  expect(Buffer.from(await part.arrayBuffer()).equals(big.subarray(5000000, 5000011))).toBe(true);
  expect(calls).toBe(2); // where, then one raw slice
  expect((await files.file(remoteHub, far, "big.bin", false, "bytes=999999999-")).status).toBe(416);

  // a chat attachment on another machine (outside any space folder) streams the same way
  const pathFile = await files.remotePathFile(remoteHub, "vm", join(root, "big.bin"), "application/octet-stream", "bytes=10-20", {});
  expect(pathFile.status).toBe(206);
  expect(Buffer.from(await pathFile.arrayBuffer()).equals(big.subarray(10, 21))).toBe(true);
});

test("a remote machine that is asleep or unreachable gives plain words, never a 500 or broken download", async () => {
  const far = { folder: root, machine: "vm" };
  const down: any = { call: async () => { throw Object.assign(new Error("machine is unreachable"), { kind: "unavailable" }); } };
  const r = await files.file(down, far, "src/a.ts", true);
  expect(r.status).toBe(503);
  expect(await r.json()).toEqual({ error: "vm can't be reached now." });
  expect(await files.list(down, far, "")).toEqual({ error: "vm can't be reached now." });
  expect(await files.read(down, far, "src/a.ts")).toEqual({ error: "vm can't be reached now." });
  const pathFile = await files.remotePathFile(down, "vm", "/home/them/clip.mp4", "video/mp4", null, {});
  expect(pathFile.status).toBe(503);
  expect(await pathFile.json()).toEqual({ error: "vm can't be reached now." });
  // a machine whose link dropped mid-call is the same plain message
  const cut: any = { call: async () => ({ code: 255, stdout: "", stderr: "unreachable" }) };
  const r2 = await files.file(cut, far, "src/a.ts", true);
  expect(r2.status).toBe(503);
  expect(await r2.json()).toEqual({ error: "vm can't be reached now." });
});

function linksCatcher(at: string) {
  const said: any[] = [];
  let onClick: (e: any) => void = () => {};
  const on: Record<string, (e?: any) => void> = {};
  const doc: any = { baseURI: at, addEventListener: (_: string, f: any) => { onClick = f; } };
  const win: any = { location: new URL(at), URL, addEventListener: (n: string, f: any) => { on[n] = f; }, document: doc };
  win.parent = { postMessage: (m: any) => said.push(m) };
  win.window = win;
  runInNewContext(LINKS_JS, win);
  return (href: string, more: { target?: string; download?: string | true; external?: boolean } = {}) => {
    const a = {
      getAttribute: (n: string) => (n === "href" ? href : n === "target" ? (more.target ?? null) : n === "download" ? (typeof more.download === "string" ? more.download : null) : null),
      hasAttribute: (n: string) => n === "download" && more.download !== undefined,
      target: more.target ?? "",
    };
    const e = { defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
      target: { closest: () => a }, preventDefault() { this.defaultPrevented = true; } };
    said.length = 0;
    onClick(e);
    return { stopped: e.defaultPrevented, said: [...said] };
  };
}

test("an artifact page asks the app to open or save its own files cleanly, and its plain links stay as they were", () => {
  const at = "https://box.example.test/shepherdr/api/artifacts/plan-1a2b/v/2/k/abcdefghijklmnopqrstuvwx/page/index.html";
  const base = "https://box.example.test/shepherdr/api/artifacts/plan-1a2b/v/2/k/abcdefghijklmnopqrstuvwx/page/";
  const click = linksCatcher(at);
  // a download link in a sandboxed frame can't download: the app saves the artifact's own file instead
  expect(click("report.pdf", { download: true })).toEqual({ stopped: true, said: [{ shepherdr: "file", href: base + "report.pdf", save: true }] });
  expect(click("report.pdf", { download: "Final report.pdf" })).toEqual({ stopped: true, said: [{ shepherdr: "file", href: base + "report.pdf", save: true, name: "Final report.pdf" }] });
  // a link opened in a new tab is opened there by the app, unsandboxed
  expect(click("clip.mp4", { target: "_blank" })).toEqual({ stopped: true, said: [{ shepherdr: "file", href: base + "clip.mp4", save: false }] });
  // its own ordinary page and file links still navigate in the frame; another site's link still goes to the app
  expect(click("img/a%20b.png")).toEqual({ stopped: false, said: [{ shepherdr: "inside" }] });
  expect(click("https://example.com/x", { download: true })).toEqual({ stopped: true, said: [{ shepherdr: "link", href: "https://example.com/x" }] });
});
