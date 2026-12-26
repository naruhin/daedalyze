import { type IRPatchOp, normalizeHookEvent, readOnce } from "@daedalyze/adapter-kit";
import { refusalsOf, withPatch } from "./edit.ts";
import { ADAPTERS, type Harness, type HarnessOptions, loadHarness } from "./host.ts";
import type {
  CreateNote,
  CreatePlan,
  CreateRefusal,
  Creates,
  NewComponent,
  NewKind,
} from "./protocol.ts";
import { refusedRun, serverSpecOf } from "./runs.ts";
import { starterText } from "./starter.ts";

/**
 * A new component as one patch for the vendors it is for. Like every patch it
 * becomes a preview, and only that is written.
 */

/** Vendors that can be written at all: the products, not the sources of the config. */
const writable = (): string[] =>
  ADAPTERS.filter((a) => a.capabilities.write && a.kinds !== undefined).map((a) => a.id);

const hasKind = (vendor: string, kind: NewKind): boolean =>
  ADAPTERS.find((a) => a.id === vendor)?.kinds?.includes(kind) === true;

/** The component a vendor has already, or got with the file of another one. */
const finds = (harness: Harness, vendor: string, component: NewComponent) =>
  harness.ir.nodes.find((n) => {
    if (n.vendor !== vendor || (n.layer !== "project" && n.layer !== "local")) return false;
    if (component.kind !== "hook") return n.kind === component.kind && n.name === component.name;
    return (
      n.kind === "hook" &&
      n.handler.type === "command" &&
      n.handler.command === component.command &&
      (n.matcher ?? "") === (component.matcher ?? "") &&
      [n.event, n.rawEvent].some(
        (event) => event === component.event || event === normalizeHookEvent(component.event),
      )
    );
  });

/** Vendors with files of their own, not only those of another vendor. */
export const ownFilesOf = (harness: Harness): string[] =>
  harness.parts.filter((part) => !part.borrowed).map((part) => part.adapter.id);

/** Vendors a component can be created for, and whether they have files of their own here. */
export function createsOf(harness: Harness): Creates[] {
  const own = ownFilesOf(harness);
  return writable().map((vendor) => ({ vendor, here: own.includes(vendor) }));
}

/** What is the same for every vendor, or why it cannot be read. */
function contentsOf(component: NewComponent) {
  if (component.kind === "hook") {
    const { kind, event, matcher, command } = component;
    return { kind, event, ...(matcher === undefined ? {} : { matcher }), command };
  }
  if (component.kind === "mcpServer") {
    const { kind, name } = component;
    const server = serverSpecOf(component.server);
    return "refused" in server ? server : { kind, name, server };
  }
  const { kind, name, fields = {}, text = starterText(component) } = component;
  return { kind, name, fields, text };
}

/** Works out for whom a component is created. Reads files, writes none. */
export const createPlan = (options: HarnessOptions, component: NewComponent): Promise<CreatePlan> =>
  readOnce(() => plan(options, component));

async function plan(options: HarnessOptions, component: NewComponent): Promise<CreatePlan> {
  const harness = await loadHarness(options);
  const { kind } = component;
  const starter =
    component.kind !== "hook" && component.kind !== "mcpServer" && component.text === undefined;
  const contents = contentsOf(component);
  if ("refused" in contents) return { refused: [{ reason: contents.refused }], accepted: [] };
  const layer = component.local ? ("local" as const) : ("project" as const);
  const opFor = (vendor: string): IRPatchOp => ({ op: "create", vendor, layer, ...contents });
  // The same for every vendor, so it is said once.
  const never = refusedRun(opFor(""));
  if (never !== undefined) return { refused: [{ reason: never }], accepted: [] };
  const reasonsOf = async (vendor: string): Promise<CreateRefusal[]> =>
    (await refusalsOf(harness, { ops: [opFor(vendor)] })).map(({ reason }) => ({ vendor, reason }));
  const refuse = (reason: string): CreatePlan => ({ refused: [{ reason }], accepted: [] });

  const named = [...new Set(component.vendors ?? [])];
  const known = writable();
  const unknown = named.find((vendor) => !known.includes(vendor));
  if (unknown !== undefined)
    return refuse(`nothing can be created for ${unknown}; vendors are ${known.join(", ")}`);
  const present = ownFilesOf(harness).filter((vendor) => known.includes(vendor));

  if (kind === "instruction") {
    const { name } = component;
    const there = harness.ir.nodes.find((n) => n.kind === kind && n.name === name);
    if (there) return refuse(`${name} is there already; change it with an edit`);
    // One file, whoever reads it: the path says for whom it is.
    const asked = named.length > 0 ? named : [...new Set([...present, ...known])];
    const refused: CreateRefusal[] = [];
    for (const vendor of asked) {
      const reasons = await reasonsOf(vendor);
      if (reasons.length === 0)
        return { patch: { ops: [opFor(vendor)] }, vendors: [vendor], notes: [], starter };
      refused.push(...reasons);
    }
    return { refused, accepted: [] };
  }

  const wanted = named.length > 0 ? named : present;
  if (wanted.length === 0)
    return refuse(`no harness here says for whom it is; name a vendor: ${known.join(", ")}`);

  const able = wanted.filter((vendor) => hasKind(vendor, kind));
  const ops: IRPatchOp[] = [];
  const vendors: string[] = [];
  const notes: CreateNote[] = [];
  const refused: CreateRefusal[] = [];
  for (const vendor of wanted) {
    if (named.length === 0 && able.length > 0 && !able.includes(vendor)) {
      notes.push({ vendor, text: `has no ${kind}s in a repository, so it gets none` });
      continue;
    }
    if (ops.length > 0 && !finds(harness, vendor, component)) {
      const seen = await withPatch(harness, options, { ops }, async (after) =>
        finds(after, vendor, component),
      );
      const node = "result" in seen ? seen.result : undefined;
      if (node) {
        notes.push({ vendor, text: `reads ${node.source.file} too and needs no copy` });
        continue;
      }
    }
    const reasons = await reasonsOf(vendor);
    if (reasons.length > 0) refused.push(...reasons);
    else {
      ops.push(opFor(vendor));
      vendors.push(vendor);
    }
  }
  if (refused.length > 0) return { refused, accepted: vendors };
  if (vendors.length > 1 && "fields" in contents && contents.fields?.model !== undefined)
    return {
      refused: [{ reason: `a model belongs to one vendor, and this is for ${vendors.join(", ")}` }],
      accepted: vendors,
    };
  return { patch: { ops }, vendors, notes, starter };
}
