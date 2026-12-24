import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function found(files: Record<string, string>, launchDir?: string): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "dz-permissions-"));
  temps.push(dir);
  mkdirSync(join(dir, "repo"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const repo = {
    root: join(dir, "repo"),
    homeDir: join(dir, "home"),
    ...(launchDir ? { launchDir } : {}),
  };
  return ((await adapter.diagnose?.(repo, ["user", "project"])) ?? []).map(
    (d) => `${d.code} ${d.level} ${d.source.file}:${d.source.range[0]}`,
  );
}
const PROJECT = "repo/.codex/config.toml";
const USER = "home/.codex/config.toml";

describe("commands without a sandbox", () => {
  it("are a warning, and an error when nothing is asked either", async () => {
    const open = 'model = "x"\nsandbox_mode = "danger-full-access"\n';
    expect(await found({ [PROJECT]: open })).toEqual([
      "unrestricted-shell warn .codex/config.toml:2",
    ]);
    expect(await found({ [PROJECT]: `${open}approval_policy = "never"\n` })).toEqual([
      "unrestricted-shell error .codex/config.toml:2",
    ]);
    expect(await found({ [PROJECT]: open, [USER]: 'approval_policy = "never"\n' })).toEqual([
      "unrestricted-shell error .codex/config.toml:2",
    ]);
  });

  it("are found in a permission profile, unless sandbox_mode takes its place", async () => {
    const profile = 'default_permissions = ":danger-full-access"\n';
    expect(await found({ [USER]: profile })).toEqual([
      "unrestricted-shell warn ~/.codex/config.toml:1",
    ]);
    expect(await found({ [USER]: profile, [PROJECT]: 'sandbox_mode = "read-only"\n' })).toEqual([]);
  });

  it("are not found where a closer config or a sandbox holds", async () => {
    expect(await found({ [PROJECT]: 'approval_policy = "never"\n' })).toEqual([]);
    expect(await found({ [PROJECT]: 'sandbox_mode = "workspace-write"\n' })).toEqual([]);
    expect(await found({ [PROJECT]: "sandbox_mode = \n" })).toEqual([]);
    const files = {
      [PROJECT]: 'sandbox_mode = "danger-full-access"\n',
      "repo/web/.codex/config.toml": 'sandbox_mode = "workspace-write"\n',
    };
    expect(await found(files, "web")).toEqual([]);
    expect(await found(files)).toHaveLength(1);
  });
});
