import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/index.ts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const version = (file: string) =>
  (JSON.parse(readFileSync(join(root, file), "utf8")) as { version: string }).version;

describe("version", () => {
  it("is one for the CLI, every package, the IDE shells and the action", () => {
    const manifests = [
      ...readdirSync(join(root, "packages")).map((name) => `packages/${name}/package.json`),
      "shells/vscode/package.json",
      "action/package.json",
    ];
    for (const file of manifests) expect(version(file), file).toBe(VERSION);
    const gradle = readFileSync(join(root, "shells/jetbrains/gradle.properties"), "utf8");
    expect(/^version = (.*)$/m.exec(gradle)?.[1]).toBe(VERSION);
  });
});
