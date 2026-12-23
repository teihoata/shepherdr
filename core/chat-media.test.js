// SHEP-142: media an agent puts in its message shows in the chat (core/chat-view.js mediaIn)
import { expect, test } from "bun:test";
import { mediaIn, mediaKind } from "./chat-view.js";

test("a Markdown picture of a local file leaves the words and shows under them", () => {
  const r = mediaIn("Here is the new card:\n\n![after](/tmp/shots/after.png)\n\nLooks right?");
  expect(r.text).toBe("Here is the new card:\n\nLooks right?");
  expect(r.media).toEqual([{ path: "/tmp/shots/after.png", name: "after.png", alt: "after", kind: "image" }]);
});

test("a short label on a picture's line becomes its caption", () => {
  const r = mediaIn("The card now previews it.\n\nBefore: ![before](/s/before.png)\n\n**After:** ![](/s/after.png)\n\n- ![x](/s/x.png) see how the long words on this line stay as they are");
  expect(r.text).toBe("The card now previews it.\n\n- see how the long words on this line stay as they are");
  expect(r.media.map((m) => m.alt)).toEqual(["Before", "After", "x"]);
});

test("a link to a video keeps its words; the video shows", () => {
  const r = mediaIn("See [the recording](/tmp/rec.mp4) of it.");
  expect(r.text).toBe("See the recording of it.");
  expect(r.media[0]).toMatchObject({ path: "/tmp/rec.mp4", kind: "video" });
});

test("relative, home and file:// paths; each once", () => {
  const r = mediaIn("![a](shots/a.png) ![b](./b.gif) ![c](~/c.webp) ![d](file:///x/d%20e.jpg) ![a again](shots/a.png)", { cwd: "/repo", home: "/h/me" });
  expect(r.media.map((m) => m.path)).toEqual(["/repo/shots/a.png", "/repo/b.gif", "/h/me/c.webp", "/x/d e.jpg"]);
  expect(r.text).toBe("");
});

test("a link to a document keeps its words and shows as a file tile", () => {
  const r = mediaIn("See [the notes](/tmp/notes.md) and [the report](/tmp/report.pdf) and [the data](/tmp/data.csv).");
  expect(r.text).toBe("See the notes and the report and the data.");
  expect(r.media).toEqual([
    { path: "/tmp/notes.md", name: "notes.md", alt: "the notes", kind: "file" },
    { path: "/tmp/report.pdf", name: "report.pdf", alt: "the report", kind: "file" },
    { path: "/tmp/data.csv", name: "data.csv", alt: "the data", kind: "file" },
  ]);
});

test("images and documents in one message all become tiles, and unlisted or unsafe paths stay words", () => {
  const r = mediaIn(
    "Here are the files:\n\n![shot](/tmp/shots/after.png)\n\n[the notes](/repo/NOTES.md)\n\n[the PDF](/repo/report.pdf)\n\n[the data](/repo/rows.csv)\n\n" +
      "[web](https://example.com/a.md) [up](../secret.md) [abs up](/repo/../secret.pdf) [zip](/repo/a.zip) `[code](/repo/a.md)`\n\n" +
      "```md\n[code](/repo/a.md)\n```",
    { cwd: "/repo" },
  );
  expect(r.media).toEqual([
    { path: "/tmp/shots/after.png", name: "after.png", alt: "shot", kind: "image" },
    { path: "/repo/NOTES.md", name: "NOTES.md", alt: "the notes", kind: "file" },
    { path: "/repo/report.pdf", name: "report.pdf", alt: "the PDF", kind: "file" },
    { path: "/repo/rows.csv", name: "rows.csv", alt: "the data", kind: "file" },
  ]);
  expect(r.text).toBe(
    "Here are the files:\n\nthe notes\n\nthe PDF\n\nthe data\n\n" +
      "[web](https://example.com/a.md) [up](../secret.md) [abs up](/repo/../secret.pdf) [zip](/repo/a.zip) `[code](/repo/a.md)`\n\n" +
      "```md\n[code](/repo/a.md)\n```",
  );
});

test("every document kind is a file tile; other kinds, web pictures, relative with no folder and code stay words", () => {
  for (const n of ["a.md", "a.txt", "a.pdf", "a.html", "a.csv", "a.json", "a.log", "a.diff"]) expect(mediaKind(n)).toBe("file");
  expect(mediaKind("a.MD")).toBe("file");
  expect(mediaKind("a.md.bak")).toBe(null);
  expect(mediaKind("a.zip")).toBe(null);
  for (const s of [
    "![logo](https://example.com/a.png)",
    "[docs](docs/readme.md)",
    "[web](https://example.com/a.pdf)",
    "`![a](/tmp/a.png)`",
    "```md\n![a](/tmp/a.png)\n```",
    "![a](../secret.png)",
    "[up](../secret.pdf)",
    "![a](shots/a.png)", // relative with no folder known
    "[x](#top)",
  ]) {
    const r = mediaIn(s);
    expect(r.media).toEqual([]);
    expect(r.text).toBe(s);
  }
});

test("document links resolve relative, home and file:// paths like media", () => {
  const r = mediaIn("[a](notes/a.md) [b](~/b.log) [c](<file:///x/c%20d.diff>) [d](notes/a.md)", { cwd: "/repo", home: "/h/me" });
  expect(r.media.map((m) => m.path)).toEqual(["/repo/notes/a.md", "/h/me/b.log", "/x/c d.diff"]);
  expect(r.media.every((m) => m.kind === "file")).toBe(true);
  expect(r.text).toBe("a b c d");
});

test("at most 12, and its kind by name", () => {
  const many = Array.from({ length: 15 }, (_, i) => `![s](/t/${i}.png)`).join("\n");
  expect(mediaIn(many).media.length).toBe(12);
  expect(mediaKind("a.MOV")).toBe("video");
  expect(mediaKind("a.svg")).toBe("image");
  expect(mediaKind("a.pdf")).toBe("file");
});

