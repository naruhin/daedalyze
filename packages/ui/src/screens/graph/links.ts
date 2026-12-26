import type { StructureLink, StructureLinkType } from "@daedalyze/server/protocol";

/** What the link types are called: as a filter, from the source, from the target. */
export const LINK_META: Record<StructureLinkType, { label: string; out: string; in: string }> = {
  loads: { label: "Loads at start", out: "Loads at start", in: "Loaded at start by" },
  asks: {
    label: "Asked for in a text",
    out: "Asked to hand work to",
    in: "Is asked for by",
  },
  canInvoke: { label: "Can invoke", out: "Can invoke", in: "Can be invoked by" },
  canDelegate: { label: "Can delegate", out: "Can delegate to", in: "Takes work from" },
  canUse: { label: "Can use", out: "Can use", in: "Used by" },
  contains: { label: "Contains", out: "Contains", in: "Part of" },
  references: { label: "References", out: "References", in: "Referenced by" },
  matches: { label: "Matches", out: "Matches", in: "Matched by" },
  overrides: { label: "Overrides", out: "Overrides", in: "Overridden by" },
  scopedTo: { label: "Scoped to", out: "Scoped to", in: "Scope of" },
  used: { label: "Used in sessions", out: "Used in sessions", in: "Used in sessions by" },
};

export const LINK_ORDER: readonly StructureLinkType[] = [
  "loads",
  "references",
  "contains",
  "matches",
  "overrides",
  "scopedTo",
  "asks",
  "canInvoke",
  "canDelegate",
  "canUse",
  "used",
];

/**
 * How certain a link is, which decides its colour and stroke: `used` the
 * imported sessions went along it; `set` the config makes it so (loaded at
 * start, a file that names another); `asked` a text asks the model for it, which
 * can leave it out; `can` the model may choose it.
 */
export type Relation = "used" | "set" | "asked" | "can";

/** From the least to the most certain: the order they are drawn in. */
export const RELATIONS: readonly Relation[] = ["can", "asked", "set", "used"];

export const RELATION_TOKEN: Record<Relation, string> = {
  used: "--dz-link-used",
  set: "--dz-link-set",
  asked: "--dz-link-asked",
  can: "--dz-link-can",
};

/** The relation of a link type when no session used the link. */
export const relationOfType = (type: StructureLinkType): Relation =>
  type === "used"
    ? "used"
    : type === "asks"
      ? "asked"
      : type === "canInvoke" || type === "canDelegate" || type === "canUse"
        ? "can"
        : "set";

/**
 * The relation a link is shown with, `undefined` when it is hidden. A used
 * link answers to the filter `used` alone; with that one off it is what the
 * config says about it.
 */
export function relationOf(
  link: StructureLink,
  hidden: ReadonlySet<StructureLinkType>,
): Relation | undefined {
  if (link.uses && !hidden.has("used")) return "used";
  if (link.type === "used" || hidden.has(link.type)) return undefined;
  return relationOfType(link.type);
}
