import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  JsonlTail,
  leavesRepo,
  linkTarget,
  listDir,
  ReadLog,
  readOnce,
  readText,
  recordReads,
  withChanges,
} from "../src/index.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dz-reads-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const names = async () => (await listDir(root, "")).map((e) => e.name);

it("reads a large log part by part, and what is added to it later", async () => {
  const file = join(root, "log.jsonl");
  const line = (n: number) => `${JSON.stringify({ n, text: "ї".repeat(400_000) })}\n`;
  writeFileSync(file, [1, 2, 3, 4].map(line).join(""));
  const tail = new JsonlTail(file);
  const parts: number[][] = [];
  for (let more = true; more; ) {
    const part = await tail.read(1 << 20);
    expect(part.rewritten).toBe(false);
    parts.push(part.lines.map((l) => l.entry.n as number));
    more = part.more;
  }
  expect(parts.length).toBeGreaterThan(2);
  expect(parts.flat()).toEqual([1, 2, 3, 4]);
  appendFileSync(file, line(5));
  const { lines, more } = await tail.read();
  expect(lines.map((l) => [l.no, l.entry.n])).toEqual([[5, 5]]);
  expect(more).toBe(false);
});

it("shows one state of the disk within a reading, and the new one in the next", async () => {
  writeFileSync(join(root, "a.md"), "old");
  const read = async () => [
    await readText(root, "a.md"),
    await readText(root, "b.md"),
    await names(),
  ];
  const log = new ReadLog();
  await recordReads(log, async () => {
    const before = await read();
    writeFileSync(join(root, "a.md"), "new");
    writeFileSync(join(root, "b.md"), "new");
    expect(before).toEqual(["old", null, ["a.md"]]);
    expect(await read()).toEqual(before);
  });
  const next = new ReadLog();
  expect(await recordReads(next, read)).toEqual(["new", "new", ["a.md", "b.md"]]);
  const digest = (l: ReadLog) => l.files.get(join(root, "a.md"))?.digest;
  expect(digest(log)).not.toBe(digest(next));
});

it("reads anew each time outside of a recorded reading", async () => {
  writeFileSync(join(root, "a.md"), "old");
  expect(await readText(root, "a.md")).toBe("old");
  writeFileSync(join(root, "a.md"), "new");
  expect(await readText(root, "a.md")).toBe("new");
});

it("keeps the digest of a file of which another reader uses only a part", async () => {
  writeFileSync(join(root, "a.md"), "text");
  const log = new ReadLog();
  await recordReads(log, async () => {
    await readText(root, "a.md");
    await readText(root, "a.md", { part: true });
  });
  expect(log.files.get(join(root, "a.md"))?.digest).toEqual(expect.any(String));
});

it("reads a file once for all the changes that one plan tries", async () => {
  writeFileSync(join(root, "a.md"), "old");
  const tried = (after: string) =>
    withChanges(root, [{ target: "b.md", after }], async () => [
      await readText(root, "a.md"),
      await readText(root, "b.md"),
      await names(),
    ]);
  await readOnce(async () => {
    expect(await readText(root, "b.md")).toBeNull();
    expect(await tried("one")).toEqual(["old", "one", ["a.md", "b.md"]]);
    writeFileSync(join(root, "a.md"), "new");
    expect(await tried("two")).toEqual(["old", "two", ["a.md", "b.md"]]);
    expect(await names()).toEqual(["a.md"]);
  });
  expect(await readText(root, "a.md")).toBe("new");
});

it("follows the links of one state of the disk within a reading", async () => {
  mkdirSync(join(root, "real"));
  mkdirSync(join(root, "other"));
  const link = (to: string) => symlinkSync(join(root, to), join(root, "link"), "junction");
  const target = () => linkTarget(root, "link");
  link("real");
  await readOnce(async () => {
    expect(await target()).toEqual({ file: "real", isDirectory: true });
    rmSync(join(root, "link"), { recursive: true });
    link("other");
    expect(await target()).toEqual({ file: "real", isDirectory: true });
    expect(await leavesRepo(root, "link")).toBe(false);
  });
  expect(await target()).toEqual({ file: "other", isDirectory: true });
});

it("is a part of the reading around it", async () => {
  writeFileSync(join(root, "a.md"), "old");
  const log = new ReadLog();
  await recordReads(log, async () => {
    await readText(root, "a.md");
    writeFileSync(join(root, "a.md"), "new");
    expect(await readOnce(() => readText(root, "a.md"))).toBe("old");
    await readOnce(() => readText(root, "b.md"));
  });
  expect([...log.files.keys()]).toEqual([join(root, "a.md"), join(root, "b.md")]);
});
