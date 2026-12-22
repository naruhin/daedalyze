import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrateLegacyCache } from "../src/index.ts";

describe("migrateLegacyCache", () => {
  const dirs: string[] = [];
  const base = () => {
    const dir = mkdtempSync(join(tmpdir(), "dz-cache-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("moves the cache of the former name to the new one", () => {
    const root = base();
    mkdirSync(join(root, "harness-devtools"));
    writeFileSync(join(root, "harness-devtools", "store.sqlite"), "db");
    const current = join(root, "daedalyze");
    expect(migrateLegacyCache(root, current)).toBe(current);
    expect(readFileSync(join(current, "store.sqlite"), "utf8")).toBe("db");
    expect(existsSync(join(root, "harness-devtools"))).toBe(false);
  });

  it("keeps an existing new cache and leaves the old one alone", () => {
    const root = base();
    mkdirSync(join(root, "harness-devtools"));
    mkdirSync(join(root, "daedalyze"));
    expect(migrateLegacyCache(root, join(root, "daedalyze"))).toBe(join(root, "daedalyze"));
    expect(existsSync(join(root, "harness-devtools"))).toBe(true);
  });

  it("returns the new path when there is nothing to move", () => {
    const root = base();
    expect(migrateLegacyCache(root, join(root, "daedalyze"))).toBe(join(root, "daedalyze"));
    expect(existsSync(join(root, "daedalyze"))).toBe(false);
  });
});
