import {
  type CreateFile,
  type EditField,
  type EditValue,
  editBody,
  editFrontmatter,
  eventMapPath,
  type FieldPlace,
  type HarnessAdapter,
  isPlainName,
  isSkillName,
  launchDirOf,
  markdownComponent,
  patchEdits,
  type Removal,
  readText,
  type TextEdit,
  type TextPlace,
} from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";
import { parse as parseJsonc } from "jsonc-parser";
import { editToml, editTomlText, removeFromConfig } from "./toml.ts";

/** What taking a component out of a Codex harness means in its files. */
async function removal(node: IRNode, root: string): Promise<Removal | { cannot: string }> {
  const { file } = node.source;
  switch (node.kind) {
    case "instruction":
    case "agent":
      return "file";
    case "rule":
      return "lines";
    case "skill":
      return file.endsWith("/SKILL.md")
        ? "dir"
        : { cannot: "its SKILL.md is not in a directory of its own" };
    case "hook": {
      if (file.endsWith("config.toml")) {
        const path = eventMapPath({ ...node, name: node.name.replace(/@config\.toml$/, "") });
        return path
          ? { path: ["hooks", ...path], edit: removeFromConfig }
          : { cannot: "its place in config.toml is not known" };
      }
      const path = file.endsWith(".json") ? eventMapPath(node) : null;
      if (!path) return { cannot: "its place in hooks.json is not known" };
      // hooks.json holds the event map either bare or under `hooks`.
      const data = parseJsonc((await readText(root, file)) ?? "{}") as unknown;
      const wrapped =
        typeof data === "object" &&
        data !== null &&
        typeof (data as Record<string, unknown>).hooks === "object";
      return { json: wrapped ? ["hooks", ...path] : path };
    }
    case "mcpServer":
      return file.endsWith("config.toml")
        ? { path: ["mcp_servers", node.name], edit: removeFromConfig }
        : { cannot: "its place in the file is not known" };
    default:
      return { cannot: `removing a ${node.kind} is not supported yet` };
  }
}

const GUIDANCE_FILE = /^(?:[^/]+\/)*AGENTS(?:\.override)?\.md$/;

function create(
  op: CreateFile,
  launch: string,
): { file: string; text: TextEdit } | { cannot: string } {
  const { kind, name, layer, text, fields = {} } = op;
  if (layer === "local") return { cannot: "Codex has no local layer" };
  const extra = Object.keys(fields).find(
    (f) => !(f === "description" && kind !== "instruction") && !(f === "model" && kind === "agent"),
  );
  if (kind === "command") return { cannot: "Codex has no commands in a repository" };
  if (extra) return { cannot: `Codex has no ${extra} for this kind (${kind})` };
  if (kind === "instruction")
    return GUIDANCE_FILE.test(name)
      ? { file: name, text: editBody("", text) }
      : { cannot: "Codex reads only AGENTS.md files; name it by such a path" };
  if (kind === "skill" ? !isSkillName(name) : !isPlainName(name))
    return { cannot: "the name must be a word of letters, digits and hyphens" };
  const { description, model } = fields;
  if (typeof description !== "string")
    return { cannot: "it needs a description, by which it is chosen" };
  if (kind === "skill") {
    const metadata = [
      { key: "name", value: name },
      { key: "description", value: description },
    ];
    return { file: `.agents/skills/${name}/SKILL.md`, text: markdownComponent(metadata, text) };
  }
  let toml: TextEdit = editToml("", { key: "name", value: name });
  for (const [key, value] of [
    ["description", description],
    ["model", model],
  ] as const)
    if (typeof toml === "string" && typeof value === "string")
      toml = editToml(toml, { key, value });
  if (typeof toml === "string")
    toml = editTomlText(toml, { key: "developer_instructions", value: text });
  // Codex reads agents of the directory it is started in.
  return { file: `${launch === "" ? "" : `${launch}/`}.codex/agents/${name}.toml`, text: toml };
}

function field(
  node: IRNode,
  name: EditField,
  value: EditValue | null,
): FieldPlace | { cannot: string } {
  if (node.kind !== "skill" && node.kind !== "agent")
    return { cannot: `Codex has no ${name} for this kind (${node.kind})` };
  if (name === "description") {
    if (value === null) return { cannot: `Codex needs a description to offer the ${node.kind}` };
    return { key: name, edit: node.kind === "skill" ? editFrontmatter : editToml };
  }
  if (name === "model" && node.kind === "agent") return { key: name, edit: editToml };
  return { cannot: `Codex has no ${name} for this kind (${node.kind})` };
}

function text(node: IRNode): TextPlace | { cannot: string } {
  switch (node.kind) {
    case "rule":
      return "lines";
    case "instruction":
    case "skill":
      return "body";
    case "agent":
      return { key: "developer_instructions", edit: editTomlText };
    default:
      return { cannot: `a ${node.kind} has no text` };
  }
}

export const write: NonNullable<HarnessAdapter["write"]> = (ir, patch, repo) =>
  patchEdits(ir, patch, repo, {
    vendor: "codex",
    remove: (node) => removal(node, repo.root),
    text,
    field,
    create: (op) => create(op, launchDirOf(repo)),
  });
