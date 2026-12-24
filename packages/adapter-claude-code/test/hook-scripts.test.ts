/* biome-ignore-all lint/suspicious/noTemplateCurlyInString: variables of hook commands */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

type Hook = string | { command: string; args?: string[]; shell?: string };

/** The scripts reported as missing, for hooks in a repository with these files. */
async function missing(hooks: Hook[], files: string[] = [], launchDir?: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), "dz-hooks-"));
  roots.push(root);
  const entries = hooks.map((hook) => ({
    type: "command",
    ...(typeof hook === "string" ? { command: hook } : hook),
  }));
  const settings = `${launchDir ? `${launchDir}/` : ""}.claude/settings.json`;
  for (const [file, text] of [
    ...files.map((file) => [file, ""] as const),
    [settings, JSON.stringify({ hooks: { Stop: [{ hooks: entries }] } }, null, 2)] as const,
  ]) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  const found = (await adapter.diagnose?.({ root, ...(launchDir ? { launchDir } : {}) })) ?? [];
  return found
    .filter((d) => d.code === "missing-hook-script")
    .map((d) => / runs (.+), which/.exec(d.message)?.[1] ?? d.message);
}

describe("hooks without their script", () => {
  it.each<[Hook, string]>([
    ["./scripts/guard.sh", "scripts/guard.sh"],
    ["scripts/guard.sh --strict", "scripts/guard.sh"],
    ['"$CLAUDE_PROJECT_DIR"/.claude/hooks/a.sh', ".claude/hooks/a.sh"],
    ['python3 "${CLAUDE_PROJECT_DIR}/.claude/hooks/a.py"', ".claude/hooks/a.py"],
    ["node ${CLAUDE_PROJECT_DIR:-.}/hooks/a.mjs", "hooks/a.mjs"],
    ['bash "my hooks/a.sh"', "my hooks/a.sh"],
    ["FOO=1 exec node hooks/a.js", "hooks/a.js"],
    ["uv run --script hooks/a.py", "hooks/a.py"],
    ["uv run python hooks/a.py", "hooks/a.py"],
    ["./a.sh 2>/dev/null || true", "a.sh"],
    ["pwsh -NoProfile -ExecutionPolicy Bypass -File hooks/a.ps1", "hooks/a.ps1"],
    [{ command: "${CLAUDE_PROJECT_DIR}/hooks/a b.sh", args: [] }, "hooks/a b.sh"],
    [{ command: "node", args: ["${CLAUDE_PROJECT_DIR}/hooks/a.js", "--fix"] }, "hooks/a.js"],
  ])("finds %j", async (hook, script) => {
    expect(await missing([hook])).toEqual([script]);
    expect(await missing([hook], [script])).toEqual([]);
  });

  it("leaves alone what cannot be told or is not meant to be in the repository", async () => {
    expect(
      await missing([
        "npx biome format --write",
        "pnpm format",
        "make fmt",
        "notify-send done",
        "node ~/.claude/notify.cjs",
        "/opt/acme/guard",
        "C:/tools/guard.exe",
        "${CLAUDE_PLUGIN_ROOT}/scripts/format.sh",
        "$CLAUDE_PROJECT_DIRECTORY/a.sh",
        "$HOOKS/a.sh",
        "../shared/guard.sh",
        "./node_modules/.bin/prettier --write",
        "node dist/hook.js",
        "[ -f ./a.sh ] && ./a.sh",
        "if [ -f ./a.sh ]; then ./a.sh; fi",
        "cd hooks && ./a.sh",
        "cat | ./a.sh",
        "$(which node) ./a.js",
        "bash -c './a.sh'",
        "node -e 'require(\"./a.js\")'",
        "python -m hooks.guard",
        "uv run python -m hooks.guard",
        "bash __TOOL_DIR__/hooks/a.sh",
        "bun run lint",
        "node .claude\\hooks\\a.js",
        "echo 'unfinished",
        "",
        { command: "& ./a.ps1", shell: "powershell" },
      ]),
    ).toEqual([]);
  });

  it("looks from the launch directory and from the root", async () => {
    const hooks = ["./here.sh", "./root.sh", "$CLAUDE_PROJECT_DIR/root.sh", "./none.sh"];
    expect(await missing(hooks, ["web/here.sh", "root.sh"], "web")).toEqual([
      "web/root.sh",
      "web/none.sh",
    ]);
  });

  it("names the hook and its line", async () => {
    await missing(["true", "./a.sh"]);
    const [found] = (await adapter.diagnose?.({ root: roots.at(-1) ?? "" })) ?? [];
    expect(found).toMatchObject({
      vendor: "claude-code",
      nodeId: "claude-code:hook:project:Stop:*:0.1",
      source: { file: ".claude/settings.json", range: [10, 13] },
    });
  });
});
