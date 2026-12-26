import type { EditField, EditValue, IRPatch, IRPatchOp } from "@daedalyze/adapter-kit";
import { refusalsOf, withPatch } from "./edit.ts";
import { ADAPTERS, type Harness, type HarnessOptions, loadHarness } from "./host.ts";

/**
 * A new component as one patch for the vendors it is for. Like every patch it
 * becomes a preview, and only that is written.
 */

/** Kinds that can be created. Hooks and MCP servers run code and need a preview of their own. */
export const NEW_KINDS = ["skill", "agent", "command", "instruction"] as const;
export type NewKind = (typeof NEW_KINDS)[number];

export interface NewComponent {
  kind: NewKind;
  /** Of an instruction: its path in the repository. */
  name: string;
  fields?: Partial<Record<EditField, EditValue>>;
  /** Default: a start with lines to fill in. */
  text?: string;
  /** Default: the vendors that have files of their own here. */
  vendors?: readonly string[];
  /** The layer that is not shared with others. */
  local?: boolean;
}

export interface CreateNote {
  vendor: string;
  text: string;
}

export interface CreateRefusal {
  /** Absent when it is not about one vendor. */
  vendor?: string;
  reason: string;
}

export type CreatePlan =
  | {
      patch: IRPatch;
      /** Vendors that get a file of their own. */
      vendors: string[];
      /** Vendors that get none, and why. */
      notes: CreateNote[];
      /** The text is the start given here, not one of the user. */
      starter: boolean;
    }
  | {
      refused: CreateRefusal[];
      /** Vendors that would take it. */
      accepted: string[];
    };

/** `security-checklist` as a heading: `Security checklist`. */
function titleOf(name: string): string {
  const words = (name.split("/").at(-1) ?? name)
    .replace(/(?:\.instructions)?\.md$/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What a file starts with when no text is given. */
export function starterText({ kind, name }: Pick<NewComponent, "kind" | "name">): string {
  switch (kind) {
    case "skill":
      return `# ${titleOf(name)}\n\n1. TODO: the first step.\n2. TODO: the next step.\n\n## Done when\n\n- TODO: how to tell that it worked.\n`;
    case "agent":
      return "TODO: the role, in one sentence.\n\n## Steps\n\n1. TODO: what to do first.\n\n## Answer\n\n- TODO: what to report back, and in which form.\n";
    case "command":
      return "TODO: what to do when this command is called.\n";
    case "instruction":
      return /(?:^|\/)(?:CLAUDE|AGENTS|copilot-instructions)[^/]*\.md$/.test(name)
        ? "# About this project\n\nTODO: what it is, in one sentence.\n\n## Rules\n\n- Run the tests before you finish a change.\n"
        : `# ${titleOf(name)}\n\n- TODO: a rule.\n`;
  }
}

/** Vendors that can be written at all: the products, not the sources of the config. */
const writable = (): string[] =>
  ADAPTERS.filter((a) => a.capabilities.write && a.kinds !== undefined).map((a) => a.id);

const hasKind = (vendor: string, kind: NewKind): boolean =>
  ADAPTERS.find((a) => a.id === vendor)?.kinds?.includes(kind) === true;

const finds = (harness: Harness, vendor: string, { kind, name }: NewComponent) =>
  harness.ir.nodes.find(
    (n) =>
      n.vendor === vendor &&
      n.kind === kind &&
      n.name === name &&
      (n.layer === "project" || n.layer === "local"),
  );

/** Works out for whom a component is created. Reads files, writes none. */
export async function createPlan(
  options: HarnessOptions,
  component: NewComponent,
): Promise<CreatePlan> {
  const harness = await loadHarness(options);
  const { kind, name, fields = {} } = component;
  const starter = component.text === undefined;
  const opFor = (vendor: string): IRPatchOp => ({
    op: "create",
    vendor,
    kind,
    layer: component.local ? "local" : "project",
    name,
    fields,
    text: component.text ?? starterText(component),
  });
  const reasonsOf = async (vendor: string): Promise<CreateRefusal[]> =>
    (await refusalsOf(harness, { ops: [opFor(vendor)] })).map(({ reason }) => ({ vendor, reason }));
  const refuse = (reason: string): CreatePlan => ({ refused: [{ reason }], accepted: [] });

  const named = [...new Set(component.vendors ?? [])];
  const known = writable();
  const unknown = named.find((vendor) => !known.includes(vendor));
  if (unknown !== undefined)
    return refuse(`nothing can be created for ${unknown}; vendors are ${known.join(", ")}`);
  const present = harness.parts
    .filter((part) => !part.borrowed && known.includes(part.adapter.id))
    .map((part) => part.adapter.id);

  if (kind === "instruction") {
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
  if (vendors.length > 1 && fields.model !== undefined)
    return {
      refused: [{ reason: `a model belongs to one vendor, and this is for ${vendors.join(", ")}` }],
      accepted: vendors,
    };
  return { patch: { ops }, vendors, notes, starter };
}
