import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/index.ts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const version = (file: string) =>
  (JSON.parse(readFileSync(join(root, file), "utf8")) as { version: string }).version;

describe("version", () => {
  it("is one for the CLI, every package, the extension and the action", () => {
    const manifests = [
      ...readdirSync(join(root, "packages")).map((name) => `packages/${name}/package.json`),
      "shells/vscode/package.json",
      "action/package.json",
    ];
    for (const file of manifests) expect(version(file), file).toBe(VERSION);
  });
});
