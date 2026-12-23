// SHEP-142: a chat's pictures and videos as /api/file serves them
import { expect, test } from "bun:test";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileHead, keep, served, smaller, span, THUMB_FROM } from "./media.ts";
import { Compat } from "./compat.ts";

test("viewable text, markdown and diffs are served inline as plain text; download=1 is an attachment", () => {
  for (const name of ["notes.md", "script.py", "patch.diff"]) {
    const { type, headers } = fileHead(name, null);
    const r = served(new Blob(["hello"]), type, null, headers);
    expect(r.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(r.headers.get("content-disposition")).toBeNull();
  }
  const dl = fileHead("dest/a b.py", "1");
  expect(dl.type).toBe("text/plain; charset=utf-8");
  expect(dl.headers["content-disposition"]).toBe('attachment; filename="a b.py"');
  expect(fileHead("notes.md", "0").headers["content-disposition"]).toBeUndefined();
});

test("a Range header's span", () => {
  expect(span(null, 100)).toBe(null);
  expect(span("bytes=0-9", 100)).toEqual([0, 9]);
  expect(span("bytes=90-", 100)).toEqual([90, 99]);
  expect(span("bytes=-10", 100)).toEqual([90, 99]);
  expect(span("bytes=50-500", 100)).toEqual([50, 99]);
  expect(span("bytes=100-", 100)).toBe("bad");
  expect(span("items=0-1", 100)).toBe(null);
});

test("a part of a file, or all of it, never runnable as a page", async () => {
  const body = new Blob([new Uint8Array(100).map((_, i) => i)]);
  const all = served(body, "video/mp4", null);
  expect(all.status).toBe(200);
  expect(all.headers.get("accept-ranges")).toBe("bytes");
  expect(all.headers.get("content-security-policy")).toContain("sandbox");
  const part = served(body, "video/mp4", "bytes=10-19");
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe("bytes 10-19/100");
  expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  expect(served(body, "video/mp4", "bytes=200-").status).toBe(416);
});

test("another machine's file is kept a while for its next part", () => {
  expect(keep("m\0/a")).toBe(null);
  keep("m\0/a", new Uint8Array([1, 2]));
  expect([...keep("m\0/a")!]).toEqual([1, 2]);
});

test("a chat's message shows images and documents as files, and serves only the paths it names", () => {
  const c = new Compat() as any;
  const reader = {
    conv: { items: [{ id: "a1", kind: "agent", at: 1000, text: "![shot](/tmp/shot.png) [notes](notes.md) [report](/repo/report.pdf) [data](/repo/data.csv)" }] },
    machine: null, addr: "t1", kind: "claude", start: 0,
  };
  const chat = c.chat("p:sp1", reader, { foreground: { cwd: "/repo" } });
  const paths = chat.messages.filter((m: any) => m.file).map((m: any) => m.file.path);
  expect(paths).toEqual(["/tmp/shot.png", "/repo/notes.md", "/repo/report.pdf", "/repo/data.csv"]);
  for (const p of paths) expect(c.fileOf("p:sp1", p)).toBe(p);
  expect(c.fileOf("p:sp1", "/repo/unmentioned.pdf")).toBe(null);
  expect(c.fileOf("p:sp1", "/repo/../secret.md")).toBe(null);
});

test("a small picture is its own thumbnail; a big one gets a small copy where ffmpeg is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "media-"));
  const small = join(dir, "s.png");
  writeFileSync(small, Buffer.alloc(10));
  expect(await smaller(small, "thumb", join(dir, "t"))).toBe(null);
  expect(await smaller(join(dir, "none.png"), "thumb", join(dir, "t"))).toBe(null);
  expect(await smaller(small, "poster", join(dir, "t"))).toBe(null);
  if (!Bun.which("ffmpeg")) return;
  const big = join(dir, "big.png");
  const p = Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=2400x1600", "-frames:v", "1", "-pix_fmt", "rgb48be", big]);
  expect(p.exitCode).toBe(0);
  expect(statSync(big).size).toBeGreaterThan(THUMB_FROM);
  const t = await smaller(big, "thumb", join(dir, "t"));
  expect(t).not.toBe(null);
  expect(statSync(t!).size).toBeLessThan(statSync(big).size / 4);
  // made once
  expect(await smaller(big, "thumb", join(dir, "t"))).toBe(t);
});
