import {
  type CreateFile,
  type EditField,
  type EditValue,
  editFrontmatter,
  eventMapPath,
  type FieldPlace,
  fieldsOutsideIR,
  type HarnessAdapter,
  isPlainName,
  isSkillName,
  type MetadataChange,
  markdownComponent,
  matchesIn,
  patchEdits,
  type Removal,
  type TextEdit,
} from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";
import { add } from "./runs.ts";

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
    case "mcpServer":
      return node.source.file.endsWith(".mcp.json")
        ? { json: ["mcpServers", node.name] }
        : { cannot: "its place in the file is not known" };
    default:
      return { cannot: `removing a ${node.kind} is not supported yet` };
  }
}

/** Files Claude Code reads metadata of: `.claude/rules/**`, relative to the directory with `.claude`. */
const RULE_FILE = /^(?:(.*)\/)?\.claude\/rules\/.+\.md$/;

function field(
  node: { kind: IRNode["kind"]; source: { file: string } },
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

const MEMORY_FILE = /^(?:[^/]+\/)*CLAUDE(\.local)?\.md$/;

/** Order of the keys in a new file. */
const FIELDS = ["description", "tools", "model", "paths"] as const;

function create(op: CreateFile): { file: string; text: TextEdit } | { cannot: string } {
  const { kind, name, layer, text, fields = {} } = op;
  let file: string;
  const metadata: MetadataChange[] = [];
  if (kind === "instruction") {
    // As in the IR, the name of an instruction is its path.
    const memory = MEMORY_FILE.exec(name);
    if (!memory && !RULE_FILE.test(name))
      return {
        cannot: "Claude Code reads CLAUDE.md and .claude/rules/*.md; name it by such a path",
      };
    if ((memory?.[1] !== undefined) !== (layer === "local"))
      return { cannot: "CLAUDE.local.md is the instruction of the local layer, and the only one" };
    file = name;
  } else {
    if (layer === "local") return { cannot: `Claude Code has no local ${kind}s` };
    if (kind === "skill" ? !isSkillName(name) : !isPlainName(name))
      return { cannot: "the name must be a word of letters, digits and hyphens" };
    if (kind !== "command" && !fields.description)
      return { cannot: "it needs a description, by which it is chosen" };
    if (kind !== "command") metadata.push({ key: "name", value: name });
    file =
      kind === "skill"
        ? `.claude/skills/${name}/SKILL.md`
        : `.claude/${kind === "agent" ? "agents" : "commands"}/${name}.md`;
  }
  const node = { kind, source: { file } };
  for (const key of FIELDS) {
    const value = fields[key];
    if (value === undefined) continue;
    const place = field(node, key, value);
    if ("cannot" in place) return place;
    metadata.push({ ...place, value: place.value ?? value });
  }
  return { file, text: markdownComponent(metadata, text) };
}

/** CLAUDE.md of a directory, or a file of `.claude/rules` for what paths match. */
export const instructionFile: NonNullable<HarnessAdapter["instructionFile"]> = ({
  dir,
  name,
  paths,
}) => `${dir && !paths ? `${dir}/` : ""}${paths ? `.claude/rules/${name}.md` : "CLAUDE.md"}`;

/** Arguments and values Claude Code puts in, output of a command, imports of a file. */
const SYNTAX = {
  called: [/\$ARGUMENTS\b(?:\[\d+\])?/g, /(?<=^|\s)!`[^`\n]+`/gm],
  any: [/\$\{CLAUDE_\w+\}/g],
  instruction: [/(?<=^|\s)@(?:~\/|\.{1,2}\/)?[\w-][\w./-]*\.\w+\b/gm],
};

export const ownParts: NonNullable<HarnessAdapter["ownParts"]> = (node, text) => ({
  fields: fieldsOutsideIR(node),
  syntax: matchesIn(text, [
    ...SYNTAX.any,
    ...(node.kind === "skill" || node.kind === "command" ? SYNTAX.called : []),
    ...(node.kind === "instruction" ? SYNTAX.instruction : []),
  ]),
});

export const write: NonNullable<HarnessAdapter["write"]> = (ir, patch, repo) =>
  patchEdits(ir, patch, repo, {
    vendor: "claude-code",
    remove: removal,
    text,
    field,
    create,
    add: (op) => add(op, repo),
  });
