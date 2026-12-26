/**
 * The report as GitHub-flavoured Markdown, for a pull request comment or a job
 * summary. The title and the lines under it say what the change does; what was
 * there before is folded. Names and messages come from the repository, so they
 * are escaped: they must not break the layout, add HTML or notify anybody.
 */
import { isOutsideRepo } from "@daedalyze/adapter-kit";
import type { DriftFinding, LintFinding } from "@daedalyze/engine";
import type { LoadMode } from "@daedalyze/ir";
import type { ComponentChange, DeltaEntry } from "@daedalyze/server";
import { LEVELS } from "./common.ts";
import {
  type BeforeAfter,
  caveats,
  changeVerdict,
  isHigher,
  isLower,
  lostText,
  scoreText,
} from "./compare-base.ts";
import { spentText, usd } from "./model.ts";
import { count, kindName, plural, vendorName } from "./page.ts";
import type { CrossedLimit, Report } from "./report.ts";
import { basisText, fewText } from "./usage.ts";

/** First line of the Markdown report; a CI bot finds its earlier comment by it. */
export const REPORT_MARKER = "<!-- daedalyze-report -->";

/** Around the scores: the comment keeps them when a later report has none. */
export const SCENARIOS_START = "<!-- daedalyze-scenarios -->";
export const SCENARIOS_END = "<!-- /daedalyze-scenarios -->";

/** Ends the row of a scenario that got worse; the action counts these rows after a later push. */
export const LOWER = "🔻 lower";

type Finding = LintFinding | DriftFinding;

/** At most this many findings or components in one list. */
const MAX_LISTED = 25;
/** Subagents in the table of context; the main agents are always there. */
const MAX_AGENTS = 5;

const signed = (n: number) => (n > 0 ? `+${count(n)}` : n < 0 ? `−${count(-n)}` : "0");
export const text = (raw: string) =>
  raw
    .replace(/[\r\n]+/g, " ")
    .replace(/[<>]/g, (c) => (c === "<" ? "&lt;" : "&gt;"))
    .replace(/[|*[\]]/g, "\\$&")
    // `npx @scope/server` is a package here, but a mention for GitHub.
    .replace(/@(?=\w)/g, "@\u200b");
export const code = (raw: string) =>
  `\`${raw
    .replace(/[\r\n]+/g, " ")
    .replace(/`/g, "ˋ")
    .replace(/\|/g, "\\|")}\``;

const MARK: Record<string, string> = { error: "❌", warn: "⚠️", info: "ℹ️" };
const CHANGE: Record<ComponentChange["change"], string> = {
  added: "🟢 added",
  removed: "🔴 removed",
  edited: "🟡 edited",
};
const LOADED: Record<LoadMode, string> = {
  always: "at every start",
  conditional: "with matching files",
  "on-invoke": "when used",
  instructed: "when a link is followed",
  never: "not in the context",
};

export const table = (head: string[], align: string[], rows: string[][]): string[] =>
  [head, align, ...rows].map((row) => `| ${row.join(" | ")} |`);
export const folded = (summary: string, lines: string[]): string[] => [
  `<details><summary>${summary}</summary>`,
  "",
  ...lines,
  "",
  "</details>",
  "",
];
const more = (total: number, shown: number, command: string): string[] =>
  total > shown ? ["", `_…and ${total - shown} more: \`${command}\` lists all._`] : [];

const bySeverity = (findings: readonly Finding[]) =>
  [...findings].sort(
    (a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || a.code.localeCompare(b.code),
  );

/** `1 error, 2 warnings`: only what there is. */
function levels(findings: readonly Finding[]): string {
  const n = (level: string) => findings.filter((f) => f.level === level).length;
  return [
    n("error") > 0 ? plural(n("error"), "error") : "",
    n("warn") > 0 ? plural(n("warn"), "warning") : "",
    n("info") > 0 ? plural(n("info"), "note") : "",
  ]
    .filter(Boolean)
    .join(", ");
}

const and = (parts: readonly string[]): string =>
  parts.length < 2
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

/** Scores of the scenarios on the version before the change and on the one after it. */
function scenarioLines(r: BeforeAfter): string[] {
  const vendors = [...new Set(r.scenarios.map((s) => s.vendor))];
  const datasets = new Set(r.scenarios.map((s) => s.dataset));
  const tools = vendors.length > 1;
  const word = (s: BeforeAfter["scenarios"][number]) =>
    isLower(s)
      ? LOWER
      : isHigher(s)
        ? "🟢 higher"
        : s.before === null || s.after === null
          ? "not compared"
          : "same";
  // What got worse comes first.
  const rank = (s: BeforeAfter["scenarios"][number]) => (isLower(s) ? 0 : isHigher(s) ? 1 : 2);
  const rows = [...r.scenarios].sort((a, b) => rank(a) - rank(b));
  const nameOf = (s: BeforeAfter["scenarios"][number]) =>
    code(datasets.size > 1 ? `${s.dataset}/${s.scenario}` : s.scenario);
  const lost = rows.flatMap((s) => (s.lost ?? []).map((e) => ({ s, e })));
  return [
    "#### Scenarios before and after this change",
    "",
    ...table(
      ["Scenario", ...(tools ? ["Tool"] : []), "Before", "After", ""],
      ["---", ...(tools ? ["---"] : []), "---:", "---:", "---"],
      rows
        .slice(0, MAX_LISTED)
        .map((s) => [
          nameOf(s),
          ...(tools ? [text(vendorName(s.vendor))] : []),
          scoreText(s.before),
          scoreText(s.after),
          word(s),
        ]),
    ),
    ...(rows.length > MAX_LISTED ? ["", `_…and ${rows.length - MAX_LISTED} more._`] : []),
    "",
    ...(lost.length > 0
      ? [
          "Met in fewer runs than before:",
          "",
          ...lost
            .slice(0, MAX_LISTED)
            .map(
              ({ s, e }) =>
                `- ${nameOf(s)}${tools ? ` in ${text(vendorName(s.vendor))}` : ""}: ${code(e.label)}, ${lostText(e).replace("->", "→")}`,
            ),
          ...(lost.length > MAX_LISTED ? [`- _…and ${lost.length - MAX_LISTED} more_`] : []),
          "",
          "Over all scenarios:",
          "",
        ]
      : []),
    ...r.vendors.map(
      (v) =>
        `- ${tools ? `${text(vendorName(v.vendor))}: ` : ""}${text(changeVerdict(v.verdict))}.`,
    ),
    ...caveats(r).map((line) => `- ${text(line)}`),
    "",
    `<sub>Mean scores from 0 to 1 · ${plural(r.runs, "run")} on ${r.models.map(code).join(", ")} · ${spentText(r)}${r.maxCostUsd === undefined ? "" : ` of at most ${usd(r.maxCostUsd)}`} · before: ${code(r.base.commit.slice(0, 10))}</sub>`,
    "",
  ];
}

export function reportMarkdown(report: Report, options: { linkBase?: string } = {}): string {
  const { linkBase } = options;
  const vendors = [...new Set(report.budget.reports.map((r) => r.vendor))];

  const place = (source: Finding["source"], label?: string): string => {
    if (!source) return label ?? "";
    const shown = label ?? code(`${source.file}:${source.range[0]}`);
    if (!linkBase || isOutsideRepo(source.file)) return shown;
    const path = source.file.split("/").map(encodeURIComponent).join("/");
    return `[${shown}](${linkBase}${path}#L${source.range[0]})`;
  };
  const who = (vendor: string, agent: string | null): string => {
    const name = agent === null ? "main agent" : `agent ${code(agent)}`;
    return vendors.length > 1 ? `${text(vendorName(vendor))}, ${name}` : name;
  };
  /**
   * Findings in full: what is wrong, what to do, where. The same advice is given
   * once. Each is one line: a comment shows a line break where a file does not.
   */
  const items = (findings: readonly Finding[]): string[] => {
    const groups = new Map<string, Finding[]>();
    for (const f of findings) {
      const key = `${f.level}\0${f.code}\0${f.recommendation}`;
      groups.set(key, [...(groups.get(key) ?? []), f]);
    }
    return [...groups.values()].flatMap((group) => {
      const [f] = group as [Finding];
      const mark = MARK[f.level] ?? "";
      if (group.length === 1)
        return [
          `- ${mark} **${text(f.message)}**<br>→ ${text(f.recommendation)}<br><sub>${[place(f.source), code(f.code)].filter(Boolean).join(" · ")}</sub>`,
        ];
      return [
        `- ${mark} **${group.length} times ${code(f.code)}**<br>→ ${text(f.recommendation)}`,
        ...group.map((g) => `  - ${text(g.message)}${g.source ? ` · ${place(g.source)}` : ""}`),
      ];
    });
  };
  const findingTable = (findings: readonly Finding[]): string[] => [
    ...table(
      ["", "Finding", "Where", "Rule"],
      ["---", "---", "---", "---"],
      bySeverity(findings)
        .slice(0, MAX_LISTED)
        .map((f) => [MARK[f.level] ?? f.level, text(f.message), place(f.source), code(f.code)]),
    ),
    ...more(findings.length, MAX_LISTED, "dz lint"),
  ];
  const limitText = (c: CrossedLimit): string =>
    `${who(c.vendor, c.agent)} starts with ${count(c.tokens)} tokens, ${count(c.tokens - c.threshold)} over the ${c.level === "error" ? "limit" : "warning threshold"} of ${count(c.threshold)}${c.before ? "; it was over before this change too" : ""}`;

  // ---------- what the parts below say ----------

  const { delta, crossed } = report.budget;
  const changes = report.changes ?? [];
  const entries = (delta?.entries ?? []).filter((e) => e.delta !== 0 || e.lines.length > 0);
  const added: Finding[] = [...report.lint.added, ...report.drift.findings.added];
  const fixed: Finding[] = [...report.lint.fixed, ...report.drift.findings.fixed];
  const old = report.lint.kept;
  const failed = report.failures.length > 0;
  const { scenarios } = report;
  const scores = scenarios && !("error" in scenarios) ? scenarios : null;
  const lower = scores?.scenarios.filter(isLower).length ?? 0;
  const quiet =
    report.base !== null &&
    entries.length + changes.length + added.length + fixed.length + report.policyChanges.length ===
      0 &&
    crossed.length === 0;

  const title = (): string => {
    if (scores && lower > 0)
      return `${lower} of ${plural(scores.scenarios.length, "scenario")} score${lower === 1 ? "s" : ""} lower than before`;
    if (!delta) return "what the agents of this repository load";
    const mains = entries.filter((e) => e.agent === null && e.delta !== 0);
    if (mains.length > 0) {
      const parts = mains.map(
        (e) =>
          `${count(Math.abs(e.delta))} ${e.delta > 0 ? "more" : "fewer"} tokens in ${text(vendorName(e.vendor))}`,
      );
      return `sessions start with ${and(parts)}`;
    }
    if (changes.length > 0)
      return `${plural(changes.length, "component")} changed, sessions start with as many tokens as before`;
    return entries.length > 0 ? "the context of subagents changed" : "no change to the harness";
  };

  const out = [REPORT_MARKER, `### Daedalyze: ${title()}`, ""];

  // ---------- verdict ----------

  const verdict: string[] = [];
  if (scores && lower > 0)
    verdict.push(
      `${plural(lower, "scenario")} score${lower === 1 ? "s" : ""} lower than before this change.`,
    );
  if (added.length > 0) verdict.push(`${plural(added.length, "new finding")}: ${levels(added)}.`);
  for (const c of crossed) verdict.push(`Context budget: ${limitText(c)}.`);
  if (report.policyChanges.length > 0)
    verdict.push(
      "It changes the rules this report goes by. They count once it is merged; here the ones from before were used.",
    );
  if (fixed.length > 0) verdict.push(`${plural(fixed.length, "finding")} fixed: ${levels(fixed)}.`);
  const alert = failed
    ? "CAUTION"
    : added.some((f) => f.level !== "info") || crossed.length > 0 || lower > 0
      ? "WARNING"
      : fixed.length > 0 && added.length + report.policyChanges.length === 0
        ? "TIP"
        : added.length + report.policyChanges.length > 0
          ? "NOTE"
          : undefined;
  if (alert) {
    out.push(`> [!${alert}]`);
    if (failed) out.push(`> **The check failed:** ${report.failures.join("; ")}.`, ">");
    out.push(...verdict.map((line) => `> - ${line}`), "");
  }

  // ---------- scenarios ----------

  if (scenarios)
    out.push(
      SCENARIOS_START,
      ...(scores
        ? scenarioLines(scores)
        : [
            "#### Scenarios before and after this change",
            "",
            "They did not run, so there are no scores. The message:",
            "",
            "```text",
            ("error" in scenarios ? scenarios.error : "").slice(0, 2000).replace(/`/g, "'"),
            "```",
            "",
          ]),
      SCENARIOS_END,
      "",
    );

  // ---------- context ----------

  if (delta && entries.length > 0) {
    const row = (e: DeltaEntry): string[] => {
      const [top, ...rest] = e.lines;
      const share = e.base ? ` (${signed(Math.round((e.delta / e.base) * 100))}%)` : "";
      return [
        who(e.vendor, e.agent),
        e.base === null ? "new" : count(e.base),
        e.head === null ? "gone" : count(e.head),
        e.delta === 0 ? "0" : `**${signed(e.delta)}**${share}`,
        top
          ? `${kindName(top.kind)} ${code(top.name)} ${signed(top.delta)}${rest.length > 0 ? `, ${rest.length} more` : ""}`
          : "",
      ];
    };
    const mains = entries.filter((e) => e.agent === null);
    const agents = entries.filter((e) => e.agent !== null);
    const shown = [...mains, ...agents.slice(0, MAX_AGENTS)];
    out.push(
      "#### Context at session start, in tokens",
      "",
      ...table(
        ["Agent", "Before", "After", "Change", "Mostly from"],
        ["---", "---:", "---:", "---:", "---"],
        shown.map(row),
      ),
      ...more(entries.length, shown.length, `dz budget --base ${delta.commit.slice(0, 10)}`),
      "",
    );
    const long = shown.filter((e) => e.lines.length > 1);
    if (long.length > 0) {
      const lines = long.flatMap((e) => [
        `**${who(e.vendor, e.agent)}**`,
        "",
        ...e.lines
          .slice(0, 15)
          .map(
            (l) =>
              `- ${code(l.base === null && l.head === null ? "?" : signed(l.delta))} ${kindName(l.kind)} ${code(l.name)}${l.change === "changed" ? "" : ` (${l.change})`}`,
          ),
        ...(e.lines.length > 15 ? [`- …and ${e.lines.length - 15} more`] : []),
        "",
      ]);
      out.push(...folded("Every component behind the change", lines.slice(0, -1)));
    }
  }
  if (!delta) {
    out.push(
      ...table(
        ["Agent", "Tokens at session start"],
        ["---", "---:"],
        report.budget.reports.map((r) => [
          who(r.vendor, r.report.at.phase === "session-start" ? (r.report.at.agent ?? null) : null),
          count(r.report.total),
        ]),
      ),
      "",
    );
  }

  // ---------- components ----------

  if (changes.length > 0) {
    const size = (c: ComponentChange): string => {
      // Its tools are known only to the running server, and they may be the largest part.
      if (c.kind === "mcpServer") return "unknown";
      if (c.base === null && c.head === null) return "–";
      if (c.base === null || c.head === null) return signed((c.head ?? 0) - (c.base ?? 0));
      return c.base === c.head
        ? count(c.head)
        : `${count(c.base)} → ${count(c.head)} (${signed(c.head - c.base)})`;
    };
    const uses = new Map(report.usage?.components.map((u) => [u.nodeId, u]));
    const used = (c: ComponentChange): string => {
      if (c.change === "added") return "–";
      const u = uses.get(c.nodeId);
      if (u && !u.observable && u.uses === 0) return "not logged";
      // Uses may be known of sessions whose logs are not complete.
      const of = u ? Math.max(u.searched, u.sessions) : 0;
      if (!u || of === 0) return "not counted";
      return `${u.partial ? "at least " : ""}${count(u.sessions)} of ${plural(of, "session")}`;
    };
    const few = report.usage && fewText(report.usage.basis) ? ", too few to speak for a team" : "";
    out.push(
      "#### Components this change touches",
      "",
      ...table(
        [
          "",
          "Component",
          ...(vendors.length > 1 ? ["Tool"] : []),
          "What",
          "Tokens",
          "Loaded",
          ...(report.usage ? ["Used"] : []),
        ],
        [
          "---",
          "---",
          ...(vendors.length > 1 ? ["---"] : []),
          "---",
          "---:",
          "---",
          ...(report.usage ? ["---"] : []),
        ],
        changes
          .slice(0, MAX_LISTED)
          .map((c) => [
            CHANGE[c.change],
            `${kindName(c.kind)} ${c.change === "removed" ? code(c.name) : place(c.source, code(c.name))}`,
            ...(vendors.length > 1 ? [text(vendorName(c.vendor))] : []),
            c.fields.map(text).join(", ") || "–",
            size(c),
            LOADED[c.load],
            ...(report.usage ? [used(c)] : []),
          ]),
      ),
      ...(changes.length > MAX_LISTED ? ["", `_…and ${changes.length - MAX_LISTED} more._`] : []),
      ...(report.usage
        ? ["", `<sub>Used: counted over ${basisText(report.usage.basis)}${few}.</sub>`]
        : []),
      "",
    );
  }

  // ---------- findings ----------

  if (added.length > 0) {
    out.push(
      "#### New findings",
      "",
      ...items(bySeverity(added).slice(0, MAX_LISTED)),
      ...more(added.length, MAX_LISTED, "dz lint"),
      "",
    );
  }
  if (report.policyChanges.length > 0)
    out.push(
      "#### Changes of rules, exceptions and policy",
      "",
      ...report.policyChanges.slice(0, MAX_LISTED).map((line) => `- ${text(line)}`),
      ...(report.policyChanges.length > MAX_LISTED
        ? [`- …and ${report.policyChanges.length - MAX_LISTED} more`]
        : []),
      "",
      "They count once this change is merged.",
      "",
    );
  if (fixed.length > 0) {
    out.push(
      ...folded(
        `✅ ${plural(fixed.length, "finding")} fixed`,
        bySeverity(fixed)
          .slice(0, MAX_LISTED)
          .map((f) => `- ${text(f.message)} ${code(f.code)}`),
      ),
    );
  }

  if (quiet) {
    const totals = report.budget.reports
      .filter((r) => r.report.at.phase === "session-start" && r.report.at.agent === undefined)
      .map((r) => `${count(r.report.total)} tokens in ${text(vendorName(r.vendor))}`);
    out.push(
      `This change touches nothing the agents read.${totals.length > 0 ? ` A session still starts with ${and(totals)}.` : ""}`,
      "",
    );
  }

  if (old.length > 0) {
    out.push(
      ...(report.base
        ? folded(
            `${plural(old.length, "finding")} from before this change: ${levels(old)}`,
            findingTable(old),
          )
        : [`#### ${plural(old.length, "finding")}: ${levels(old)}`, "", ...findingTable(old), ""]),
    );
  }

  if (report.accepted.length > 0)
    out.push(
      ...folded(
        `${plural(report.accepted.length, "finding")} accepted by an exception`,
        report.accepted
          .slice(0, MAX_LISTED)
          .map(
            (f) =>
              `- ${text(f.message)} ${code(f.code)}: ${text(f.reason)}${f.until ? ` (until ${f.until})` : ""}`,
          ),
      ),
    );

  if (report.drift.vendors.length >= 2) {
    const c = report.drift.counts;
    const apart = [...report.drift.findings.added, ...report.drift.findings.kept].filter(
      (f) => f.code === "drift/diverged",
    );
    const summary = `${and(report.drift.vendors.map((v) => text(vendorName(v))))} side by side: ${count(c.diverged ?? 0)} differ, ${count(c.only ?? 0)} in one tool only, ${count(c.same ?? 0)} the same`;
    out.push(
      ...(apart.length > 0
        ? folded(summary, [
            ...apart
              .slice(0, MAX_LISTED)
              .map((f) => `- ${text(f.message)}${f.source ? ` · ${place(f.source)}` : ""}`),
            "",
            "`dz drift` lists every component.",
          ])
        : [summary, ""]),
    );
  }

  // ---------- how it was made ----------

  const method = report.budget.reports[0]?.report.counter;
  const notes = [
    ...(report.base ? [`Compared with ${code(report.base.commit.slice(0, 10))}`] : []),
    ...(method
      ? [
          method.method === "local"
            ? "token counts are a local estimate"
            : `token counts from ${method.id}`,
        ]
      : []),
    ...(scores ? [] : ["no model was called"]),
    `on your machine: ${code(`npx @daedalyze/cli report${report.base ? ` --base ${report.base.commit.slice(0, 10)}` : ""}`)}`,
  ];
  out.push(`<sub>${notes.join(" · ")}</sub>`);
  return `${out.join("\n")}\n`;
}
