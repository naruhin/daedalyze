import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_FILE, ConfigError, readConfig } from "../src/index.ts";

const dirs: string[] = [];
function repoWith(config?: string): string {
  const root = mkdtempSync(join(tmpdir(), "dz-config-"));
  dirs.push(root);
  if (config !== undefined) {
    mkdirSync(join(root, ".daedalyze"));
    writeFileSync(join(root, CONFIG_FILE), config);
  }
  return root;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("readConfig", () => {
  it("gives strict rules and no sources without a config file", async () => {
    expect(await readConfig(repoWith())).toEqual({
      rules: { mode: "strict", markers: [] },
      sources: [],
    });
  });

  it("reads rules and keeps unknown sections", async () => {
    const config = await readConfig(
      repoWith("rules:\n  mode: all\n  markers: [prefer]\nbudgets:\n  x: 1\n"),
    );
    expect(config.rules).toEqual({ mode: "all", markers: ["prefer"] });
    expect(config).toHaveProperty("budgets", { x: 1 });
  });

  it("throws ConfigError on an invalid mode and on invalid YAML", async () => {
    await expect(readConfig(repoWith("rules:\n  mode: loose\n"))).rejects.toThrow(ConfigError);
    await expect(readConfig(repoWith("rules: [\n"))).rejects.toThrow(/invalid YAML/);
  });
});
