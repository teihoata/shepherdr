import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// #1547: Settings › Machines changes a machine's start limits with the rows' own keys (machine.<field>@<machine>)
const file = join(mkdtempSync(join(tmpdir(), "shep-limits-")), "shepherdr.json");
writeFileSync(file, JSON.stringify({}));
process.env.SHEPHERDR_TASK_SETTINGS = file;
const { Settings } = await import("./settings.ts");
const { Machines } = await import("./machines.ts");

const rows = (s: any) => s.sections(null, [], ["vm"], "box").find((x: any) => x.name === "Machines").rows;
const row = (s: any, key: string) => rows(s).find((r: any) => r.key === key);

test("a machine card's limits: what each is, set here or default, off, and Reset", () => {
  const s = new Settings();
  s.start();
  expect(row(s, "machine.start_memory@local")).toMatchObject({ value: "80%", stepFrom: "80%", from: "all machines" });
  expect(row(s, "machine.start_load@vm")).toMatchObject({ value: "100%" });
  s.set("machine.start_memory@local", "70%");
  s.set("machine.start_disk@vm", "Off");
  expect(row(s, "machine.start_memory@local")).toMatchObject({ value: "70%", inherits: { value: "80%" } });
  expect(row(s, "machine.start_disk@vm").value).toBe("Off");
  expect(row(s, "machine.start_disk@local").value).toBe("90%");
  s.set("machine.start_memory@local", null);
  expect(row(s, "machine.start_memory@local").value).toBe("80%");
  expect(() => s.set("machine.start_load@elsewhere", "50%")).toThrow();
});

test("the meters' limits follow a change at once", () => {
  const s = new Settings();
  s.start();
  const m = new Machines({} as any, () => ["vm"]);
  m.stats.set("vm", { at: Date.now(), hold: { start_load: 1, start_memory: 80, start_disk: 90 } });
  s.sections(null, [], ["vm"], "box");
  s.set("machine.start_memory@vm", "60%");
  m.rehold();
  expect(m.stats.get("vm").hold.start_memory).toBe(60);
});

test("overflow: a machine's list and wait, and a repo's own switch", () => {
  const s = new Settings();
  s.start();
  expect(row(s, "machine.overflow_to")).toMatchObject({ value: "", text: true });
  expect(row(s, "machine.overflow_after")).toMatchObject({ value: "2 min" });
  s.set("machine.overflow_to", " vm, vm ");
  s.set("machine.overflow_after@local", "30 s");
  expect(row(s, "machine.overflow_to@local")).toMatchObject({ value: "vm", from: "all machines" });
  expect(row(s, "machine.overflow_after@local")).toMatchObject({ value: "30 s", inherits: { value: "2 min" } });
  const saved = () => JSON.parse(readFileSync(file, "utf8"));
  expect(saved().everywhere.machine.overflow_to).toEqual(["vm"]);
  expect(saved().machines.local.machine.overflow_after).toBe(30);
  expect(() => s.set("machine.overflow_to", "vn")).toThrow("vn");
  expect(() => s.set("machine.overflow_after", "soon")).toThrow();
  s.set("machine.overflow_to", null);
  expect(row(s, "machine.overflow_to").value).toBe("");

  const scope = { id: "sp1", name: "shop", machine: null, folder: "/dev/shop", repo: "/dev/shop" };
  const sw = () => s.sections(null, [scope], ["vm"], "box").find((x: any) => x.name === "Tasks" && x.level === "sp1")!.rows.find((r: any) => r.key === "tasks.overflow")!;
  expect(sw().value).toBe("off");
  s.set("tasks.overflow", "on", "sp1", scope);
  expect(sw().value).toBe("on");
  expect(saved().repos["/dev/shop"].tasks.overflow).toBe(true);
  expect(() => s.set("tasks.overflow", "on")).toThrow();
});

test("overflow: a queued task's row says where it went, or why it couldn't", async () => {
  const { Model } = await import("./model.ts");
  const m: any = new Model({ terminals: new Map(), machines: [], on() {} } as any, { put() {}, anyone: () => true, onFirstPage() {} } as any);
  let rows: any[] = [];
  m.onBuild = (b: any) => { rows = b.rows; };
  const busy = { state: "queued", held: "laptop's memory is 92% full" };
  m.lists.set(null, [{ machine: null, folder: "/dev/shop", slug: "shop", name: "shop", kind: "repo", tasks: [
    { id: 1, title: "Moved", agents: [], state: "queued", overflow: { from: "laptop", to: "desktop", ref: "SHOP-9" } },
    { id: 2, title: "Offline", agents: [], ...busy, overflow: { from: "laptop", tried: { desktop: { code: "unreachable" } } } },
    { id: 3, title: "Held", agents: [], ...busy },
    { id: 4, title: "Next", agents: [], state: "queued" }] }]);
  m.build();
  const row = (id: number) => rows.find((r: any) => r.id === id);
  expect(row(1).waits).toBe("laptop is busy · moved to desktop");
  expect(row(2).waits).toBe("laptop is busy · desktop can't take it: it can't be reached");
  expect(row(3).waits).toBe("Waits: laptop's memory is 92% full");
  expect(row(4).waits).toBe(null);
});
