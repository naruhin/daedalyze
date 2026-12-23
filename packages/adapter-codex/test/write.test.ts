import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyFileEdits } from "@daedalyze/adapter-kit";
import { writeConformanceSuite } from "@daedalyze/adapter-kit/conformance";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo");
const copies: string[] = [];
afterEach(() => {
  for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("codex write: remove", () => {
  it("removes a hook from hooks.json, an agent file and AGENTS.md rules", async () => {
    const root = mkdtempSync(join(tmpdir(), "dz-write-"));
    copies.push(root);
    cpSync(fixture, root, { recursive: true });
    const before = await adapter.parse({ root }, ["project"]);
    const hook = "codex:hook:project:PreToolUse:^Bash$:0.0";
    const agent = before.nodes.find((n) => n.kind === "agent")?.id ?? "";
    const rule = before.nodes.find((n) => n.kind === "rule" && n.source.file === "AGENTS.md");
    const write = adapter.write;
    if (!write) throw new Error("no write");
    const result = await write(
      before,
      { ops: [hook, agent, rule?.id ?? ""].map((id) => ({ op: "remove" as const, id })) },
      { root },
    );
    if ("refused" in result) throw new Error(result.refused[0]?.reason);
    await applyFileEdits(root, result.edits);
    const after = await adapter.parse({ root }, ["project"]);
    const gone = before.nodes
      .map((n) => n.id)
      .filter((id) => !after.nodes.some((n) => n.id === id));
    expect(gone.sort()).toEqual([agent, hook, rule?.id].sort());
    expect(
      JSON.parse(readFileSync(join(root, ".codex/hooks.json"), "utf8")).hooks.PreToolUse,
    ).toEqual([{ matcher: "^Bash$", hooks: [] }]);
  });
});

/** Parse, write, parse again on every fixture with a harness of this vendor. */
const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
for (const [name, writes] of [
  [
    "basic",
    [
      ...["rule", "instruction", "skill", "agent"].flatMap((k) => [`${k}:setText`, `${k}:remove`]),
      "skill:description",
      "agent:description",
      "agent:model",
      "hook:remove",
    ],
  ],
  ["codex-plugins", []],
] as const)
  writeConformanceSuite(adapter, { fixture: join(fixtures, name), writes });
