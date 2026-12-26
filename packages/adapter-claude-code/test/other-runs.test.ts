import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function runs(files: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "dz-runs-"));
  temps.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  return adapter.otherRuns?.(await adapter.parse({ root }, ["project", "local"]), { root });
}

it("names the settings that hold a command, in the shared and the local file", async () => {
  const found = await runs({
    ".claude/settings.json": { model: "opus", statusLine: { type: "command", command: "a.sh" } },
    ".claude/settings.local.json": { apiKeyHelper: "key.sh" },
  });
  expect(found).toEqual([
    {
      name: "statusLine",
      value: { type: "command", command: "a.sh" },
      source: { file: ".claude/settings.json", range: [3, 6] },
    },
    {
      name: "apiKeyHelper",
      value: "key.sh",
      source: { file: ".claude/settings.local.json", range: [2, 2] },
    },
  ]);
});

it("names hooks and MCP servers in the header of a component", async () => {
  const found = await runs({
    ".claude/agents/a.md":
      "---\nname: a\ndescription: d\nmcpServers:\n  - docs:\n      command: srv\n---\nText\n",
    ".claude/skills/s/SKILL.md":
      "---\nname: s\ndescription: d\nhooks:\n  Stop:\n    - hooks: [{ type: command, command: x }]\n---\nText\n",
    ".claude/skills/plain/SKILL.md": "---\nname: plain\ndescription: d\n---\nText\n",
  });
  expect(found?.map((run) => run.name).sort()).toEqual([
    "MCP servers of agent a",
    "hooks of skill s",
  ]);
});
