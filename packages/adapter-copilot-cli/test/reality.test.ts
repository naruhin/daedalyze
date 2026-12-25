import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ContextPoint } from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";
import { CASES, type Case, filled, instructionMarks } from "./reality/cases.ts";

const recorded = JSON.parse(
  readFileSync(new URL("./reality/recorded.json", import.meta.url), "utf8"),
) as Record<string, Record<string, string[]>>;
const base = mkdtempSync(join(tmpdir(), "dz-copilot-reality-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const textAt = (root: string, node: IRNode) => readFileSync(join(root, node.source.file), "utf8");

/** What the context has at one point, in the words of `recorded.json`. */
function context(ir: HarnessIR, root: string, at: ContextPoint): string[] {
  const nodes = new Map(ir.nodes.map((n) => [n.id, n]));
  let text = "";
  const marks: string[] = [];
  for (const { nodeId, part } of adapter.resolveContext(ir, at)) {
    const node = nodes.get(nodeId) as IRNode;
    if (part === "full" && (node.kind === "instruction" || node.kind === "agent"))
      text += textAt(root, node);
    else if (node.kind === "instruction") marks.push(`listed ${node.source.file}`);
    else if (node.kind === "skill" || node.kind === "command") {
      const about = node.description ?? "";
      marks.push(`skill ${node.name}: ${about.length > 80 ? `${about.length} characters` : about}`);
    } else if (node.kind === "agent") marks.push(`agent ${node.name}: ${node.description}`);
    else if (node.kind === "mcpServer") {
      const { tools = ["*"] } = node.raw as { tools?: string[] };
      const tool = node.args?.[1] ?? "";
      if (tools.includes("*") || tools.includes(tool)) marks.push(`tool ${node.name}-${tool}`);
    }
  }
  return [...instructionMarks(text), ...marks];
}

async function made(example: Case): Promise<{ root: string; ir: HarnessIR }> {
  const root = mkdtempSync(join(base, "case-"));
  const inFiles = filled(example.files, { root: root.replaceAll("\\", "/"), mcp: "mcp" });
  for (const [file, text] of Object.entries(inFiles)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  for (const [path, target] of Object.entries(example.links ?? {})) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    const to = join(dirname(join(root, path)), target);
    // Windows links files only for administrators; a copy reads the same.
    if (/\.md$/.test(path)) copyFileSync(to, join(root, path));
    else symlinkSync(to, join(root, path), "junction");
  }
  const repo = { root, ...(example.launch ? { launchDir: example.launch } : {}) };
  return { root, ir: await adapter.parse(repo) };
}

async function computed(example: Case): Promise<string[]> {
  const { root, ir } = await made(example);
  const start = context(ir, root, { phase: "session-start" });
  const { view, agent } = example;
  return [
    ...start,
    ...(view ? context(ir, root, { phase: "file-access", path: view }) : []).map(
      (m) => `on view: ${m}`,
    ),
    ...(agent ? context(ir, root, { phase: "session-start", agent }) : []).map(
      (m) => `subagent: ${m}`,
    ),
  ].sort();
}

const versions = Object.keys(recorded);
/** Patterns are compared by what they match. The user layer is not read yet. */
const comparable = (marks: readonly string[] = []) =>
  marks
    .filter((m) => !m.startsWith("hook ") && !m.endsWith("I-user"))
    .map((m) => m.replace(/(listed \S+) for .*/, "$1"))
    .sort();

/** Not modelled, each with its reason. */
const APART: Record<string, string> = {
  "servers and hooks by directory when only the launch directory is trusted":
    "the repository is taken for trusted",
  "a subagent with a server of its own": "servers of a single agent are not read",
  "what hooks print": "what a hook prints is not part of resolveContext",
  "the general agent": "built-in agents are not in the IR",
};

describe(`context as in Copilot CLI ${versions.join(" and ")}`, () => {
  it("has a record of every case", () => {
    for (const version of versions)
      expect(Object.keys(recorded[version] ?? {})).toEqual(CASES.map((c) => c.name));
  });

  it.each(CASES.filter((c) => !APART[c.name]).map((c) => [c.name, c] as const))(
    "%s",
    async (name, example) => {
      const marks = comparable(await computed(example));
      for (const version of versions) expect(marks).toEqual(comparable(recorded[version]?.[name]));
    },
  );

  /** In force, but not run: by their matcher, on this system, or by a test of their own. */
  const WAITING: Record<string, string[]> = {
    "shapes of hooks": ["powershell", "tool-bash", "tool-claude-bash", "tool-part"],
    "variables and the directory of hooks": ["cwd-from-launch", "starts-in-launch"],
  };
  const withHooks = CASES.filter((c) => JSON.stringify(c.files).includes("HOOK_LOG"));
  it.each(withHooks.filter((c) => !APART[c.name]).map((c) => [c.name, c] as const))(
    "hooks: %s",
    async (name, example) => {
      const { ir } = await made(example);
      const inForce = ir.nodes.flatMap((n) =>
        n.kind === "hook" && !n.ext?.notLoaded && n.handler.type === "command"
          ? (/echo ([\w-]+) >>/.exec(n.handler.command)?.[1] ?? [])
          : [],
      );
      for (const version of versions) {
        const ran = (recorded[version]?.[name] ?? []).flatMap((m) =>
          m.startsWith("hook ") ? [m.slice("hook ".length)] : [],
        );
        expect(inForce.sort()).toEqual([...ran, ...(WAITING[name] ?? [])].sort());
      }
    },
  );
});
