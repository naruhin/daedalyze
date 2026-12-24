import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";
import { CASES, type Case, filesOf, instructionMarks } from "./reality/cases.ts";

const recorded = JSON.parse(
  readFileSync(new URL("./reality/recorded.json", import.meta.url), "utf8"),
) as Record<string, Record<string, string[]>>;
const base = mkdtempSync(join(tmpdir(), "dz-reality-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** What the adapter says is in the context, in the words of `recorded.json`. */
async function computed(example: Case): Promise<string[]> {
  const { launch } = example;
  const at = mkdtempSync(join(base, "case-"));
  const [root, homeDir] = [join(at, "repo"), join(at, "home")];
  const { repo, home, etc } = filesOf(example, { root, home: homeDir });
  const files = {
    ...Object.fromEntries(Object.entries(repo).map(([file, text]) => [`repo/${file}`, text])),
    ...Object.fromEntries(Object.entries(home).map(([file, text]) => [`home/${file}`, text])),
    ...Object.fromEntries(Object.entries(etc).map(([file, text]) => [`etc/${file}`, text])),
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(at, file)), { recursive: true });
    writeFileSync(join(at, file), text);
  }
  const ir = await adapter.parse(
    {
      root,
      homeDir,
      managedDirs: { codex: join(at, "etc") },
      ...(launch ? { launchDir: launch } : {}),
    },
    ["managed", "user", "project"],
  );
  const config = ir.nodes.flatMap((node): string[] => {
    if (node.kind === "hook" && node.handler.type === "command")
      return node.ext?.notLoaded ? [] : [`hook ${node.handler.command}`];
    if (node.kind !== "mcpServer" || node.load === "never") return [];
    return [["server", node.name, node.command, ...(node.args ?? [])].join(" ")];
  });
  const context = adapter
    .resolveContext(ir, { phase: "session-start" })
    .flatMap((item): string[] => {
      const node = ir.nodes.find((n) => n.id === item.nodeId);
      if (node?.kind === "instruction") {
        const { file } = node.source;
        const text = readFileSync(
          file.startsWith("managed:codex/")
            ? join(at, "etc", file.slice("managed:codex/".length))
            : file.startsWith("~/")
              ? join(homeDir, file.slice(2))
              : join(root, file),
        );
        return instructionMarks(text.subarray(0, item.truncate?.max).toString());
      }
      if (node?.kind === "agent") return [`agent: ${node.description}`];
      if (node?.kind !== "skill") return [];
      const name = node.name.slice(node.name.lastIndexOf(":") + 1);
      return [`skill ${name}${item.part === "metadata" ? " with description" : ""}`];
    });
  return [...context, ...config].sort();
}

const versions = Object.keys(recorded);
const latest = versions.at(-1) ?? "";
// Until 0.176 the list of skills had descriptions.
const plain = (marks: readonly string[] = []) =>
  marks.map((m) => m.replace(/ with description$/, ""));
// The IR has no secrets, the real Codex shows them.
const redacted = (marks: readonly string[] = []) =>
  marks.map((m) => m.replace("--api-key k", "--api-key <redacted>"));

describe(`context as in Codex ${versions.join(" and ")}`, () => {
  it("has a record of every case", () => {
    for (const version of versions)
      expect(Object.keys(recorded[version] ?? {})).toEqual(CASES.map((c) => c.name));
  });

  it.each(CASES.map((c) => [c.name, c] as const))("%s", async (name, example) => {
    const marks = await computed(example);
    expect(marks).toEqual(redacted(recorded[latest]?.[name]));
    for (const version of versions)
      expect(plain(marks)).toEqual(plain(redacted(recorded[version]?.[name])));
  });
});
