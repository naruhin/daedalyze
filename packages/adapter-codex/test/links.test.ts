import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const base = mkdtempSync(join(tmpdir(), "dz-codex-links-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

it("follows links to skill folders inside the repository and reports the others", async () => {
  const root = join(base, "repo");
  const skill = "---\nname: review\ndescription: d\n---\n";
  for (const dir of [join(root, ".ai/review"), join(base, "far"), join(root, ".agents/skills")]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(root, ".ai/review/SKILL.md"), skill);
  writeFileSync(join(base, "far/SKILL.md"), skill);
  writeFileSync(join(root, ".agents/skills/README.md"), "x");
  const link = (target: string, name: string) =>
    symlinkSync(target, join(root, ".agents/skills", name), "junction");
  link(join(root, ".ai/review"), "review");
  link(join(base, "far"), "far");
  link(join(root, "nowhere"), "gone");

  const { nodes } = await adapter.parse({ root });
  expect(nodes.map((node) => node.source.file)).toEqual([".agents/skills/review/SKILL.md"]);
  const found = (await adapter.diagnose?.({ root })) ?? [];
  expect(found.map((d) => d.source.file)).toEqual([".agents/skills/far", ".agents/skills/gone"]);
});
