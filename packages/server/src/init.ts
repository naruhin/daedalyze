import { type HarnessAdapter, type IRPatchOp, readText } from "@daedalyze/adapter-kit";
import { nodeText, SourceReader } from "@daedalyze/engine";
import type { IRNode } from "@daedalyze/ir";
import { scenarioPath, scenarioYaml } from "@daedalyze/runner";
import { BLUEPRINTS, type BlueprintName } from "./blueprints.ts";
import { ownFilesOf } from "./create.ts";
import { type Change, refusalsOf, withPatch } from "./edit.ts";
import { ADAPTERS, type Harness, type HarnessOptions, loadHarness } from "./host.ts";
import type { CreateRefusal, TransferLoss } from "./protocol.ts";
import { starterText } from "./starter.ts";

/**
 * A harness to start from, as one change: the smallest one, or a blueprint
 * with its scenarios. What is there already stays as it is.
 */

export interface InitOptions {
  /** Default: the vendors with files of their own in the repository. */
  vendors?: readonly string[];
  blueprint?: BlueprintName;
}

export type InitPlan =
  | {
      change: Change;
      /** The vendors it is for. */
      vendors: string[];
      /** Who needs no file, and what stays as it is. */
      notes: string[];
      /** What a vendor has no place for. */
      losses: (TransferLoss & { vendor: string })[];
      /** The skill that starts a blueprint, and what only the texts ask for. */
      start?: string;
      asked: string[];
      /** What the vendors hold themselves to, by the list of tools of an agent. */
      held: string[];
      /** The dataset of the scenarios. */
      dataset?: string;
    }
  | { refused: CreateRefusal[] };

/** One component, for whichever vendor. */
interface Part {
  kind: "instruction" | "skill" | "agent";
  name?: string;
  description?: string;
  text?: string;
  readOnly?: boolean;
}

/** Vendors a new harness can be made for. */
const able = (): HarnessAdapter[] =>
  ADAPTERS.filter((a) => a.capabilities.write && a.instructionFile);

/** The component a vendor has for a part, whoever wrote the file. */
function findIn(harness: Harness, vendor: string, part: Part): IRNode | undefined {
  return [...harness.parts, ...harness.apart]
    .flatMap((p) => p.ir.nodes)
    .find(
      (n) =>
        n.vendor === vendor &&
        n.kind === part.kind &&
        n.layer === "project" &&
        (part.kind === "instruction"
          ? n.load === "always" && !n.ext?.notLoaded && !n.source.file.startsWith("../")
          : n.name === part.name),
    );
}

/** The operations for vendors in this order: each is asked with the files of those before it. */
async function opsFor(
  harness: Harness,
  options: HarnessOptions,
  parts: readonly Part[],
  order: readonly HarnessAdapter[],
) {
  const ops: IRPatchOp[] = [];
  const notes: string[] = [];
  const losses: (TransferLoss & { vendor: string })[] = [];
  const refused: CreateRefusal[] = [];
  const limited = new Set<string>();
  const reader = new SourceReader(harness.repo);
  for (const adapter of order) {
    const vendor = adapter.id;
    const seen =
      ops.length === 0
        ? { result: harness }
        : await withPatch(harness, options, { ops }, async (h) => h);
    const after = "result" in seen ? seen.result : harness;
    const read = new Set<string>();
    const mine: IRPatchOp[] = [];
    for (const part of parts) {
      const had = findIn(harness, vendor, part);
      if (had) {
        const same =
          part.kind === "instruction" ||
          (await nodeText(had, "full", reader))?.trim() === part.text?.trim();
        if (same) notes.push(`${vendor} has ${had.source.file} already`);
        else
          refused.push({
            vendor,
            reason: `${had.source.file} is there already and is another ${part.kind}; rename or remove it first`,
          });
        continue;
      }
      const made = findIn(after, vendor, part);
      if (made) {
        read.add(made.source.file);
        continue;
      }
      const tools = part.readOnly ? adapter.readTools : undefined;
      if (part.readOnly && !tools)
        losses.push({
          vendor,
          what: `read-only ${part.name}`,
          reason: "it cannot limit one agent, so only the text says that this one changes no files",
        });
      else if (part.readOnly) limited.add(vendor);
      const file = part.name ?? adapter.instructionFile?.({ dir: "", name: "project" });
      if (typeof file !== "string") {
        refused.push({ vendor, reason: file?.cannot ?? "it has no instructions" });
        continue;
      }
      mine.push({
        op: "create",
        vendor,
        kind: part.kind,
        layer: "project",
        name: file,
        ...(part.description
          ? { fields: { description: part.description, ...(tools ? { tools } : {}) } }
          : {}),
        text: part.text ?? starterText({ kind: part.kind, name: file }),
      });
    }
    if (read.size > 0)
      notes.push(`${vendor} reads ${[...read].join(", ")} itself and needs no copy`);
    for (const { reason } of mine.length > 0 ? await refusalsOf(harness, { ops: mine }) : [])
      refused.push({ vendor, reason });
    ops.push(...mine);
  }
  return { ops, notes, losses, refused, limited: [...limited] };
}

/** Works out what `dz init` creates. Reads files, writes none. */
export async function initPlan(options: HarnessOptions, init: InitOptions): Promise<InitPlan> {
  const harness = await loadHarness(options);
  const known = able();
  const named = [...new Set(init.vendors ?? [])];
  const unknown = named.find((id) => !known.some((a) => a.id === id));
  const ids = known.map((a) => a.id);
  if (unknown !== undefined)
    return { refused: [{ reason: `no harness for ${unknown}; vendors are ${ids.join(", ")}` }] };
  const wanted = named.length > 0 ? named : ownFilesOf(harness).filter((id) => ids.includes(id));
  if (wanted.length === 0)
    return {
      refused: [
        {
          reason: `no harness here says for whom it is; name each vendor: ${ids.map((v) => `--vendor ${v}`).join(", ")}`,
        },
      ],
    };

  const blueprint = init.blueprint && BLUEPRINTS[init.blueprint];
  const parts: Part[] = blueprint
    ? [
        { kind: "skill", ...blueprint.skill },
        ...blueprint.agents.map((a): Part => ({ kind: "agent", ...a })),
      ]
    : [{ kind: "instruction" }];

  // A file that others read as well has to come first: take the order with the fewest files.
  const adapters = wanted.flatMap((id) => known.find((a) => a.id === id) ?? []);
  let best: Awaited<ReturnType<typeof opsFor>> | undefined;
  for (const first of adapters) {
    const order = [first, ...adapters.filter((a) => a !== first)];
    const tried = await opsFor(harness, options, parts, order);
    const better =
      !best ||
      (tried.refused.length === 0 && best.refused.length > 0) ||
      (tried.refused.length === best.refused.length && tried.ops.length < best.ops.length);
    if (better) best = tried;
  }
  if (!best) throw new Error("no vendor");
  if (best.refused.length > 0) return { refused: best.refused };
  const { ops, notes, losses, limited } = best;
  const plan = { change: { ops } as Change, vendors: wanted, notes, losses, asked: [], held: [] };
  if (!blueprint || !init.blueprint) return plan;

  const dataset = init.blueprint;
  const after = await withPatch(harness, options, { ops }, async (h) => h.ir.vendors);
  const present = "result" in after ? after.result : harness.ir.vendors;
  // Without a list a scenario is for every vendor here, also for one that comes later.
  const covers = present.every((v) => wanted.includes(v));
  const files: { file: string; text: string }[] = [];
  for (const [name, { description, prompt, expect, ...limits }] of Object.entries(
    blueprint.scenarios,
  )) {
    const vendors = covers ? {} : { vendors: wanted.filter((v) => present.includes(v)) };
    const file = scenarioPath(dataset, name);
    const text = scenarioYaml({ description, prompt, ...vendors, ...limits, expect });
    const there = await readText(harness.repo.root, file);
    if (there === null) files.push({ file, text });
    else if (there.replace(/\r\n/g, "\n") !== text)
      notes.push(`${file} is there and stays as it is; its \`vendors\` say for whom it runs`);
  }
  const readers = blueprint.agents.filter((a) => a.readOnly).map((a) => a.name);
  return {
    ...plan,
    change: { ops, scenarios: files },
    start: blueprint.skill.name,
    dataset,
    asked: blueprint.asked,
    held: limited.map(
      (vendor) => `${vendor}: no tool to change files for ${readers.join(" and ")}`,
    ),
  };
}
