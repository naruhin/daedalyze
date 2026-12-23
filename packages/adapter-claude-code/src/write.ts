import {
  type EditField,
  type EditValue,
  editFrontmatter,
  eventMapPath,
  type FieldPlace,
  type HarnessAdapter,
  patchEdits,
  type Removal,
} from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";

/** What taking a component out of a Claude Code harness means in its files. */
function removal(node: IRNode): Removal | { cannot: string } {
  switch (node.kind) {
    case "instruction":
    case "agent":
    case "command":
      return "file";
    case "rule":
      return "lines";
    case "skill":
      // A skill is its directory: SKILL.md and the files next to it.
      return node.source.file.endsWith("/SKILL.md")
        ? "dir"
        : { cannot: "its SKILL.md is not in a directory of its own" };
    case "hook": {
      const path = node.source.file.endsWith(".json") ? eventMapPath(node) : null;
      return path
        ? { json: ["hooks", ...path] }
        : { cannot: "its place in the settings file is not known" };
    }
    default:
      return { cannot: `removing a ${node.kind} is not supported yet` };
  }
}

/** Files Claude Code reads metadata of: `.claude/rules/**`, relative to the directory with `.claude`. */
const RULE_FILE = /^(?:(.*)\/)?\.claude\/rules\/.+\.md$/;

function field(
  node: IRNode,
  name: EditField,
  value: EditValue | null,
): FieldPlace | { cannot: string } {
  const at = (key: string, more: Partial<FieldPlace> = {}): FieldPlace => ({
    key,
    edit: editFrontmatter,
    ...more,
  });
  const has = node.kind === "agent" || node.kind === "skill" || node.kind === "command";
  if (!has && node.kind !== "instruction") return { cannot: `a ${node.kind} has no such field` };
  if (!node.source.file.endsWith(".md")) return { cannot: "it is not in a Markdown file" };
  switch (name) {
    case "description":
      if (!has) return { cannot: "instructions have no description" };
      return node.kind === "agent" && value === null
        ? { cannot: "an agent needs a description to be loaded" }
        : at("description");
    case "model":
      return has ? at("model") : { cannot: "instructions have no model" };
    case "tools":
      // `allowed-tools` of a skill or a command grants permissions, it limits nothing.
      return node.kind === "agent"
        ? at("tools", { commas: true })
        : { cannot: "only agents have a list of tools" };
    case "paths": {
      const match = RULE_FILE.exec(node.source.file);
      if (node.kind !== "instruction" || !match)
        return { cannot: "only files of .claude/rules can be limited to paths" };
      if (value === null || typeof value === "string") return at("paths");
      const owner = match[1] ? `${match[1]}/` : "";
      if (value.some((path) => !path.startsWith(owner)))
        return { cannot: `its paths are always inside ${owner}` };
      return at("paths", { value: value.map((path) => path.slice(owner.length)) });
    }
  }
}

function text(node: IRNode): "lines" | "body" | { cannot: string } {
  switch (node.kind) {
    case "rule":
      return "lines";
    case "instruction":
    case "skill":
    case "agent":
    case "command":
      return "body";
    default:
      return { cannot: `a ${node.kind} has no text` };
  }
}

export const write: NonNullable<HarnessAdapter["write"]> = (ir, patch, repo) =>
  patchEdits(ir, patch, repo, { vendor: "claude-code", remove: removal, text, field });
