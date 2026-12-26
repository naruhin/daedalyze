import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { defaultLabelStoreFile, defaultRunStoreFile, defaultStoreFile } from "../src/index.ts";

it("keeps every store of a test out of the developer's own data", () => {
  for (const file of [defaultStoreFile(), defaultRunStoreFile(), defaultLabelStoreFile()])
    expect(file.startsWith(tmpdir())).toBe(true);
});
