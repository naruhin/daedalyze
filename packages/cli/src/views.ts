/**
 * What `scan`, `lint`, `budget`, `drift` and `coverage` show in a terminal.
 * The same facts as their text output, which files and pipes keep as it is.
 */

import { basename } from "node:path";
import {
  type AcceptedFinding,
  type BudgetLine,
  type BudgetReport,
  type CoverageReport,
  type DriftItem,
  type DriftReport,
  type LintFinding,
  relativeToRepo,
} from "@daedalyze/engine";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import {
  ADAPTERS,
  type BudgetDelta,
  borrowedText,
  dayOf,
  nestedHint,
  type SessionListItem,
  SHARE_OF,
  shareText,
  type UsedVendor,
  usedText,
} from "@daedalyze/server";
import { hookLabel, shortId, type Terminal } from "./common.ts";
import { itemsBetween } from "./drift.ts";
import type { Harness } from "./harness.ts";
import {
  type Cell,
  count,
  kindName,
  Page,
  plural,
  program,
  signed,
  tokens,
  vendorName,
} from "./page.ts";

/** Tables read well a little wider than prose. */
const TABLE_WIDTH = 108;
const ESTIMATE =
  "Token counts are a local estimate (o200k_base); for Claude it runs low, use --tokens api for exact numbers.";
const at = (source: { file: string; range: readonly number[] }): string =>
  `${source.file}:${source.range[0]}`;
const dim = (text: string, more: Partial<Cell> = {}): Cell => ({ text, tone: "dim", ...more });
const agentName = (agent: string | null | undefined): string =>
  agent ? `agent ${agent}` : "main agent";

export function scanView(
  harness: Harness,
  ir: HarnessIR,
  used: readonly UsedVendor[],
  terminal: Terminal,
): string {
  const sessions = used.map((v) => usedText(v, vendorName(v.vendor)));
  const page = new Page(terminal, TABLE_WIDTH);
  const counted = ir.nodes.some((node) => node.tokens);
  page.heading(basename(harness.repo.root) || harness.repo.root);
  page.table([
    [dim("repository"), { text: harness.repo.root }],
    [dim("launched in"), { text: harness.repo.launchDir ?? "." }],
    [dim("layers"), { text: harness.layers.join(", ") }],
    [dim("roots"), { text: harness.roots.join(", ") || "none" }],
  ]);
  if (harness.parts.length === 0) {
    const hint = nestedHint(harness);
    page.note("No harness found.", ...(hint ? [hint] : []), ...sessions);
    return page.text();
  }
  for (const part of harness.parts) {
    const nodes = ir.nodes.filter((node) => part.ir.vendors.includes(node.vendor));
    page.heading(
      `${part.ir.vendors.map(vendorName).join(", ") || vendorName(part.adapter.id)} · ${plural(nodes.length, "node")}`,
    );
    if (part.borrowed) {
      const text = borrowedText(part.files);
      page.beside("", 0, `${text.charAt(0).toUpperCase()}${text.slice(1)}.`, "dim");
      page.line();
    }
    const groups = new Map<string, { node: IRNode; count: number; tokens: number }>();
    for (const node of nodes) {
      const key = `${node.kind} (${node.load})`;
      const group = groups.get(key) ?? { node, count: 0, tokens: 0 };
      group.count += 1;
      group.tokens += node.tokens?.count ?? 0;
      groups.set(key, group);
    }
    page.table(
      [...groups]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([, g]) => [
          { text: kindName(g.node.kind), tone: g.node.kind },
          dim(g.node.load),
          { text: count(g.count), right: true },
          ...(counted ? [{ text: `${count(g.tokens)} tokens`, right: true }] : []),
        ]),
    );
    if (part.adapter.notInFiles) page.note(part.adapter.notInFiles);
  }
  for (const { adapter, files } of harness.apart)
    page.note(
      `${vendorName(adapter.id)} would also read ${files.join(", ")}: dz budget --vendor ${adapter.id}`,
    );
  if (sessions.length > 0) page.note(...sessions);
  const edges = new Map<string, number>();
  for (const edge of ir.edges) edges.set(edge.type, (edges.get(edge.type) ?? 0) + 1);
  const notes = [
    `Edges: ${
      [...edges]
        .sort()
        .map(([type, n]) => `${type} ${n}`)
        .join(", ") || "none"
    }.`,
  ];
  const unresolved = ir.nodes.filter((node) => node.ext && "unresolved" in node.ext).length;
  if (unresolved > 0)
    notes.push(`Nodes with unresolved links: ${unresolved}; see ${program()} lint.`);
  if (ir.nodes.find((node) => node.tokens)?.tokens?.method === "local")
    notes.push("Token counts are a local estimate.");
  page.note(...notes);
  return page.text();
}

/** What the exceptions of the config accept, so that nobody takes it for absent. */
export const acceptedLines = (accepted: readonly AcceptedFinding[]): string[] =>
  accepted.length === 0
    ? []
    : [
        `accepted by an exception: ${accepted.length}`,
        ...accepted.map(
          (f) =>
            `  ${f.message}  [${f.code}]: ${f.reason.replace(/\s+/g, " ").trim()}${f.until ? ` (until ${f.until})` : ""}`,
        ),
      ];

export function lintView(
  findings: readonly LintFinding[],
  terminal: Terminal,
  accepted: readonly AcceptedFinding[] = [],
): string {
  const page = new Page(terminal);
  page.heading("Findings");
  if (findings.length === 0) page.level("ok", "No findings.");
  findings.forEach((f, i) => {
    if (i > 0) page.line();
    page.finding({ ...f, at: at(f.source) });
  });
  page.line();
  page.line(page.levels(findings));
  if (accepted.length > 0) page.note(...acceptedLines(accepted));
  page.line();
  return page.text();
}

/** Tokens of the files that are read when a link is followed. */
export const linkedTokens = (lines: NonNullable<BudgetReport["linked"]>): number =>
  lines.reduce((sum, line) => sum + (line.tokens ?? 0), 0);

/** What counts for the vendor but is in no file, so that a total is not taken for all of it. */
export const notInFiles = (vendor: string): string | undefined =>
  ADAPTERS.find((adapter) => adapter.id === vendor)?.notInFiles;

/** When the size is from a running server and not from a file. */
export const measuredText = ({ size }: Pick<BudgetLine, "size">): string =>
  size ? `, measured ${dayOf(size.at)}` : "";

export function budgetView(
  reports: readonly { vendor: string; report: BudgetReport }[],
  terminal: Terminal,
  nothing = "No agent found.",
): string {
  const page = new Page(terminal, TABLE_WIDTH);
  for (const { vendor, report } of reports) {
    const agent = report.at.phase === "session-start" ? report.at.agent : undefined;
    page.heading(
      `${vendorName(vendor)}, ${agentName(agent)} · ${count(report.total)} tokens at session start`,
    );
    page.kinds(report.byKind, report.unknown.length);
    page.line();
    page.table(
      [...report.lines]
        .sort((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1))
        .map((line) => [
          { ...dim(line.rank === undefined ? "" : String(line.rank)), right: true },
          tokens(line.tokens),
          { text: line.share === undefined ? "" : shareText(line.share), right: true },
          { text: kindName(line.kind), tone: line.kind },
          { text: line.name, flex: true },
          dim(
            `${line.part}${line.cut && line.truncate ? `, cut at ${line.truncate.max} ${line.truncate.unit}` : ""}${line.origin === "unknown" ? ", assumed" : ""}${line.reason.startsWith("printed by") ? `, ${line.reason}` : ""}${measuredText(line)}`,
          ),
        ]),
    );
    const { linked = [] } = report;
    if (linked.length > 0) {
      page.line();
      page.line(
        page.paint(
          "dim",
          `Read only when a link is followed: ${count(linkedTokens(linked))} tokens`,
        ),
      );
      page.table(
        linked.map((line) => [
          tokens(line.tokens),
          { text: kindName(line.kind), tone: line.kind },
          { text: line.name, flex: true },
          dim(line.reason),
        ]),
      );
    }
    if (report.findings.length > 0) page.line();
    for (const f of report.findings) page.level(f.level, f.message);
    const more = notInFiles(vendor);
    if (more) page.note(more);
  }
  const counter = reports[0]?.report.counter;
  const notes: string[] = [];
  if (reports.length > 0) notes.push(`%: ${SHARE_OF}.`);
  if (reports.some((r) => r.report.unknown.length > 0))
    notes.push(
      `?: the size of MCP tool schemas is known only to the running server, so no share counts them. ${program()} budget --measure-mcp asks it.`,
    );
  if (counter) notes.push(counter.method === "local" ? ESTIMATE : `Counts from ${counter.id}.`);
  page.note(...(notes.length > 0 ? notes : [nothing]));
  return page.text();
}

/** More tokens is worse: red up, green down. */
const change = (n: number): Cell => ({
  text: signed(n),
  tone: n > 0 ? "error" : n < 0 ? "ok" : "dim",
  right: true,
});

export function budgetDeltaView(delta: BudgetDelta, terminal: Terminal): string {
  const page = new Page(terminal, TABLE_WIDTH);
  page.heading(`Budget against ${delta.ref} (${delta.commit.slice(0, 10)})`);
  delta.entries.forEach((e, i) => {
    if (i > 0) page.line();
    const who = page.paint("bold", `${vendorName(e.vendor)}, ${agentName(e.agent)}`);
    const { tone = "plain", text } = change(e.delta);
    page.line(
      `${who}  ${
        e.base === null
          ? `new, ${count(e.head ?? 0)} tokens`
          : e.head === null
            ? `gone, was ${count(e.base)} tokens`
            : e.delta === 0 && e.lines.length === 0
              ? page.paint("dim", `unchanged, ${count(e.head)} tokens`)
              : `${count(e.base)} → ${count(e.head)}  ${page.paint(tone, text)}`
      }`,
    );
    page.table(
      e.lines.map((line) => [
        change(line.delta),
        { text: kindName(line.kind), tone: line.kind },
        { text: line.name, flex: true },
        dim(line.change === "changed" ? "" : line.change),
      ]),
    );
  });
  page.line();
  return page.text();
}

export function driftView(
  report: DriftReport,
  all: boolean,
  nodes: ReadonlyMap<string, IRNode>,
  terminal: Terminal,
): string {
  const page = new Page(terminal, TABLE_WIDTH);
  if (report.vendors.length < 2) {
    const [only] = report.vendors;
    page.heading("Vendors");
    page.beside(
      "",
      0,
      `${only ? `Only ${vendorName(only)} is` : "No vendor is"} configured here: nothing to compare.`,
    );
    page.line();
    return page.text();
  }
  const name = (s: DriftItem["sides"][number]): string =>
    s.kind === "hook" ? hookLabel(nodes.get(s.nodeId), s.name) : s.name;
  report.vendors.forEach((va, i) => {
    for (const vb of report.vendors.slice(i + 1)) {
      const items = itemsBetween(report, va, vb);
      const of = (status: DriftItem["status"]) => items.filter((x) => x.status === status);
      page.heading(`${vendorName(va)} ↔ ${vendorName(vb)}`);
      const n = { diverged: of("diverged").length, only: of("only").length };
      page.flow([
        [`${of("same").length} same`, "ok"],
        [`${n.diverged} diverged`, n.diverged > 0 ? "warn" : "dim"],
        [`${n.only} in one only`, n.only > 0 ? "info" : "dim"],
        ...(of("no-counterpart").length > 0
          ? [
              [`${of("no-counterpart").length} without a counterpart kind`, "dim"] as [
                string,
                "dim",
              ],
            ]
          : []),
      ]);
      const pairs = (status: "diverged" | "same", title: string) => {
        const list = of(status);
        if (list.length === 0) return;
        page.line();
        page.line(page.paint("bold", title));
        page.table(
          list.flatMap((x) => {
            const [a, b] = x.sides;
            if (!a || !b) return [];
            const alike = x.stub
              ? "one only points at the other"
              : x.similarity === undefined
                ? ""
                : `${Math.round(x.similarity * 100)}% alike`;
            const how = x.by === "name" || !x.by ? "" : `, by ${x.by}`;
            return [
              [
                { text: kindName(x.family), tone: a.kind },
                { text: name(a), flex: true },
                dim(at(a.source)),
              ],
              [
                dim(""),
                { text: `↔ ${name(b)}`, flex: true },
                dim(`${at(b.source)}  ${alike}${how}`),
              ],
            ] satisfies Cell[][];
          }),
        );
      };
      pairs("diverged", "Diverged");
      for (const vendor of [va, vb]) {
        for (const status of ["only", "no-counterpart"] as const) {
          const list = of(status).filter((x) => x.sides[0]?.vendor === vendor);
          if (list.length === 0) continue;
          const other = vendorName(list[0]?.missingIn ?? "");
          page.line();
          page.line(
            `${page.paint("bold", `Only in ${vendorName(vendor)}`)} ${page.paint("dim", status === "only" ? `(missing in ${other})` : `(${other} has no such kind)`)}`,
          );
          page.table(
            list.flatMap((x) => {
              const [s] = x.sides;
              if (!s) return [];
              return [
                [
                  { text: kindName(s.kind), tone: s.kind },
                  { text: name(s), flex: true },
                  dim(`${at(s.source)}${x.intended ? "  (drift.single)" : ""}`),
                ],
              ] satisfies Cell[][];
            }),
          );
        }
      }
      if (all) pairs("same", "Same");
      else if (of("same").length > 0) page.note(`${of("same").length} same; --all lists them.`);
    }
  });
  const unknown = report.findings.filter((f) => f.code === "drift/unknown-id");
  if (unknown.length > 0) page.line();
  for (const f of unknown) page.finding({ level: f.level, message: f.message, code: f.code });
  page.line();
  return page.text();
}

const day = (ts: string | undefined): string => ts?.slice(0, 10) ?? "";

export function coverageView(
  report: CoverageReport,
  options: { nodes: ReadonlyMap<string, IRNode>; userLayer: boolean },
  terminal: Terminal,
): string {
  const page = new Page(terminal, TABLE_WIDTH);
  page.heading(
    `Coverage · ${plural(report.sessions, "session")}${report.from ? `, ${day(report.from)} – ${day(report.to)}` : ""}`,
  );
  if (report.sessions === 0) {
    page.level("info", `No session of this repository is imported: run ${program()} trace import.`);
    page.line();
    return page.text();
  }
  if (report.rows.length === 0)
    page.beside("", 0, "The config has no components of these vendors.", "dim");
  const vendors = [...new Set(report.rows.map((row) => row.vendor))];
  vendors.forEach((vendor, i) => {
    if (i > 0) page.line();
    page.line(page.paint("bold", vendorName(vendor)));
    page.table([
      [
        dim("kind"),
        dim("component", { flex: true }),
        dim("sessions", { right: true }),
        dim("uses", { right: true }),
        dim("last used"),
      ],
      ...report.rows
        .filter((row) => row.vendor === vendor)
        .map((row): Cell[] => {
          const known = row.observable || row.uses > 0;
          const atLeast = row.partial ? "≥" : "";
          const unused = known && row.uses === 0;
          const label =
            row.kind === "hook" ? hookLabel(options.nodes.get(row.nodeId), row.name) : row.name;
          return [
            { text: kindName(row.kind), tone: row.kind },
            { text: `${label}${row.layer === "project" ? "" : ` (${row.layer})`}`, flex: true },
            known
              ? {
                  text: `${atLeast}${count(row.sessions)}`,
                  right: true,
                  ...(unused ? { tone: "warn" } : {}),
                }
              : dim("n/a", { right: true }),
            known
              ? {
                  text: `${atLeast}${count(row.uses)}`,
                  right: true,
                  ...(unused ? { tone: "warn" } : {}),
                }
              : dim("n/a", { right: true }),
            dim(day(row.lastUsed)),
          ];
        }),
    ]);
  });
  if (report.unbound.length > 0) {
    page.heading("Used but not in the config");
    page.table(
      report.unbound.map((u) => [
        dim(vendorName(u.vendor)),
        { text: kindName(u.kind) },
        { text: u.name, flex: true },
        { text: plural(u.sessions, "session"), right: true },
        { text: plural(u.uses, "use"), right: true },
        dim(u.example.file ? `${basename(u.example.file)}:${u.example.line}` : u.example.sessionId),
      ]),
    );
    if (!options.userLayer) {
      page.line();
      page.beside(
        "",
        0,
        "Skills, agents and MCP servers of your home directory are not in the config: add --user to include them.",
        "dim",
      );
    }
  }
  if (report.findings.length > 0) {
    page.heading("Findings");
    report.findings.forEach((f, i) => {
      if (i > 0) page.line();
      page.finding({
        level: f.level,
        message: f.message,
        code: f.code,
        ...(f.source ? { at: at(f.source) } : {}),
      });
    });
  }
  const notes: string[] = [];
  if (report.vendorsWithoutComponents.length > 0)
    notes.push(
      `Sessions of ${report.vendorsWithoutComponents.map(vendorName).join(", ")}, but the config has no components of it.`,
    );
  if (report.vendorsWithoutSessions.length > 0)
    notes.push(
      `No sessions of ${report.vendorsWithoutSessions.map(vendorName).join(", ")}: their components are not listed.`,
    );
  if (report.rows.some((row) => !row.observable && row.uses === 0))
    notes.push(
      "n/a: the vendor does not log this (always-loaded and path-triggered instructions, some hook events).",
    );
  if (report.rows.some((row) => row.partial))
    notes.push(
      "≥: some sessions ran a vendor version that logs only part of these hook runs (e.g. not the ones that printed nothing).",
    );
  if (notes.length > 0) page.note(...notes);
  else page.line();
  return page.text();
}

/** `2026-12-22 12:55` in the time of this computer, as in the web UI. */
function localTime(iso: string | null): string | undefined {
  const d = new Date(iso ?? "");
  if (Number.isNaN(d.getTime())) return undefined;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Sessions by name, with id, vendor, start, branch, model and folder under it. */
export function sessionsView(
  sessions: readonly SessionListItem[],
  total: number,
  root: string,
  terminal: Terminal,
): string {
  const page = new Page(terminal);
  const { paint } = page;
  page.heading(`Sessions · ${count(total)} imported`);
  sessions.forEach((s, i) => {
    if (i > 0) page.line();
    const name = s.label?.name ?? s.summary?.name ?? s.sessionId;
    const pin = s.label?.pinned ? "pinned  " : "";
    page.beside(paint("core", pin), pin.length, name, "bold");
    const folder = s.cwd ? relativeToRepo(s.cwd, { root }) : "";
    // The id first and whole enough for `trace show`.
    const id = shortId(s.sessionId);
    const facts = [
      id,
      vendorName(s.vendor),
      localTime(s.startedAt),
      s.summary?.branch,
      s.model,
      plural(s.events, "event"),
      folder && folder !== "." && folder !== s.cwd ? `in ${folder}` : undefined,
    ];
    page.beside("", 0, facts.filter(Boolean).join(" · "), "dim");
  });
  const more = total - sessions.length;
  page.note(
    ...(more > 0 ? [`${plural(more, "more session")}: --limit ${total} shows all.`] : []),
    `${program()} trace show <id> opens one; rename and pin in ${program()} ui.`,
  );
  return page.text();
}
