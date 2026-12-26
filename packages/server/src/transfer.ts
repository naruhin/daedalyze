import { posix } from "node:path";
import {
  type HarnessAdapter,
  type IRPatchOp,
  isBinary,
  isSkillName,
  readOnce,
  readText,
  walk,
} from "@daedalyze/adapter-kit";
import { type DriftItem, nodeText, SourceReader } from "@daedalyze/engine";
import type { IRNode } from "@daedalyze/ir";
import { withPatch } from "./edit.ts";
import { ADAPTERS, driftReport, type Harness, type HarnessOptions, loadHarness } from "./host.ts";
import {
  TRANSFER_KINDS,
  type TransferLoss,
  type TransferParams,
  type TransferPlan,
} from "./protocol.ts";

/**
 * A component of one vendor carried over to another, as a patch. Everything
 * goes through the IR: the adapter of the source says what only its vendor
 * knows, the one of the target where things belong. What gets lost is part of
 * the plan, so it is read before anything is written.
 */

const CARRIED: readonly string[] = TRANSFER_KINDS;

class Refusal extends Error {
  readonly needs: "description" | undefined;
  constructor(reason: string, needs?: "description") {
    super(reason);
    this.needs = needs;
  }
}
const refuse = (reason: string, needs?: "description"): never => {
  throw new Refusal(reason, needs);
};

const lastPart = (name: string) => name.slice(name.lastIndexOf(":") + 1);
/** As a name of the Agent Skills format, which `drift` takes for the same name. */
const skillName = (name: string) =>
  lastPart(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** The directory an instruction is about: the only one it is limited to, else that of its file. */
function aboutOf(node: IRNode): { dir: string; name: string; paths?: string[] } {
  const { file } = node.source;
  const name = posix.basename(file).replace(/(?:\.instructions)?\.md$/, "");
  const paths = node.scope?.paths;
  const only = paths?.length === 1 ? /^([^*?[\]{}]+)\/\*\*$/.exec(paths[0] ?? "")?.[1] : undefined;
  if (only) return { dir: only, name };
  if (paths && paths.length > 0) return { dir: "", name, paths };
  // `.claude/` and `.github/` belong to the directory around them.
  const dir = posix.dirname(file).replace(/(?:^|\/)\.(?:claude|github|codex)(?:\/.*)?$/, "");
  return { dir: dir === "." ? "" : dir, name };
}

/** The item of `drift` about a component and another vendor. */
async function pairOf(harness: Harness, id: string, to: string): Promise<DriftItem | undefined> {
  const { items } = await driftReport(harness);
  return items.find(
    (item) =>
      item.sides.some((s) => s.nodeId === id) &&
      (item.missingIn === to || item.sides.some((s) => s.vendor === to)),
  );
}

const otherSide = (item: DriftItem | undefined, id: string): string | undefined =>
  item?.sides.find((s) => s.nodeId !== id)?.nodeId;

const nodesOf = (harness: Harness): IRNode[] =>
  [...harness.parts, ...harness.apart].flatMap((p) => p.ir.nodes);

/** Files next to the SKILL.md of a skill: those that can be copied, and why others cannot. */
async function filesOf(
  harness: Harness,
  node: IRNode,
): Promise<{ copies: { path: string; from: string }[]; losses: TransferLoss[] }> {
  const { file } = node.source;
  if (!file.endsWith("/SKILL.md")) return { copies: [], losses: [] };
  const dir = posix.dirname(file);
  const copies: { path: string; from: string }[] = [];
  const losses: TransferLoss[] = [];
  for (const from of await walk(harness.repo.root, dir, (path) => path !== file)) {
    const path = posix.relative(dir, from);
    const text = await readText(harness.repo.root, from, { part: true });
    if (text === null || isBinary(text))
      losses.push({ what: path, reason: "it is no text; copy the file by hand" });
    else copies.push({ path, from });
  }
  return { copies, losses };
}

/** Works out how a component is carried over. Reads files, writes none. */
export async function transferPlan(
  options: HarnessOptions,
  params: TransferParams,
): Promise<TransferPlan> {
  try {
    return await readOnce(() => plan(options, params));
  } catch (error) {
    if (error instanceof Refusal)
      return { refused: error.message, ...(error.needs ? { needs: error.needs } : {}) };
    throw error;
  }
}

async function plan(
  options: HarnessOptions,
  { id, to, description }: TransferParams,
): Promise<TransferPlan> {
  const harness = await loadHarness(options);
  const all = nodesOf(harness);
  const node = all.find((n) => n.id === id) ?? refuse(`no component ${id} in the harness`);
  const target =
    ADAPTERS.find((a) => a.id === to && a.capabilities.write && a.instructionFile) ??
    refuse(`nothing can be carried over to ${to}`);
  const what = `${node.kind} ${node.name}`;
  if (node.vendor === to) refuse(`${what} is one of ${to} already`);
  if (node.layer !== "project" && node.layer !== "local")
    refuse(`${what} is in the ${node.layer} layer; only what is in the repository is carried over`);
  if (!CARRIED.includes(node.kind)) refuse(`a ${node.kind} cannot be carried over yet`);

  const isSame = (n: IRNode) =>
    n.vendor === to &&
    n.kind === node.kind &&
    n.source.file === node.source.file &&
    (n.kind !== "rule" || (node.kind === "rule" && n.text === node.text));
  if (all.some(isSame)) refuse(`${to} reads ${node.source.file} itself, so it needs no copy`);
  const pair = await pairOf(harness, id, to);
  if (pair?.status === "same") refuse(`${to} has the same already: ${otherSide(pair, id)}`);

  const reader = new SourceReader(harness.repo);
  const text = (
    node.kind === "rule" ? node.text : ((await nodeText(node, "full", reader)) ?? "")
  ).trim();
  if (text === "") refuse(`${what} has no text`);
  const source = harness.parts.find((p) => p.ir.vendors.includes(node.vendor))?.adapter;
  const losses = lossesOf(node, text, source, to);
  const notes: string[] = [];
  const twin = all.find((n) => n.id === otherSide(pair, id));
  if (!harness.parts.some((p) => p.ir.vendors.includes(to)))
    notes.push(`with this file ${to} counts as used here, with all it reads by itself`);

  const ops = twin
    ? await onto(harness, node, twin, text, losses, notes)
    : await anew(harness, node, target, text, description, losses, notes, options);

  const after = await withPatch(harness, options, { ops }, async (changed) => {
    const item = await pairOf(changed, id, to);
    const made = nodesOf(changed).find((n) => n.id === otherSide(item, id));
    return { same: item?.status === "same", notLoaded: made?.ext?.notLoaded };
  });
  if ("refused" in after) return refuse(after.refused.map((r) => r.reason).join("; "));
  if (after.result.notLoaded !== undefined)
    losses.push({
      what: "loading",
      reason: `${to} does not load it in a session started here (${after.result.notLoaded})`,
    });
  return {
    patch: { ops },
    ...(twin ? { replaces: twin.id } : {}),
    losses,
    notes,
    same: after.result.same,
  };
}

/** What only the vendor of the source understands. */
function lossesOf(
  node: IRNode,
  text: string,
  source: HarnessAdapter | undefined,
  to: string,
): TransferLoss[] {
  const { fields, syntax } = source?.ownParts?.(node, text) ?? { fields: [], syntax: [] };
  const { tools = undefined, model = undefined } = node.kind === "agent" ? node : {};
  return [
    // The names of tools and models are those of one vendor, so a list would not mean the same.
    ...(tools
      ? [
          {
            what: `tools: ${tools.join(", ")}`,
            reason: `the names are those of ${node.vendor}; without a list it may use every tool ${to} gives an agent`,
          },
        ]
      : []),
    ...(model
      ? [{ what: `model: ${model}`, reason: `a model of ${node.vendor}; ${to} takes its default` }]
      : []),
    ...fields.map((what) => ({ what, reason: `a field of ${node.vendor}; it is left out` })),
    ...syntax.map((what) => ({
      what,
      reason: `${node.vendor} replaces it in the text; ${to} may read it as plain words`,
    })),
  ];
}

/** The counterpart that is there gets the text and the description. */
async function onto(
  harness: Harness,
  node: IRNode,
  twin: IRNode,
  text: string,
  losses: TransferLoss[],
  notes: string[],
): Promise<IRPatchOp[]> {
  const ops: IRPatchOp[] = [{ op: "setText", id: twin.id, text }];
  if (node.kind === "skill" || node.kind === "command" || node.kind === "agent") {
    const had = "description" in twin ? twin.description : undefined;
    if (node.description && node.description !== had)
      ops.push({ op: "setField", id: twin.id, field: "description", value: node.description });
  }
  if (node.kind === "skill") {
    const mine = await filesOf(harness, node);
    const { root } = harness.repo;
    const dir = posix.dirname(twin.source.file);
    losses.push(...mine.losses);
    for (const { path, from } of mine.copies)
      if ((await readText(root, from)) !== (await readText(root, `${dir}/${path}`)))
        losses.push({
          what: path,
          reason: `it differs from ${dir}/${path}; copy the file by hand`,
        });
  }
  notes.push(`${twin.source.file} is there already: its text is replaced`);
  return ops;
}

/** A component of its own for the target. */
async function anew(
  harness: Harness,
  node: IRNode,
  target: HarnessAdapter,
  text: string,
  description: string | undefined,
  losses: TransferLoss[],
  notes: string[],
  options: HarnessOptions,
): Promise<IRPatchOp[]> {
  const to = target.id;
  if (node.kind === "rule") {
    const home = harness.ir.nodes.find(
      (n) =>
        n.kind === "instruction" && n.vendor === node.vendor && n.source.file === node.source.file,
    );
    const place = home && otherSide(await pairOf(harness, home.id, to), home.id);
    if (!place)
      return refuse(`${to} has no counterpart of ${node.source.file}: carry over that file first`);
    return [{ op: "create", vendor: to, kind: "rule", in: place, text }];
  }
  if (node.kind === "instruction") {
    const file = target.instructionFile?.(aboutOf(node)) ?? refuse("it has no place for it");
    if (typeof file !== "string") return refuse(file.cannot);
    const about = aboutOf(node);
    if (await readText(harness.repo.root, file).then((t) => t !== null && t.trim() !== ""))
      return refuse(
        `${file} is there and is no counterpart of ${node.source.file}: carry over its rules one by one`,
      );
    const fields = about.paths ? { fields: { paths: about.paths } } : {};
    return [
      {
        op: "create",
        vendor: to,
        kind: "instruction",
        layer: "project",
        name: file,
        ...fields,
        text,
      },
    ];
  }

  const when = description ?? ("description" in node ? node.description : undefined);
  const nested = node.name !== lastPart(node.name);
  if (nested || node.scope?.paths)
    losses.push({
      what: node.name,
      reason: `it is offered only in its part of the repository; in ${to} it is offered everywhere`,
    });
  const opOf = (
    kind: "skill" | "command" | "agent",
    copies: { path: string; from: string }[],
  ): IRPatchOp => ({
    op: "create",
    vendor: to,
    kind,
    layer: "project",
    name: kind === "skill" ? skillName(node.name) : lastPart(node.name),
    ...(when ? { fields: { description: when } } : {}),
    text,
    ...(copies.length > 0 ? { copies } : {}),
  });
  if (description && !("description" in node && node.description))
    notes.push(
      `${node.source.file} has no description: give it the same one, or drift tells them apart`,
    );
  if (node.kind === "agent") return [opOf("agent", [])];
  if (node.kind === "command") {
    const command = [opOf("command", [])];
    if (!("refused" in (await withPatch(harness, options, { ops: command }, async () => true))))
      return command;
    notes.push(
      `${to} has no commands in a repository, so it becomes a skill, which the model may start by itself`,
    );
  }
  const { copies, losses: left } = await filesOf(harness, node);
  losses.push(...left);
  if (copies.length > 0)
    notes.push(`with the files next to it: ${copies.map((c) => c.path).join(", ")}`);
  if (!isSkillName(lastPart(node.name))) notes.push(`its name becomes ${skillName(node.name)}`);
  if (text.includes(`${posix.dirname(node.source.file)}/`) && copies.length > 0)
    notes.push(`its text names files of ${posix.dirname(node.source.file)}, not those of the copy`);
  if (!when)
    return refuse(
      `${to} needs a description for a skill, and ${node.name} has none: give one`,
      "description",
    );
  return [opOf("skill", copies)];
}
