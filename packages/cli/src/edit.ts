import { readFile } from "node:fs/promises";
import { type EditField, type IRPatch, type IRPatchOp, WriteError } from "@daedalyze/adapter-kit";
import { localCounter } from "@daedalyze/engine";
import { resolveComponents } from "@daedalyze/runner";
import {
  applyEdit,
  type Change,
  type EditPreview,
  loadHarness,
  parsePatch,
  previewEdit,
  StalePreviewError,
  StoppedError,
  visible,
} from "@daedalyze/server";
import type { Command } from "commander";
import { type CommonOptions, EXIT, harnessOptions, type IO, json, withCommon } from "./common.ts";
import { UsageError } from "./harness.ts";
import { confirm } from "./model.ts";

export const FIELDS = ["description", "tools", "model", "paths"] as const;
export const INSIST = "write it although a security rule stops what it would run";
const LISTS: readonly string[] = ["tools", "paths"];

interface EditOptions extends CommonOptions {
  remove?: boolean;
  set: string[];
  unset: string[];
  text?: string;
  patch?: string;
  vendor?: string;
  confirm?: string;
  insist?: boolean;
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** What will run, before anything else: a hook or a server is more than its lines in a file. */
function runsText({ runs = [] }: EditPreview): string[] {
  if (runs.length === 0) return [];
  const out = [
    runs.every((run) => run.remote)
      ? "This will send data to another machine. Nothing was connected to try it."
      : "This will run code on your machine. Nothing was started to try it.",
    "",
  ];
  for (const run of runs) {
    out.push(
      `${run.vendor} ${run.kind === "hook" ? "hook" : "MCP server"}`,
      `  runs:      ${run.what}`,
      `  when:      ${run.when}`,
      `  rights:    ${run.rights}`,
    );
    if (run.variables.length > 0)
      out.push(`  is given:  ${run.variables.join(", ")} from your environment`);
    for (const text of run.warnings) out.push(`  warning:   ${text}`);
    out.push("");
  }
  return out;
}

export function previewText(preview: EditPreview): string {
  const out = runsText(preview);
  for (const f of preview.files) {
    if (f.target) out.push(`${f.file} is a link to ${f.target}, which is edited`);
    if (f.link !== undefined) out.push(`delete link ${f.file} -> ${f.link}; its target stays`);
    // `\r` at the end of every line of a Windows file is no news.
    else out.push(f.diff.replace(/\r$/gm, "").trimEnd());
    out.push("");
  }
  const { added, removed } = preview.components;
  for (const n of removed) out.push(`component gone:  ${n.id}  ${n.name}`);
  for (const n of added) out.push(`component new:   ${n.id}  ${n.name}`);
  for (const f of preview.findings.fixed) out.push(`finding fixed:   ${f.message}  [${f.code}]`);
  for (const f of preview.findings.added)
    out.push(`finding new:     ${f.level}: ${f.message}  [${f.code}]`);
  for (const c of preview.budget.contexts) {
    const who = `${c.vendor}, ${c.agent === null ? "main agent" : `agent ${c.agent}`}`;
    out.push(
      c.base === null || c.head === null
        ? `session start:   ${who}: ${c.head === null ? `gone, was ${c.base}` : `new, ${c.head}`} tokens`
        : `session start:   ${who}: ${c.base} -> ${c.head} tokens (${signed(c.delta)})`,
    );
  }
  if (preview.budget.contexts.length === 0) out.push("session start:   no change in tokens");
  for (const f of preview.files) {
    const file = f.target ?? f.file;
    if (f.git === "modified")
      out.push(`warning: ${file} has uncommitted changes; git cannot undo this edit alone`);
    else if (f.git === "untracked")
      out.push(`warning: ${file} is not committed to git, so git cannot undo this edit`);
    else if (f.git === "none") out.push(`warning: there is no git commit to restore ${file} from`);
  }
  return `${visible(out.join("\n"))}\n`;
}

export const readInput = async (name: string): Promise<string> => {
  if (name !== "-") {
    return readFile(name, "utf8").catch((error: Error) => {
      throw new UsageError(`cannot read ${name}: ${error.message}`);
    });
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
};

function knownField(name: string): EditField {
  if ((FIELDS as readonly string[]).includes(name)) return name as EditField;
  throw new UsageError(`no field "${name}"; fields are ${FIELDS.join(", ")}`);
}

/** `--set field=value`; a list takes one item per `--set`, because globs and rules contain commas. */
export function fieldValues(set: readonly string[]): Map<EditField, string | string[]> {
  const values = new Map<EditField, string[]>();
  for (const text of set) {
    const at = text.indexOf("=");
    if (at < 0) throw new UsageError(`--set takes field=value, not "${text}"`);
    const field = knownField(text.slice(0, at).trim());
    const list = values.get(field) ?? [];
    if (list.length > 0 && !LISTS.includes(field))
      throw new UsageError(`${field} is set twice; it takes one value`);
    values.set(field, [...list, text.slice(at + 1)]);
  }
  return new Map(
    [...values].map(([field, list]) => [field, LISTS.includes(field) ? list : (list[0] ?? "")]),
  );
}

function fieldOps(id: string, options: EditOptions): IRPatchOp[] {
  const values = fieldValues(options.set);
  const ops: IRPatchOp[] = [...values].map(([field, value]) => ({
    op: "setField",
    id,
    field,
    value,
  }));
  for (const name of options.unset) {
    const field = knownField(name);
    if (values.has(field)) throw new UsageError(`${field} is both set and unset`);
    ops.push({ op: "setField", id, field, value: null });
  }
  return ops;
}

/** A patch from a file with JSON; `-` reads standard input. */
export async function readPatch(file: string): Promise<IRPatch> {
  const text = await readInput(file);
  try {
    return parsePatch(JSON.parse(text));
  } catch (error) {
    throw new UsageError(`${file} is not a patch: ${(error as Error).message}`);
  }
}

async function patchOf(
  component: string | undefined,
  path: string,
  options: EditOptions,
): Promise<IRPatch> {
  const single = options.remove || options.set.length + options.unset.length > 0 || options.text;
  if (options.patch !== undefined) {
    if (single) throw new UsageError("--patch cannot be combined with --remove, --set or --text");
    return readPatch(options.patch);
  }
  if (!component || !single)
    throw new UsageError("say what to do: --remove, --set, --unset, --text or --patch");
  if (options.remove && (options.text || options.set.length + options.unset.length > 0))
    throw new UsageError("--remove cannot be combined with other changes");

  const harness = await loadHarness(harnessOptions(path, options));
  const vendors = options.vendor ? [options.vendor] : undefined;
  const found = resolveComponents(harness.ir, component, vendors);
  if ("error" in found) throw new UsageError(found.error);
  const [node, ...others] = found.nodes;
  if (!node || others.length > 0) {
    const ids = found.nodes.map((n) => `  ${n.id}`).join("\n");
    throw new UsageError(`"${component}" is there for several vendors; give --vendor:\n${ids}`);
  }
  if (options.remove) return { ops: [{ op: "remove", id: node.id }] };
  const ops = fieldOps(node.id, options);
  if (options.text !== undefined)
    ops.push({ op: "setText", id: node.id, text: await readInput(options.text) });
  return { ops };
}

/**
 * Shows what a patch would do and writes it when the user says yes, or when
 * `--confirm` names exactly this preview. The one way of the CLI to change the harness.
 * Answers whether it was written.
 */
export async function previewAndWrite(
  patch: Change,
  path: string,
  options: CommonOptions & { confirm?: string; insist?: boolean },
  io: IO,
  onExit: (code: number) => void,
  /** Fields the JSON output has besides. */
  more: object = {},
): Promise<boolean> {
  const target = harnessOptions(path, options);
  const asJson = options.format === "json";

  const result = await previewEdit(target, patch, localCounter());
  if ("refused" in result) {
    if (asJson) {
      io.stdout(json({ ...more, ...result }));
      onExit(EXIT.config);
      return false;
    }
    throw new UsageError(visible(result.refused.map((r) => r.reason).join("\n")));
  }
  const { preview } = result;
  const write = async () => {
    const files = await applyEdit(target, patch, preview.id, options).catch((error: unknown) => {
      if (
        error instanceof StalePreviewError ||
        error instanceof StoppedError ||
        error instanceof WriteError
      )
        throw new UsageError(error.message);
      throw error;
    });
    io.stdout(
      asJson ? json({ ...more, id: preview.id, written: files }) : `written: ${files.join(", ")}\n`,
    );
    onExit(EXIT.ok);
  };
  if (preview.files.length === 0) {
    io.stdout(asJson ? json({ ...more, preview }) : "nothing to change\n");
    onExit(EXIT.ok);
    return false;
  }
  const stopped = options.insist ? [] : (preview.stopped ?? []);
  if (stopped.length === 0 && options.confirm !== undefined && options.confirm === preview.id) {
    await write();
    return true;
  }
  io.stdout(asJson ? json({ ...more, preview }) : previewText(preview));
  if (options.confirm !== undefined && options.confirm !== preview.id) {
    throw new UsageError(
      `this is not the change you confirmed: the files or the patch differ. Nothing was written. The id of this one is ${preview.id}`,
    );
  }
  if (stopped.length > 0) {
    if (!asJson)
      io.stdout(
        visible(
          `nothing was written: ${[...new Set(stopped.map((f) => f.message))].join("; ")}. If you want it all the same, add --insist\n`,
        ),
      );
    onExit(EXIT.findings);
    return false;
  }
  if (!asJson && (await confirm("write this change? [y/N] "))) {
    await write();
    return true;
  }
  if (!asJson)
    io.stdout(
      `nothing was written. To write exactly this, add --confirm ${preview.id}${preview.stopped ? " --insist" : ""}\n`,
    );
  onExit(EXIT.ok);
  return false;
}

export const collect = (value: string, all: string[]): string[] => [...all, value];

export function registerEditCommand(root: Command, io: IO, onExit: (code: number) => void): void {
  withCommon(
    root
      .command("edit")
      .description("change a component: shows the change and writes it once you confirm")
      .argument("[component]", "id, name or kind:name of a component, or a part of a rule's text"),
    ["text", "json"],
  )
    .option("--remove", "remove the component")
    .option(
      "--set <field=value>",
      "set description, model, tools or paths; repeat it for each item of a list",
      collect,
      [] as string[],
    )
    .option("--unset <field>", "delete a field", collect, [] as string[])
    .option("--text <file>", "replace the text with that of a file; - reads standard input")
    .option("--patch <file>", "several operations as JSON, also to create components; - for stdin")
    .option("--vendor <id>", "the vendor, when the name is there for several")
    .option("--confirm <id>", "write the change with this preview id, without asking")
    .option("--insist", INSIST)
    .action(async (component: string | undefined, given: string, options: EditOptions) => {
      // With --patch the only argument is the path.
      const path = options.patch !== undefined && component && given === "." ? component : given;
      const patch = await patchOf(component, path, options);
      await previewAndWrite(patch, path, options, io, onExit);
    });
}
