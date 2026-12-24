import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function missing(files: Record<string, string>): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), "dz-hooks-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  return ((await adapter.diagnose?.({ root })) ?? [])
    .map((d) => `${d.source.file}: ${/ runs (.+), which/.exec(d.message)?.[1]}`)
    .sort();
}

const hooks = (...commands: string[]) =>
  JSON.stringify({
    hooks: { Stop: [{ hooks: commands.map((command) => ({ type: "command", command })) }] },
  });
const FROM_GIT = '/usr/bin/python3 "$(git rev-parse --show-toplevel)/.codex/hooks/a.py"';

describe("hooks without their script", () => {
  it("are found in hooks.json and config.toml", async () => {
    const files = {
      ".git/HEAD": "",
      ".codex/hooks.json": hooks(FROM_GIT, "./scripts/b.sh", "python3 ~/.codex/hooks/c.py"),
      ".codex/config.toml":
        '[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "./scripts/d.sh"\n',
    };
    expect(await missing(files)).toEqual([
      ".codex/config.toml: scripts/d.sh",
      ".codex/hooks.json: .codex/hooks/a.py",
      ".codex/hooks.json: scripts/b.sh",
    ]);
    expect(
      await missing({
        ...files,
        ".codex/hooks/a.py": "",
        "scripts/b.sh": "",
        "scripts/d.sh": "",
      }),
    ).toEqual([]);
  });

  it("are not guessed when the directory is not the root of a git repository", async () => {
    expect(await missing({ ".codex/hooks.json": hooks(FROM_GIT) })).toEqual([]);
  });
});
