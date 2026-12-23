import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  type FileEdit,
  linkTarget,
  listDir,
  readText,
  realFile,
  resolveEdits,
  walk,
  walkLinked,
  withChanges,
  writeChanges,
} from "../src/index.ts";

let base = "";
let root = "";
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "dz-overlay-"));
  root = join(base, "repo");
  for (const file of ["a.md", "d/one.md", "d/deep/two.md", "keep/k.md", "keep/l.md", "s/x/S.md"]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), `${file}\n`);
  }
  mkdirSync(join(root, "links"));
  symlinkSync(join(root, "s/x"), join(root, "links/x"), "junction");
  symlinkSync(join(root, "keep"), join(root, "links/keep"), "junction");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const paths = [
  "a.md",
  "d",
  "d/one.md",
  "d/deep",
  "d/deep/two.md",
  "keep",
  "keep/k.md",
  "links",
  "links/x",
  "links/x/S.md",
  "links/keep",
  "links/keep/k.md",
  "links/keep/new.md",
  "new",
  "new/deep",
  "new/deep/n.md",
  "none",
  "../repo/a.md",
];

/** Everything the module can tell about the repository. */
const look = async () => ({
  walk: await walk(root, "", () => true),
  each: await Promise.all(
    paths.map(async (path) => ({
      path,
      text: await readText(root, path),
      list: await listDir(root, path),
      linked: await walkLinked(root, path),
      target: await linkTarget(root, path),
      real: await realFile(root, path),
    })),
  ),
  linked: await walkLinked(root, ""),
});

const cases: Record<string, FileEdit[]> = {
  "a changed text": [{ file: "a.md", range: [1, 1], newText: "x" }],
  "a text changed through a link": [{ file: "links/keep/k.md", range: [1, 1], newText: "x" }],
  "new files": [
    { file: "new/deep/n.md", create: "n\n" },
    { file: "links/keep/new.md", create: "n\n" },
  ],
  "a directory emptied": [
    { file: "d/one.md", delete: true },
    { file: "d/deep/two.md", delete: true },
  ],
  "a directory emptied and filled": [
    { file: "d/deep/two.md", delete: true },
    { file: "d/one.md", delete: true },
    { file: "d/new.md", create: "n\n" },
  ],
  "a link deleted": [{ file: "links/x", delete: true }],
  "the target of a link deleted": [{ file: "s/x/S.md", delete: true }],
};

for (const [name, edits] of Object.entries(cases))
  it(`reads ${name} as it will be on the disk`, async () => {
    const changes = await resolveEdits(root, edits);
    const before = await look();
    const foreseen = await withChanges(root, changes, look);
    // Outside of `withChanges`, and at another root, nothing is different.
    expect(await look()).toEqual(before);
    expect(await withChanges(base, changes, look)).toEqual(before);
    await writeChanges(root, changes);
    expect(foreseen).toEqual(await look());
    expect(foreseen).not.toEqual(before);
  });
