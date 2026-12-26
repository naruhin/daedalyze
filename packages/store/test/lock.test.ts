import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { takeLock } from "../src/lock.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dz-lock-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("is held by one at a time, and free again once it is given back", async () => {
  const file = join(dir, "deep", "runs.lock");
  const first = await takeLock(file);
  expect(first).toBeDefined();
  expect(await takeLock(file)).toBeUndefined();
  const other = await takeLock(join(dir, "other.lock"));
  expect(other).toBeDefined();
  other?.();
  first?.();
  const second = await takeLock(file);
  expect(second).toBeDefined();
  second?.();
});
