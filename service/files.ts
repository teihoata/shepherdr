// Files (the files plugin, off by default): a space's folder as a tree, on the machine the space lives on. List a
// folder, read a file, download a file or a folder (as a zip), put a dropped file in a folder, move one by dragging.
// Every step runs one small Python program there (python3 is on every machine shepherdr-task runs on) through herdr-core,
// so another machine works the same way. Only inside the space's folder: a path is relative, never "..", and a link
// that leads out of the folder is never followed. Size limits, said plainly: here, uploads up to 100 MB; another
// machine, uploads up to 8 MB (what herdr-core carries in one call), while files are streamed from it in chunks of
// CHUNK bytes (and only the part a Range request asks for), so large files and videos work too.
import type { Hub } from "./hub.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, rmSync } from "node:fs";
import { served, span } from "./media.ts";

export const LIMITS = { here: 100 * 1024 * 1024, remote: 8 * 1024 * 1024 - 64 * 1024, text: 400_000, entries: 2000 };
const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
/** How much of a remote file one machine.exec call carries: 4 MiB of bytes is 5.3 MiB base64, safely under the
 *  ~8 MB one-call cap. */
export const CHUNK = 4 * 1024 * 1024;

// op root rel [arg]: prints one JSON line, except "raw" (the file's bytes). Exit 3: refused (its words on stderr).
export const HELPER = String.raw`
import os, sys, json, stat, zipfile, tempfile, shutil
op, root, rel = sys.argv[1], sys.argv[2], sys.argv[3]
arg = sys.argv[4] if len(sys.argv) > 4 else ""
R = os.path.realpath(os.path.expanduser(root))
def out(o):
    sys.stdout.write(json.dumps(o)); sys.exit(0)
def no(m):
    sys.stderr.write(m); sys.exit(3)
def within(p): return p == R or p.startswith(R + os.sep)
def place(rel):
    # the path itself (a link stays a link), under a real folder inside the space's
    if rel in ("", "."): return R
    parts = rel.split("/")
    if any(x in ("", ".", "..") for x in parts) or "\0" in rel or len(rel) > 4096: no("That isn't in this space's folder.")
    parent = os.path.realpath(os.path.join(R, *parts[:-1]))
    if not within(parent): no("That isn't in this space's folder.")
    return os.path.join(parent, parts[-1])
def real(rel):
    # what it is: a link that leads out of the folder is refused
    p = place(rel); r = os.path.realpath(p)
    if not within(r): no("That link leads out of this space's folder.")
    if not os.path.exists(r): no("It isn't there any more.")
    return r
if not os.path.isdir(R): no("This space's folder isn't there.")
if op == "ls":
    d = real(rel)
    if not os.path.isdir(d): no("That isn't a folder.")
    es = []
    with os.scandir(d) as it:
        for e in it:
            if e.name == ".git": continue
            k = "f"
            try:
                if e.is_symlink():
                    t = os.path.realpath(e.path)
                    k = ("d" if os.path.isdir(t) else "f") if within(t) and os.path.exists(t) else "l"
                elif e.is_dir(): k = "d"
                s = e.stat().st_size if k == "f" else 0
            except OSError: s = 0
            es.append([k, e.name, s])
            if len(es) > LIMIT: break
    es.sort(key=lambda x: (x[0] != "d", x[1].lower()))
    out({"entries": es[:LIMIT], "more": len(es) > LIMIT})
if op == "read":
    f = real(rel)
    if not os.path.isfile(f): no("That isn't a file.")
    size = os.path.getsize(f)
    with open(f, "rb") as h: b = h.read(TEXT)
    try:
        if b"\0" in b: raise ValueError
        t = b.decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        out({"size": size, "binary": True})
    out({"size": size, "text": t, "cut": size > TEXT})
if op == "where":
    # here: the real path, for the service to send itself
    f = real(rel)
    if not os.path.isfile(f): no("That isn't a file.")
    out({"path": f, "size": os.path.getsize(f)})
if op == "raw":
    # a slice of a file (offset, length); without an offset, the old whole-file read up to arg bytes
    f = real(rel)
    if not os.path.isfile(f): no("That isn't a file.")
    size = os.path.getsize(f)
    if len(sys.argv) > 5:
        off, lim = int(arg), int(sys.argv[5])
    else:
        if size > int(arg): no("too big")
        off, lim = 0, size
    if off < 0 or lim < 0: no("That isn't in this space's folder.")
    with open(f, "rb") as h:
        h.seek(off)
        b = h.read(lim)
    sys.stdout.buffer.write(b)
    sys.exit(0)
if op == "zip":
    # a folder as a zip in the temp folder, links left out; given up past the limit
    d = real(rel)
    if not os.path.isdir(d): no("That isn't a folder.")
    cap, total = int(arg), 0
    import glob, time
    for old in glob.glob(os.path.join(tempfile.gettempdir(), "shepherdr-files-*.zip")):
        try:
            if time.time() - os.path.getmtime(old) > 3600: os.unlink(old)
        except OSError: pass
    fd, z = tempfile.mkstemp(prefix="shepherdr-files-", suffix=".zip"); os.close(fd)
    top = os.path.basename(d) if d != R else os.path.basename(R) or "folder"
    try:
        with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED) as zf:
            for at, dirs, files in os.walk(d):
                dirs[:] = [x for x in dirs if x != ".git" and not os.path.islink(os.path.join(at, x))]
                for n in files:
                    p = os.path.join(at, n)
                    if os.path.islink(p) or not os.path.isfile(p): continue
                    total += os.path.getsize(p)
                    if total > cap: raise OverflowError
                    zf.write(p, os.path.join(top, os.path.relpath(p, d)))
    except OverflowError:
        os.unlink(z); no("too big")
    out({"path": z, "size": os.path.getsize(z)})
if op == "rmzip":
    if os.path.basename(arg).startswith("shepherdr-files-") and arg.endswith(".zip") and os.path.dirname(arg) == tempfile.gettempdir(): os.unlink(arg)
    out({})
if op == "put":
    # a dropped file: stdin, or (here) a file the service kept; arg is its name, "!" in front to replace one there
    d = real(rel)
    if not os.path.isdir(d): no("That isn't a folder.")
    replace = arg.startswith("!"); name = arg[1:] if replace else arg
    src = sys.argv[5] if len(sys.argv) > 5 else ""
    if not name or "/" in name or name in (".", "..") or "\0" in name or len(name) > 255: no("That name can't be used.")
    to = os.path.join(d, name)
    if os.path.lexists(to) and (not replace or os.path.islink(to) or not os.path.isfile(to)): out({"exists": True})
    fd, tmp = tempfile.mkstemp(prefix=".shepherdr-", dir=d)
    with os.fdopen(fd, "wb") as h:
        if src:
            with open(src, "rb") as s: shutil.copyfileobj(s, h)
        else: shutil.copyfileobj(sys.stdin.buffer, h)
    os.chmod(tmp, 0o644 & ~os.umask(os.umask(0)))
    os.replace(tmp, to)
    out({"ok": True})
if op == "mv":
    # a file or folder dragged onto a folder: the thing itself (a link stays a link), never into itself
    src = place(rel)
    if src == R or not os.path.lexists(src): no("It isn't there any more.")
    d = real(arg)
    if not os.path.isdir(d): no("That isn't a folder.")
    rs = os.path.realpath(src)
    if not os.path.islink(src) and (d == rs or d.startswith(rs + os.sep)): no("A folder can't go inside itself.")
    to = os.path.join(d, os.path.basename(src))
    if os.path.lexists(to):
        if os.path.realpath(os.path.dirname(src)) == d: out({"ok": True})
        no("Something named " + os.path.basename(src) + " is already there.")
    shutil.move(src, to)
    out({"ok": True})
no("Ask for ls, read, raw, zip, put or mv.")
`.replace(/\bLIMIT\b/g, String(LIMITS.entries)).replace(/\bTEXT\b/g, String(LIMITS.text));

export type Place = { folder: string; machine: string | null };
type Run = { code: number; out: Uint8Array; err: string; truncated?: boolean };
/** A plain error with the HTTP status to answer with. */
export class FileError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "FileError"; }
}
const UNREACHABLE = 4;

/** One step of the helper on the space's machine (null: here). */
async function run(hub: Hub, p: Place, args: string[], input?: Uint8Array, timeout = 120): Promise<Run> {
  try {
    const r = await hub.call<{ code: number; stdout: string; stderr: string; truncated?: boolean }>("machine.exec",
      { argv: ["python3", "-c", HELPER, ...args], ...(p.machine ? { on: p.machine } : {}), timeout, ...(input ? { input: Buffer.from(input).toString("base64") } : {}) }, (timeout + 5) * 1000);
    return { code: r.code, out: new Uint8Array(Buffer.from(r.stdout ?? "", "base64")), err: Buffer.from(r.stderr ?? "", "base64").toString("utf8").trim(), truncated: r.truncated };
  } catch (e) {
    const why = p.machine ? `${p.machine} can't be reached now.` : "That didn't work on the machine the space is on.";
    return { code: UNREACHABLE, out: new Uint8Array(), err: why };
  }
}
const words = (r: Run) => ((r.code === 3 || r.code === UNREACHABLE) && r.err ? r.err : "That didn't work on the machine the space is on.");
const parsed = (r: Run) => JSON.parse(Buffer.from(r.out).toString("utf8"));
/** Why a remote helper call failed, as plain words and the response status: a refusal is 404, an unreachable machine
 *  is 503 with a plain message, never a broken download or an unhandled error. */
function remoteFail(p: Place, r: Run, notFound = 404): FileError {
  if (r.code === 3) return new FileError(words(r), notFound);
  if (r.truncated) return new FileError("The file came back cut short.", 502);
  if (r.code === UNREACHABLE) return new FileError(words(r), 503);
  return new FileError(p.machine ? `${p.machine} can't be reached now.` : words(r), p.machine ? 503 : 400);
}

/** A path a page names: relative to the space's folder; the helper checks it again where it runs. */
export function relPath(v: unknown): string {
  const p = String(v ?? "");
  if (p === "") return "";
  if (p.length > 4096 || p.startsWith("/") || p.includes("\0") || p.split("/").some((x) => x === "" || x === "." || x === "..")) throw new Error("That isn't in this space's folder.");
  return p;
}

export async function list(hub: Hub, p: Place, rel: string) {
  const r = await run(hub, p, ["ls", p.folder, relPath(rel)], undefined, 30);
  if (r.code !== 0) return { error: words(r) };
  const o = parsed(r);
  return { entries: (o.entries as [string, string, number][]).map(([k, name, size]) => ({ name, kind: k === "d" ? "dir" : k === "l" ? "link" : "file", ...(k === "f" ? { size } : {}) })), ...(o.more ? { more: true } : {}) };
}

export async function read(hub: Hub, p: Place, rel: string) {
  const r = await run(hub, p, ["read", p.folder, relPath(rel)], undefined, 30);
  return r.code === 0 ? parsed(r) : { error: words(r) };
}

const name = (rel: string, fallback: string) => rel.split("/").pop() || fallback;
const disposition = (n: string, attach: boolean) => `${attach ? "attachment" : "inline"}; filename="${n.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(n)}`;
const fail = (error: string, status = 400) => Response.json({ error }, { status });
const bytesOf = (b: Uint8Array) => new Uint8Array(b) as Uint8Array<ArrayBuffer>;

/** A file of `size` bytes read on demand by `read`, answering a Range request with just that part (so a video seeks
 *  without loading the whole file). The first piece is read before answering: if the file is gone or the machine is
 *  unreachable, the response is a plain error rather than a 200 whose body breaks halfway. */
export async function rangeResponse(size: number, range: string | null, head: Record<string, string>, read: (offset: number, length: number) => Promise<Uint8Array>): Promise<Response> {
  const s = span(range, size);
  const common = { ...head, "accept-ranges": "bytes" };
  if (s === "bad") return new Response(null, { status: 416, headers: { ...common, "content-range": `bytes */${size}` } });
  const start = s ? s[0] : 0, end = s ? s[1] : size - 1;
  const length = s ? end - start + 1 : size;
  const headers: Record<string, string> = { ...common, "content-length": String(length), ...(s ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) };
  const status = s ? 206 : 200;
  if (length <= 0) return new Response(new Uint8Array(0), { status, headers });
  let first: Uint8Array;
  try { first = await read(start, Math.min(CHUNK, length)); }
  catch (e) {
    const err = e instanceof FileError ? e : new FileError((e as Error)?.message || "That file couldn't be read.", 503);
    return fail(err.message, err.status);
  }
  if (!first.length) return fail("That file isn't there any more.", 404);
  if (first.length > length) first = first.subarray(0, length);
  let sent = start + first.length;
  let done = sent > end;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytesOf(first));
      if (done) controller.close();
    },
    async pull(controller) {
      if (done) return;
      const want = Math.min(CHUNK, end - sent + 1);
      try {
        let got = await read(sent, want);
        if (!got.length) { controller.error(new Error("The file ended early.")); return; }
        if (got.length > want) got = got.subarray(0, want);
        controller.enqueue(bytesOf(got));
        sent += got.length;
        if (sent > end) { done = true; controller.close(); }
      } catch (e) { controller.error(e instanceof Error ? e : new Error(String(e))); }
    },
  });
  return new Response(body, { status, headers });
}

/** A file's bytes: shown (an image) or downloaded. Here it streams; another machine's comes in CHUNK-byte pieces,
 *  streamed as they arrive, and a Range request reads only the piece asked for. */
export async function file(hub: Hub, p: Place, rel: string, download: boolean, range: string | null = null): Promise<Response> {
  rel = relPath(rel);
  const n = name(rel, "file"), type = Bun.file(n).type || "application/octet-stream";
  const head = { "content-disposition": disposition(n, download), "cache-control": "no-store", "x-content-type-options": "nosniff",
    // a file is the person's own, but never a page that runs inside the app's origin
    "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'" };
  const r = await run(hub, p, ["where", p.folder, rel], undefined, 30);
  if (r.code !== 0) {
    const e = p.machine ? remoteFail(p, r) : new FileError(words(r), 404);
    return fail(e.message, e.status);
  }
  if (!p.machine) return served(Bun.file(parsed(r).path), type, range, head);
  const size = Number(parsed(r).size);
  if (!Number.isFinite(size) || size < 0) return fail("That isn't a file.", 404);
  return rangeResponse(size, range, { ...head, "content-type": type }, async (offset, length) => {
    const got = await run(hub, p, ["raw", p.folder, rel, String(offset), String(length)], undefined, 120);
    if (got.code !== 0 || got.truncated) throw remoteFail(p, got);
    return got.out;
  });
}

// a file outside a space folder (a chat's attachment on another machine): its size, then any slice of its bytes
const PATH_HELPER = String.raw`
import os, sys
op, p = sys.argv[1], os.path.expanduser(sys.argv[2])
if op == "size":
    if not os.path.isfile(p): sys.exit(2)
    print(os.path.getsize(p))
    sys.exit(0)
with open(p, "rb") as f:
    f.seek(int(sys.argv[3]))
    sys.stdout.buffer.write(f.read(int(sys.argv[4])))
`;

/** Another machine's arbitrary file, streamed in pieces with Range support; a machine that can't be reached or a
 *  missing file comes back as a plain error, never a broken download. */
export async function remotePathFile(hub: Hub, machine: string, at: string, type: string, range: string | null, headers: Record<string, string>): Promise<Response> {
  const exec = async (argv: string[], timeout = 30) => {
    try { return await hub.call<{ code: number; stdout?: string; stderr?: string; truncated?: boolean }>("machine.exec", { on: machine, argv, timeout }, (timeout + 5) * 1000); }
    catch { return null; }
  };
  const info = await exec(["python3", "-c", PATH_HELPER, "size", at]);
  if (!info) return fail(`${machine} can't be reached now.`, 503);
  if (info.code === 2) return fail("not found", 404);
  if (info.code !== 0) return fail(`${machine} can't be reached now.`, 503);
  const size = Number(Buffer.from(info.stdout ?? "", "base64").toString("utf8").trim());
  if (!Number.isFinite(size) || size < 0) return fail("not found", 404);
  return rangeResponse(size, range, { ...headers, "content-type": type }, async (offset, length) => {
    const got = await exec(["python3", "-c", PATH_HELPER, "raw", at, String(offset), String(length)]);
    if (!got || got.code === 2) throw new FileError("not found", 404);
    if (got.code !== 0 || got.truncated) throw new FileError(`${machine} can't be reached now.`, 503);
    return new Uint8Array(Buffer.from(got.stdout ?? "", "base64"));
  });
}

/** A folder as a zip (links and .git left out). */
export async function zip(hub: Hub, p: Place, rel: string): Promise<Response> {
  rel = relPath(rel);
  const n = `${name(rel, p.folder.split("/").filter(Boolean).pop() ?? "folder")}.zip`;
  const cap = 4 * 1024 * 1024 * 1024;
  const r = await run(hub, p, ["zip", p.folder, rel, String(cap)], undefined, 300);
  if (r.code === 3 && r.err === "too big") return fail("That folder is over 4 GB.", 413);
  if (r.code !== 0) {
    const e = p.machine ? remoteFail(p, r) : new FileError(words(r), 404);
    return fail(e.message, e.status);
  }
  const at: string = parsed(r).path;
  const head = { "content-disposition": disposition(n, true), "content-type": "application/zip", "cache-control": "no-store" };
  const gone = () => run(hub, p, ["rmzip", p.folder, "", at], undefined, 30).catch(() => null);
  if (!p.machine) {
    // sent as it is read, then removed (one left by a download cut short goes with the next zip, after an hour)
    const body = Bun.file(at).stream().pipeThrough(new TransformStream({ flush: () => { void gone(); } }));
    return new Response(body, { headers: head });
  }
  // another machine's zip is streamed in chunks too (read there, sent as it is read, then removed)
  const res = await remotePathFile(hub, p.machine, at, "application/zip", null, head);
  if (res.status !== 200 || !res.body) { void gone(); return res; }
  const body = res.body.pipeThrough(new TransformStream({ flush: () => { void gone(); } }));
  return new Response(body, { status: 200, headers: res.headers });
}

/** A file dropped on a folder. { exists } when one by that name is there (the page asks, then sends replace). */
export async function put(hub: Hub, p: Place, rel: string, f: File, replace: boolean) {
  rel = relPath(rel);
  const n = (f.name || "").split(/[\\/]/).pop() ?? "";
  if (!n || n === "." || n === ".." || n.includes("\0")) return { error: "That name can't be used." };
  const cap = p.machine ? LIMITS.remote : LIMITS.here;
  if (f.size > cap) return { error: p.machine ? `Files to another machine can be at most ${mb(cap)}.` : `Files can be at most ${mb(cap)}.` };
  const arg = (replace ? "!" : "") + n;
  let r: Run;
  if (!p.machine) {
    // here: kept in the temp folder first, then copied in by the helper (which checks where it goes)
    const dir = join(tmpdir(), "shepherdr-files");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
    await Bun.write(tmp, f);
    try { r = await run(hub, p, ["put", p.folder, rel, arg, tmp], undefined, 300); }
    finally { rmSync(tmp, { force: true }); }
  } else r = await run(hub, p, ["put", p.folder, rel, arg], new Uint8Array(await f.arrayBuffer()), 300);
  return r.code === 0 ? parsed(r) : { error: words(r) };
}

/** A file or folder dragged onto a folder (to: "" is the space's folder itself). */
export async function move(hub: Hub, p: Place, from: string, to: string) {
  const r = await run(hub, p, ["mv", p.folder, relPath(from), relPath(to)], undefined, 120);
  return r.code === 0 ? parsed(r) : { error: words(r) };
}

