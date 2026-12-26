import { isOutsideRepo } from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { z } from "zod";
import {
  type CoverageReport,
  type CoverageRow,
  neverUsed,
  type TraceSession,
  usageKinds,
} from "./trace.ts";

/**
 * Counts of use that people pass on to each other: how often the components of
 * a repository were used, over the sessions of several machines. A file holds
 * numbers, days and ids of components of the repository; no session, no text,
 * no name of a person or a machine.
 */

export const USAGE_FORMAT = "daedalyze-usage";
/** A file of a newer version is refused: its counts may mean something else. */
export const USAGE_VERSION = 1;

/** Fewer people than this can be guessed from the counts, and say little about a team. */
export const FEW_EXPORTS = 3;

export interface VendorUsage {
  sessions: number;
  /** Days, `YYYY-MM-DD`, of the first and the last event. */
  from: string;
  to: string;
}

export interface ComponentUsage {
  id: string;
  /** Sessions that used it. */
  sessions: number;
  uses: number;
  /** Sessions whose logs would have shown a use. */
  searched: number;
  /** The logs of some sessions leave out uses: the counts are lower bounds. */
  partial?: true;
  /** The logs never show a use of it. */
  observable?: false;
}

interface UsageCounts {
  vendors: Record<string, VendorUsage>;
  components: ComponentUsage[];
}

/** The counts of one machine for one repository. */
export interface UsageExport extends UsageCounts {
  kind: "export";
  /** Random, made for this repository on this machine: two exports with one id are of the same sessions. */
  id: string;
  createdAt: string;
}

/** Several exports added up, without their ids. */
export interface MergedUsage extends UsageCounts {
  kind: "merged";
  exports: number;
}

export type UsageFile = UsageExport | MergedUsage;

/** What numbers from a usage file rest on. */
export interface UsageBasis {
  exports: number;
  sessions: number;
  from?: string;
  to?: string;
}

const Count = z.number().int().min(0).max(1e9);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Counts = {
  vendors: z.record(z.string().min(1).max(100), z.object({ sessions: Count, from: Day, to: Day })),
  components: z
    .array(
      z.object({
        id: z.string().min(1).max(1000),
        sessions: Count,
        uses: Count,
        searched: Count,
        partial: z.literal(true).optional(),
        observable: z.literal(false).optional(),
      }),
    )
    .max(20_000),
};
const File = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("export"),
    id: z.string().min(1).max(100),
    createdAt: z.iso.datetime(),
    ...Counts,
  }),
  z.object({ kind: z.literal("merged"), exports: z.number().int().min(1).max(1e6), ...Counts }),
]);

export class UsageFileError extends Error {}

/** Reads a usage file; the message of the error says what is wrong with it, without its name. */
export function parseUsage(text: string): UsageFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new UsageFileError("it is not JSON");
  }
  const { format, version } = (data ?? {}) as { format?: unknown; version?: unknown };
  if (format !== USAGE_FORMAT) throw new UsageFileError("it is not a file of `dz usage`");
  if (typeof version === "number" && version > USAGE_VERSION)
    throw new UsageFileError(
      `a newer Daedalyze wrote it (format ${version}, this one reads ${USAGE_VERSION}): update Daedalyze`,
    );
  const parsed = File.safeParse(data);
  if (!parsed.success || version !== USAGE_VERSION) {
    const issue = parsed.error?.issues[0];
    throw new UsageFileError(
      `it is damaged${issue ? `: ${issue.path.join(".")} ${issue.message}` : ""}`,
    );
  }
  const seen = new Set<string>();
  for (const { id } of parsed.data.components) {
    if (seen.has(id)) throw new UsageFileError(`it is damaged: it has ${id} twice`);
    seen.add(id);
  }
  return parsed.data as UsageFile;
}

/** One line for each component, so that a new version of a committed file has a short diff. */
export function usageText(file: UsageFile): string {
  const line = (value: object): string =>
    `{ ${Object.entries(value)
      .map(([key, v]) => `${JSON.stringify(key)}: ${JSON.stringify(v)}`)
      .join(", ")} }`;
  const head =
    file.kind === "export"
      ? [
          `  "kind": "export",`,
          `  "id": ${JSON.stringify(file.id)},`,
          `  "createdAt": ${JSON.stringify(file.createdAt)},`,
        ]
      : [`  "kind": "merged",`, `  "exports": ${file.exports},`];
  const vendors = Object.entries(file.vendors).map(
    ([vendor, usage]) => `    ${JSON.stringify(vendor)}: ${line(usage)}`,
  );
  const block = (open: string, lines: string[], close: string) =>
    lines.length === 0 ? `${open}${close}` : `${open}\n${lines.join(",\n")}\n  ${close}`;
  return `${[
    "{",
    `  "format": "${USAGE_FORMAT}",`,
    `  "version": ${USAGE_VERSION},`,
    ...head,
    `  "vendors": ${block("{", vendors, "}")},`,
    `  "components": ${block(
      "[",
      file.components.map((c) => `    ${line(c)}`),
      "]",
    )}`,
    "}",
  ].join("\n")}\n`;
}

/** Of the repository itself: not of the user, not of this machine only, not from a plugin at home. */
const shared = ({ layer, source }: Pick<IRNode, "layer" | "source">): boolean =>
  (layer === "project" || layer === "plugin") && !isOutsideRepo(source.file);

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const sorted = <T>(record: Readonly<Record<string, T>>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));

type Counted = Omit<ComponentUsage, "id" | "partial" | "observable"> & {
  partial?: boolean;
  observable: boolean;
};

const componentUsage = (id: string, c: Counted): ComponentUsage => ({
  id,
  sessions: c.sessions,
  uses: c.uses,
  searched: c.searched,
  ...(c.partial ? { partial: true } : {}),
  ...(c.observable ? {} : { observable: false }),
});

/**
 * The counts of the sessions `report` was made of. `leftOut` is how many
 * components of the user, of the local layer and of plugins are not in it.
 */
export function exportUsage(
  report: CoverageReport,
  sessions: readonly TraceSession[],
  about: Pick<UsageExport, "id" | "createdAt">,
): { file: UsageExport; leftOut: number } {
  const own = report.rows.filter(shared);
  // A vendor without a component here would only say which tools somebody uses.
  const here = new Set(own.map((row) => row.vendor));
  const vendors: Record<string, VendorUsage> = {};
  for (const { vendor, events } of sessions) {
    if (!here.has(vendor)) continue;
    const days = events.map((e) => e.ts.slice(0, 10)).sort();
    const [from = "9999-12-31", to = "0001-01-01"] = [days[0], days.at(-1)];
    const known = vendors[vendor];
    vendors[vendor] = {
      sessions: (known?.sessions ?? 0) + 1,
      from: known && known.from < from ? known.from : from,
      to: known && known.to > to ? known.to : to,
    };
  }
  return {
    file: {
      kind: "export",
      ...about,
      vendors: sorted(vendors),
      components: own.map((row) => componentUsage(row.nodeId, row)).sort(byId),
    },
    leftOut: report.rows.length - own.length,
  };
}

/**
 * Adds exports up. Of two with one id only the newer counts: they are of the
 * same sessions. `replaced` are the positions of the others.
 */
export function mergeUsage(files: readonly UsageExport[]): {
  file: MergedUsage;
  replaced: number[];
} {
  const newest = new Map<string, number>();
  for (const [i, { id, createdAt }] of files.entries()) {
    const known = files[newest.get(id) ?? -1];
    if (!known || Date.parse(createdAt) > Date.parse(known.createdAt)) newest.set(id, i);
  }
  const used = new Set(newest.values());
  const vendors: Record<string, VendorUsage> = {};
  const components = new Map<string, ComponentUsage[]>();
  for (const i of used) {
    const file = files[i] as UsageExport;
    for (const [vendor, usage] of Object.entries(file.vendors)) {
      const known = vendors[vendor];
      vendors[vendor] = known
        ? {
            sessions: known.sessions + usage.sessions,
            from: known.from < usage.from ? known.from : usage.from,
            to: known.to > usage.to ? known.to : usage.to,
          }
        : usage;
    }
    for (const c of file.components) components.set(c.id, [...(components.get(c.id) ?? []), c]);
  }
  const total = (list: readonly ComponentUsage[], key: "sessions" | "uses" | "searched") =>
    list.reduce((sum, c) => sum + c[key], 0);
  return {
    file: {
      kind: "merged",
      exports: used.size,
      vendors: sorted(vendors),
      components: [...components]
        .map(([id, all]) => {
          // Where the logs of one machine show nothing, they are a gap in those of the others.
          const seen = all.filter((c) => c.observable !== false);
          const partial =
            all.some((c) => c.partial) || (seen.length > 0 && seen.length < all.length);
          return componentUsage(id, {
            sessions: total(all, "sessions"),
            uses: total(all, "uses"),
            searched: total(seen, "searched"),
            partial,
            observable: seen.length > 0,
          });
        })
        .sort(byId),
    },
    replaced: files.map((_, i) => i).filter((i) => !used.has(i)),
  };
}

export function usageBasis(file: UsageFile): UsageBasis {
  const all = Object.values(file.vendors);
  const from = all.map((v) => v.from).sort()[0];
  const to = all
    .map((v) => v.to)
    .sort()
    .at(-1);
  return {
    exports: file.kind === "merged" ? file.exports : 1,
    sessions: all.reduce((sum, v) => sum + v.sessions, 0),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

export interface UsageCoverage extends CoverageReport {
  basis: UsageBasis;
  /** Ids in the file that the harness does not have (any more). */
  gone: string[];
  /** Components of the repository that no export knows, e.g. newer ones. */
  notCounted: string[];
}

/** Coverage by the counts of a usage file, over the components of the repository. */
export function usageCoverage(
  ir: HarnessIR,
  file: UsageFile,
  options: { minSessions?: number } = {},
): UsageCoverage {
  const counts = new Map(file.components.map((c) => [c.id, c]));
  const vendors = new Set(Object.keys(file.vendors));
  const nodes = ir.nodes.filter((n) => usageKinds.has(n.kind) && shared(n));
  const basis = usageBasis(file);
  const rows = nodes
    .flatMap((node): CoverageRow[] => {
      const c = counts.get(node.id);
      if (!c) return [];
      return [
        {
          nodeId: node.id,
          vendor: node.vendor,
          kind: node.kind,
          name: node.name,
          layer: node.layer,
          load: node.load,
          source: node.source,
          sessions: c.sessions,
          uses: c.uses,
          searched: c.searched,
          observable: c.observable !== false,
          ...(c.partial ? { partial: true } : {}),
        },
      ];
    })
    .sort(
      (a, b) =>
        a.vendor.localeCompare(b.vendor) ||
        a.kind.localeCompare(b.kind) ||
        a.name.localeCompare(b.name),
    );
  const known = new Set(ir.nodes.map((n) => n.id));
  return {
    sessions: basis.sessions,
    ...(basis.from ? { from: basis.from } : {}),
    ...(basis.to ? { to: basis.to } : {}),
    vendorsWithoutSessions: [...new Set(nodes.map((n) => n.vendor))]
      .filter((v) => !vendors.has(v) && !rows.some((row) => row.vendor === v))
      .sort(),
    vendorsWithoutComponents: [],
    rows,
    unbound: [],
    findings: neverUsed(ir, rows, vendors, options.minSessions ?? 5),
    basis,
    gone: file.components.flatMap(({ id }) => (known.has(id) ? [] : [id])),
    notCounted: nodes.flatMap(({ id, vendor }) =>
      counts.has(id) || !vendors.has(vendor) ? [] : [id],
    ),
  };
}
