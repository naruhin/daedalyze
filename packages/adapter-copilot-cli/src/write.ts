import {
  type CreateFile,
  type EditField,
  type EditValue,
  editFrontmatter,
  type FieldPlace,
  fieldsOutsideIR,
  type HarnessAdapter,
  isPlainName,
  isSkillName,
  type MetadataChange,
  markdownComponent,
  patchEdits,
  type Removal,
  type RepoRef,
  readText,
  type TextEdit,
} from "@daedalyze/adapter-kit";
import type { HookNode, IRNode, McpServerNode } from "@daedalyze/ir";
import { isRecord, jsonOf, VENDOR } from "./common.ts";
import { MODULAR_FILE, ownerOf, WHOLE_FILE } from "./instructions.ts";
import { add } from "./runs.ts";
import { MAX_DESCRIPTION } from "./skills.ts";

type Cannot = { cannot: string };
type JsonPath = Extract<Removal, { json: unknown }>["json"];

/**
 * Where a hook stands in its file. Its name ends in the name of the file and
 * the position: `.<entry>` directly under the event, `.<group>.<hook>` in a group.
 */
function hookPath({ name, rawEvent, matcher, source: { file } }: HookNode): JsonPath | null {
  const rest = name.slice(`${rawEvent}:${matcher ?? "*"}:`.length);
  for (const form of [/^(.*)\.(\d+)$/s, /^(.*)\.(\d+)\.(\d+)$/s]) {
    const [, from, entry, hook] = form.exec(rest) ?? [];
    // The name of a file may have numbers in it as well.
    const isFile =
      from === "settings" || from === "claude-settings" || file.endsWith(`/${from}.json`);
    if (from === undefined || !isFile) continue;
    const at = ["hooks", rawEvent, Number(entry)];
    return hook === undefined ? at : [...at, "hooks", Number(hook)];
  }
  return null;
}

async function serverPath(node: McpServerNode, repo: RepoRef): Promise<JsonPath> {
  const data = jsonOf((await readText(repo.root, node.source.file)) ?? "");
  return isRecord(data?.mcpServers) ? ["mcpServers", node.name] : [node.name];
}

/** What taking a component out of a Copilot harness means in its files. */
async function removal(node: IRNode, repo: RepoRef): Promise<Removal | Cannot> {
  switch (node.kind) {
    case "instruction":
      // Any file can be imported, code too.
      return node.source.file.endsWith(".md")
        ? "file"
        : { cannot: "it is no file of instructions; take out the import of it" };
    case "agent":
    case "command":
      return "file";
    case "rule":
      return "lines";
    case "skill":
      return "dir";
    case "hook": {
      const path = hookPath(node);
      return path ? { json: path } : { cannot: "its place in the file is not known" };
    }
    case "mcpServer":
      return { json: await serverPath(node, repo) };
    default:
      return { cannot: `removing a ${node.kind} is not supported yet` };
  }
}

function field(
  node: Pick<IRNode, "kind" | "source" | "raw" | "load" | "ext">,
  name: EditField,
  value: EditValue | null,
): FieldPlace | Cannot {
  const { kind, source, raw } = node;
  const { file } = source;
  const header = isRecord(raw) ? raw : {};
  const at = (key: string, more: Partial<FieldPlace> = {}): FieldPlace => ({
    key,
    edit: editFrontmatter,
    ...more,
  });
  switch (name) {
    case "description":
      if (kind !== "agent" && kind !== "skill" && kind !== "command")
        return { cannot: `a ${kind} has no description` };
      if (kind === "agent" && value === null)
        return { cannot: "an agent needs a description to be loaded" };
      if (kind !== "agent" && value !== null && value.length > MAX_DESCRIPTION)
        return { cannot: `Copilot refuses one of more than ${MAX_DESCRIPTION} characters` };
      return at("description");
    case "model":
      if (kind !== "agent") return { cannot: "only agents have a model" };
      if (header.model === undefined && header.models !== undefined)
        return { cannot: "it names several models, in `models`" };
      return at("model");
    case "tools":
      return kind === "agent" ? at("tools") : { cannot: "only agents have a list of tools" };
    case "paths": {
      if (kind !== "instruction" || !MODULAR_FILE.test(file))
        return {
          cannot: "only files of .github/instructions and .claude/rules can be limited to paths",
        };
      const owner = ownerOf(file);
      // Those of a directory off the way to the launch directory reach only what is in it.
      const bound = owner !== "" && node.load === "conditional" && !node.ext?.listed;
      if (bound && Array.isArray(value) && value.some((path) => !path.startsWith(`${owner}/`)))
        return { cannot: `its paths are always inside ${owner}/` };
      const own = file.endsWith(".instructions.md") && header.paths === undefined;
      return own || header.applyTo !== undefined ? at("applyTo", { commas: true }) : at("paths");
    }
  }
}

function text(node: IRNode): "lines" | "body" | Cannot {
  switch (node.kind) {
    case "rule":
      return "lines";
    case "instruction":
      return node.source.file.endsWith(".md") ? "body" : { cannot: "it is no Markdown file" };
    case "skill":
    case "agent":
    case "command":
      return "body";
    default:
      return { cannot: `a ${node.kind} has no text` };
  }
}

/** Order of the keys in a new file. */
const FIELDS = ["description", "tools", "model", "paths"] as const;

function create(op: CreateFile): { file: string; text: TextEdit } | Cannot {
  const { kind, name, layer, text, fields = {} } = op;
  if (layer === "local") return { cannot: "Copilot CLI has no local layer for it" };
  if (kind === "command")
    return { cannot: "Copilot CLI has no commands of its own; create a skill" };
  let file = name;
  const metadata: MetadataChange[] = [];
  if (kind === "instruction") {
    // As in the IR, the name of an instruction is its path.
    if (!WHOLE_FILE.test(name) && !MODULAR_FILE.test(name))
      return {
        cannot:
          "Copilot CLI reads AGENTS.md, .github/copilot-instructions.md and .github/instructions/*.instructions.md; name it by such a path",
      };
  } else {
    if (kind === "skill" ? !isSkillName(name) : !isPlainName(name))
      return { cannot: "the name must be a word of letters, digits and hyphens" };
    if (!fields.description) return { cannot: "it needs a description, by which it is chosen" };
    metadata.push({ key: "name", value: name });
    file = kind === "skill" ? `.github/skills/${name}/SKILL.md` : `.github/agents/${name}.agent.md`;
  }
  const node = {
    kind,
    source: { file, range: [1, 1] as [number, number] },
    raw: {},
    load: "always" as const,
  };
  for (const key of FIELDS) {
    const value = fields[key];
    if (value === undefined) continue;
    const place = field(node, key, value);
    if ("cannot" in place) return place;
    metadata.push({ ...place, value });
  }
  return { file, text: markdownComponent(metadata, text) };
}

/** AGENTS.md of a directory, which others read too, or a file of `.github/instructions` for what paths match. */
export const instructionFile: NonNullable<HarnessAdapter["instructionFile"]> = ({
  dir,
  name,
  paths,
}) =>
  paths
    ? `.github/instructions/${name}.instructions.md`
    : dir
      ? `${dir}/AGENTS.md`
      : ".github/copilot-instructions.md";

export const ownParts: NonNullable<HarnessAdapter["ownParts"]> = (node) => ({
  fields: fieldsOutsideIR(node, ["applyTo"]),
  syntax: [],
});

export const write: NonNullable<HarnessAdapter["write"]> = (ir, patch, repo) =>
  patchEdits(ir, patch, repo, {
    vendor: VENDOR,
    remove: (node) => removal(node, repo),
    text,
    field,
    create,
    add: (op) => add(op, repo),
  });
