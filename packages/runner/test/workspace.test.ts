import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { prepareWorkspace } from "../src/index.ts";

let base = "";
let root = "";
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "dz-ws-"));
  root = join(base, "repo");
  for (const dir of ["shared/x", "links", ".daedalyze/fixture/data"])
    mkdirSync(join(root, dir), { recursive: true });
  mkdirSync(join(base, "outside"));
  writeFileSync(join(root, "shared/x/a.md"), "original\n");
  writeFileSync(join(root, ".daedalyze/secret.yaml"), "expect: nothing\n");
  writeFileSync(join(base, "outside/o.md"), "o\n");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

it("links of the copy lead into the copy, and never to the scenarios", async () => {
  symlinkSync(join(root, "shared/x"), join(root, "links/x"), "junction");
  symlinkSync(join(root, "gone"), join(root, "links/gone"), "junction");
  symlinkSync(join(root, ".daedalyze"), join(root, "links/dz"), "junction");
  symlinkSync(join(base, "outside"), join(root, "links/out"), "junction");
  const workspace = await prepareWorkspace(root);
  try {
    const at = (path: string) => join(workspace.dir, path);
    expect(lstatSync(at("links/x")).isSymbolicLink()).toBe(true);
    expect(realpathSync(at("links/x"))).toBe(realpathSync(at("shared/x")));
    writeFileSync(at("links/x/a.md"), "changed\n");
    expect(readFileSync(join(root, "shared/x/a.md"), "utf8")).toBe("original\n");
    expect(existsSync(at("links/dz/secret.yaml"))).toBe(false);
    expect(existsSync(at("links/gone"))).toBe(false);
    // A link out of the repository stays what it is.
    expect(realpathSync(at("links/out"))).toBe(realpathSync(join(base, "outside")));
  } finally {
    await workspace.dispose();
  }
  expect(existsSync(join(base, "outside/o.md"))).toBe(true);
});

it("links of a fixture lead into the copy too", async () => {
  const fixture = join(root, ".daedalyze/fixture");
  writeFileSync(join(fixture, "data/f.md"), "f\n");
  symlinkSync(join(fixture, "data"), join(fixture, "linked"), "junction");
  const workspace = await prepareWorkspace(root, { fixture: ".daedalyze/fixture" });
  try {
    expect(realpathSync(join(workspace.dir, "linked"))).toBe(
      realpathSync(join(workspace.dir, "data")),
    );
    expect(readFileSync(join(workspace.dir, "linked/f.md"), "utf8")).toBe("f\n");
  } finally {
    await workspace.dispose();
  }
});
