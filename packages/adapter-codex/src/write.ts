import {
  type EditField,
  type EditValue,
  editFrontmatter,
  eventMapPath,
  type FieldPlace,
  type HarnessAdapter,
  patchEdits,
  type Removal,
  readText,
  type TextPlace,
} from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";
import { parse as parseJsonc } from "jsonc-parser";
import { editToml, editTomlText } from "./toml.ts";

/**
 * What taking a component out of a Codex harness means in its files.
 * Components defined in `config.toml` cannot be removed yet.
 */
async function removal(node: IRNode, root: string): Promise<Removal | { cannot: string }> {
  const inToml = node.source.file.endsWith("config.toml");
  switch (node.kind) {
    case "instruction":
      return "file";
    case "rule":
      return "lines";
    case "skill":
      return node.source.file.endsWith("/SKILL.md")
        ? "dir"
        : { cannot: "its SKILL.md is not in a directory of its own" };
    case "agent":
      return inToml ? { cannot: "agents in config.toml cannot be removed yet" } : "file";
    case "hook": {
      if (!node.source.file.endsWith(".json"))
        return { cannot: "hooks in config.toml cannot be removed yet" };
      const path = eventMapPath(node);
      if (!path) return { cannot: "its place in hooks.json is not known" };
      // hooks.json holds the event map either bare or under `hooks`.
      const data = parseJsonc((await readText(root, node.source.file)) ?? "{}") as unknown;
      const wrapped =
        typeof data === "object" &&
        data !== null &&
        typeof (data as Record<string, unknown>).hooks === "object";
      return { json: wrapped ? ["hooks", ...path] : path };
    }
    default:
      return { cannot: `removing a ${node.kind} is not supported yet` };
  }
}

function field(
  node: IRNode,
  name: EditField,
  value: EditValue | null,
): FieldPlace | { cannot: string } {
  if (node.kind !== "skill" && node.kind !== "agent")
    return { cannot: `Codex has no ${name} for a ${node.kind}` };
  if (name === "description") {
    if (value === null) return { cannot: `Codex needs the description of a ${node.kind}` };
    return { key: name, edit: node.kind === "skill" ? editFrontmatter : editToml };
  }
  if (name === "model" && node.kind === "agent") return { key: name, edit: editToml };
  return { cannot: `Codex has no ${name} for a ${node.kind}` };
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
  });
