/**
 * Rules (`route: "rules"`): every rule of the project's harness with its
 * status over the stored runs, as `daedalyze rules`: not loaded, unchecked,
 * not applied, untested, holds, violated, redundant (it holds without the
 * rule too, from ablation runs). Each row leads to its file and line and
 * says what to do next. Below: the check files in `.daedalyze/rules/`.
 */
import type { ResultOf } from "@daedalyze/server/protocol";
import { useMemo, useState } from "react";
import { useRpc } from "../../api.ts";
import { plural } from "../../format.ts";
import { vendorLabel } from "../../labels.ts";
import {
  EmptyState,
  ErrorView,
  type LevelName,
  LevelTag,
  Loading,
  OriginTag,
  PageHeader,
  Panel,
  SectionHeader,
  Segmented,
  SourceLink,
} from "../../ui/index.ts";
import { CommandLine, Problems } from "../tests/parts.tsx";
import "../tests/tests.css";

type Rules = ResultOf<"rules/get">;
type Row = Rules["rules"][number];
type Status = Row["status"];

/** In the order of urgency, as the CLI lists them. */
const STATUS: { status: Status; level: LevelName; word: string; hint: string }[] = [
  { status: "violated", level: "error", word: "violated", hint: "Its checks fail in some runs" },
  {
    status: "not-loaded",
    level: "warn",
    word: "not loaded",
    hint: "Never in the context of a run",
  },
  {
    status: "not-applied",
    level: "info",
    word: "not applied",
    hint: "Its checks never applied in a run",
  },
  { status: "unchecked", level: "info", word: "unchecked", hint: "No check in .daedalyze/rules/" },
  { status: "untested", level: "info", word: "untested", hint: "No run on its vendor yet" },
  {
    status: "redundant",
    level: "warn",
    word: "redundant",
    hint: "It holds in the runs without the rule too",
  },
  { status: "holds", level: "ok", word: "holds", hint: "Its checks pass" },
];
const STATUS_OF = new Map(STATUS.map((s) => [s.status, s]));

export function RulesScreen() {
  const rules = useRpc("rules/get");
  if (rules.error)
    return (
      <Page>
        <ErrorView error={rules.error} retry={() => void rules.refetch()} />
      </Page>
    );
  if (rules.isPending)
    return (
      <Page>
        <Loading what="the rules" />
      </Page>
    );
  return <Body data={rules.data} />;
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="dz-page">
      <div className="dz-stage tx-stage">{children}</div>
    </div>
  );
}

function Body({ data }: { data: Rules }) {
  const [status, setStatus] = useState<Status | "all">("all");
  const [vendor, setVendor] = useState<string>("all");
  const vendors = useMemo(() => [...new Set(data.rules.map((r) => r.vendor))].sort(), [data.rules]);
  const counts = new Map<Status, number>();
  for (const r of data.rules) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  const shown = data.rules
    .filter(
      (r) => (status === "all" || r.status === status) && (vendor === "all" || r.vendor === vendor),
    )
    .sort(
      (a, b) =>
        STATUS.findIndex((s) => s.status === a.status) -
          STATUS.findIndex((s) => s.status === b.status) ||
        a.vendor.localeCompare(b.vendor, "en") ||
        a.file.localeCompare(b.file, "en") ||
        a.line - b.line,
    );
  const meta = [
    plural(data.rules.length, "rule"),
    `${plural(data.runs, "run")} of the last ${data.batches} batches`,
    ...(data.threshold < 1 ? [`holds at ${Math.round(data.threshold * 100)}% passed`] : []),
  ].join(" · ");

  return (
    <Page>
      <PageHeader
        eyebrow={
          <span className="tx-eyebrow">
            Project harness <OriginTag origin="runs" />
          </span>
        }
        title="Rules"
        meta={meta}
      />
      <Problems problems={data.diagnostics} command={data.commands.suggest} />
      {data.rules.length === 0 ? (
        <EmptyState
          title="No rules in the project's harness"
          hint="Rules are the list items of CLAUDE.md, AGENTS.md and rule files that read as requirements."
        />
      ) : (
        <>
          <div className="tx-filters">
            <Segmented<string>
              label="Status"
              size="sm"
              value={status}
              onChange={(v) => setStatus(v as Status | "all")}
              options={[
                { value: "all", label: `All ${data.rules.length}` },
                ...STATUS.filter((s) => counts.has(s.status)).map((s) => ({
                  value: s.status,
                  label: `${s.word} ${counts.get(s.status)}`,
                  title: s.hint,
                })),
              ]}
            />
            {vendors.length > 1 && (
              <Segmented<string>
                label="Vendor"
                size="sm"
                value={vendor}
                onChange={setVendor}
                options={[
                  { value: "all", label: "All" },
                  ...vendors.map((v) => ({ value: v, label: vendorLabel(v) })),
                ]}
              />
            )}
          </div>
          <ul className="tx-rules" aria-label={`Rules, ${shown.length} shown`}>
            {shown.map((r) => (
              <RuleRow key={r.rule} row={r} />
            ))}
          </ul>
        </>
      )}
      <Checks data={data} />
    </Page>
  );
}

function RuleRow({ row }: { row: Row }) {
  const s = STATUS_OF.get(row.status);
  const facts: string[] = [];
  if (row.runs === 0) facts.push("no runs");
  else {
    facts.push(`loaded in ${row.loaded}/${row.runs} runs`);
    if (row.pass + row.fail > 0) facts.push(`checks passed ${row.pass}/${row.pass + row.fail}`);
  }
  if (row.without)
    facts.push(
      row.without.pass + row.without.fail > 0
        ? `without it ${row.without.pass}/${row.without.pass + row.without.fail}`
        : `without it: ${plural(row.without.runs, "run")}, checks never applied`,
    );
  return (
    <li className="tx-rule" data-status={row.status}>
      <div className="tx-rule-head">
        <span title={s?.hint}>
          <LevelTag level={s?.level ?? "info"} word={s?.word ?? row.status} />
        </span>
        <span className="tx-muted">{vendorLabel(row.vendor)}</span>
        <SourceLink location={{ file: row.file, line: row.line }} />
      </div>
      <div className="tx-rule-text">{row.text}</div>
      <div className="tx-sub">
        {row.checks.length > 0 ? `checks: ${row.checks.join(", ")} · ` : ""}
        {facts.join(" · ")}
      </div>
      {row.advice && <div className="tx-advice">{row.advice}</div>}
    </li>
  );
}

function Checks({ data }: { data: Rules }) {
  return (
    <Panel className="tx-run">
      <SectionHeader
        title="Checks"
        level={3}
        aside={`${plural(data.checks.length, "file")} in .daedalyze/rules/`}
      />
      {data.checks.length > 0 && (
        <ul className="tx-checks">
          {data.checks.map((c) => (
            <li key={c.name}>
              <SourceLink location={{ file: c.file }} label={c.name} />
              <span className="tx-muted">for “{c.rule}”</span>
              <span className="tx-grader">{c.check}</span>
              {c.applies && <span className="tx-muted">when {c.applies}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="tx-note">
        A model can propose a check for each rule without one; you review the proposals before they
        are written. Whether a rule is redundant takes a run without it.
      </p>
      <CommandLine command={data.commands.suggest} />
      <CommandLine command={data.commands.ablate} />
    </Panel>
  );
}
