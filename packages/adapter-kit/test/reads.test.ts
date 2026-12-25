import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { listDir, ReadLog, readText, recordReads } from "../src/index.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dz-reads-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const names = async () => (await listDir(root, "")).map((e) => e.name);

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
