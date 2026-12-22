import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDatabase, migrateLegacyCache } from "../src/index.ts";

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

describe("migrateDatabase", () => {
  const dirs: string[] = [];
  const base = () => {
    const dir = mkdtempSync(join(tmpdir(), "dz-data-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("moves the database and its WAL files into a new directory", () => {
    const root = base();
    const from = join(root, "cache", "runs.sqlite");
    const to = join(root, "data", "daedalyze", "runs.sqlite");
    mkdirSync(join(root, "cache"));
    writeFileSync(from, "db");
    writeFileSync(`${from}-wal`, "wal");
    expect(migrateDatabase(from, to)).toBe(to);
    expect(readFileSync(to, "utf8")).toBe("db");
    expect(readFileSync(`${to}-wal`, "utf8")).toBe("wal");
    expect(existsSync(from)).toBe(false);
    expect(existsSync(`${from}-wal`)).toBe(false);
  });

  it("keeps an existing database at the new place and leaves the old one alone", () => {
    const root = base();
    const from = join(root, "old.sqlite");
    const to = join(root, "new.sqlite");
    writeFileSync(from, "old");
    writeFileSync(to, "new");
    expect(migrateDatabase(from, to)).toBe(to);
    expect(readFileSync(from, "utf8")).toBe("old");
  });

  it("returns the new path when there is nothing to move", () => {
    const root = base();
    const to = join(root, "data", "runs.sqlite");
    expect(migrateDatabase(join(root, "none.sqlite"), to)).toBe(to);
    expect(existsSync(join(root, "data"))).toBe(false);
  });

  it("stays at the old path when the move fails", () => {
    const root = base();
    const from = join(root, "runs.sqlite");
    writeFileSync(from, "db");
    writeFileSync(`${from}-wal`, "wal");
    // A file where the target's directory should be: the move cannot happen.
    writeFileSync(join(root, "blocked"), "");
    expect(migrateDatabase(from, join(root, "blocked", "runs.sqlite"))).toBe(from);
    expect(readFileSync(from, "utf8")).toBe("db");
    expect(readFileSync(`${from}-wal`, "utf8")).toBe("wal");
  });
});
