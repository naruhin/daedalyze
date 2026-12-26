/**
 * Tests (`route: "tests"`): the dataset and what the stored runs say about
 * it. Scenarios with their mean score per vendor; the coverage matrix
 * "scenario × component" with its four outcomes; the components no scenario
 * expects (a gap in the dataset); the newest ablation; the last batches.
 * Runs start here too (RunDialog.tsx), after their plan and cost are confirmed;
 * the commands to copy do the same in a terminal.
 */
import { type ResultOf, spentShort, spentText } from "@daedalyze/server/protocol";
import { useMemo, useState } from "react";
import { useRpc } from "../../api.ts";
import { Button } from "../../components.tsx";
import { plural } from "../../format.ts";
import { kindLabel, shortDateTime, vendorLabel } from "../../labels.ts";
import { useUi } from "../../store.ts";
import {
  EmptyState,
  ErrorView,
  KindDot,
  LevelTag,
  Loading,
  OriginTag,
  PageHeader,
  Panel,
  SectionHeader,
  Segmented,
  SourceLink,
  Term,
} from "../../ui/index.ts";
import { CommandLine, Problems } from "./parts.tsx";
import { RunDialog } from "./RunDialog.tsx";
import { RunPanel } from "./RunPanel.tsx";
import { isActive, useRunBatch, useRuns } from "./runState.ts";
import "./tests.css";

type Tests = ResultOf<"tests/get">;
type Component = Tests["coverage"]["components"][number];
type Outcome = Component["outcome"];

const OUTCOME: Record<Outcome, { level: "ok" | "warn" | "info"; word: string; hint: string }> = {
  "expected-fired": {
    level: "ok",
    word: "works",
    hint: "Expected by a scenario and fired in every run of it",
  },
  "expected-missed": {
    level: "warn",
    word: "missed",
    hint: "Expected by a scenario, but some runs of it did not fire it",
  },
  unexpected: {
    level: "info",
    word: "unexpected",
    hint: "No scenario expects it, but runs fired it",
  },
  untested: { level: "info", word: "untested", hint: "No scenario expects it and no run fired it" },
};

const ORDER: Outcome[] = ["expected-missed", "expected-fired", "unexpected", "untested"];

const score = (n: number | null | undefined) =>
  n === null || n === undefined ? "–" : n.toFixed(2);

export function TestsScreen() {
  const tests = useRpc("tests/get");
  if (tests.error)
    return (
      <Page>
        <ErrorView error={tests.error} retry={() => void tests.refetch()} />
      </Page>
    );
  if (tests.isPending)
    return (
      <Page>
        <Loading what="the scenarios and runs" />
      </Page>
    );
  return <Body data={tests.data} />;
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="dz-page">
      <div className="dz-stage tx-stage">{children}</div>
    </div>
  );
}

function Body({ data }: { data: Tests }) {
  const { coverage } = data;
  const expected = coverage.components.filter((c) => c.expectedBy.length > 0);
  const works = expected.filter((c) => c.outcome === "expected-fired").length;
  const last = data.batches[0];
  const meta = [
    plural(data.scenarios.length, "scenario"),
    `${plural(coverage.runs, "run")} in the newest batch of each`,
    ...(last ? [`last batch ${shortDateTime(last.startedAt)}`] : []),
  ].join(" · ");

  return (
    <Page>
      <PageHeader
        eyebrow={
          <span className="tx-eyebrow">
            Dataset <OriginTag origin="runs" explain />
          </span>
        }
        title="Tests"
        meta={
          <>
            A <Term id="scenario">scenario</Term> is a prompt with the result you expect. Running it
            shows whether your skills, agents, hooks and instructions really come into play.
            <div className="tx-facts">{meta}</div>
          </>
        }
        aside={
          expected.length > 0 ? (
            <div className="tx-score" title="Components a scenario expects that fired in every run">
              <span className="tx-score-n">
                {works}/{expected.length}
              </span>
              <span className="tx-score-c">expected components work</span>
            </div>
          ) : undefined
        }
      />
      <Problems problems={data.diagnostics} command={data.commands.validate} />
      <RunPanel />
      <RunDialog />
      {data.scenarios.length === 0 ? (
        <EmptyState
          icon="screen"
          title="No scenarios yet"
          hint={
            <>
              Scenarios live in <code>.daedalyze/scenarios/</code>. Draft them from the prompts of
              your sessions, then review and accept them:
              <CommandLine command={data.commands.mine} />
            </>
          }
        />
      ) : (
        <>
          <Scenarios data={data} />
          <Coverage data={data} />
          {data.ablation && <Ablation ablation={data.ablation} />}
          <Batches data={data} />
        </>
      )}
      <Panel className="tx-run">
        <SectionHeader title="From a terminal" level={3} aside="the same runs, with more options" />
        <p className="tx-note">
          The plan shows the runs, the cost estimate and the sandbox before anything starts.
        </p>
        <CommandLine command={data.commands.dryRun} />
        <CommandLine command={data.commands.run} />
      </Panel>
    </Page>
  );
}

function Scenarios({ data }: { data: Tests }) {
  const vendors = data.coverage.vendors;
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const running = isActive(useRunBatch().data?.batch);
  const ask = useRuns((s) => s.ask);
  const all = data.scenarios.map((s) => `${s.dataset}/${s.name}`);
  // A scenario may be gone since it was chosen.
  const picked = all.filter((key) => chosen.has(key));
  const choose = (keys: readonly string[], yes: boolean) =>
    setChosen(new Set(yes ? [...picked, ...keys] : picked.filter((k) => !keys.includes(k))));
  const results = new Map(
    data.coverage.scenarios.map((s) => [`${s.dataset}/${s.scenario}`, s.results]),
  );
  return (
    <section aria-labelledby="tx-scenarios" className="tx-section">
      <SectionHeader
        id="tx-scenarios"
        title="Scenarios"
        aside={
          vendors.length > 1
            ? "mean score per vendor: the same dataset on each"
            : "mean score of the newest batch"
        }
        actions={
          <Button
            size="sm"
            disabled={running}
            title={running ? "A batch is running already" : undefined}
            onClick={() => ask(picked.length > 0 ? picked : all)}
          >
            {picked.length > 0 ? `Run ${plural(picked.length, "scenario")}…` : "Run all…"}
          </Button>
        }
      />
      <div className="dz-wtable-wrap">
        <table className="dz-wtable tx-table">
          <caption className="sr-only">Scenarios and their mean score per vendor</caption>
          <thead>
            <tr>
              <th scope="col" className="tx-pick">
                <input
                  type="checkbox"
                  aria-label="Choose all scenarios"
                  checked={picked.length === all.length}
                  onChange={(e) => choose(all, e.target.checked)}
                />
              </th>
              <th scope="col">Scenario</th>
              <th scope="col">Graders</th>
              {(vendors.length > 0 ? vendors : ["score"]).map((v) => (
                <th scope="col" key={v} className="tx-num">
                  {v === "score" ? "Score" : vendorLabel(v)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.scenarios.map((s) => {
              const key = `${s.dataset}/${s.name}`;
              const rs = results.get(key) ?? [];
              return (
                <tr key={key}>
                  <td className="tx-pick">
                    <input
                      type="checkbox"
                      aria-label={`Choose ${s.dataset === "default" ? s.name : key}`}
                      checked={chosen.has(key)}
                      onChange={(e) => choose([key], e.target.checked)}
                    />
                  </td>
                  <th scope="row">
                    <div className="tx-name">{s.dataset === "default" ? s.name : key}</div>
                    <SourceLink location={{ file: s.file }} />
                    {s.description && <div className="tx-sub">{s.description}</div>}
                  </th>
                  <td>
                    <div className="tx-chips">
                      {s.graders.map((g, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: graders of one scenario, in file order; two may share a label
                        <span className="tx-grader" key={i}>
                          {g}
                        </span>
                      ))}
                    </div>
                  </td>
                  {(vendors.length > 0 ? vendors : ["score"]).map((v) => {
                    const r = rs.find((x) => x.vendor === v);
                    const limited = s.vendors && !s.vendors.includes(v);
                    return (
                      <td key={v} className="tx-num">
                        {r ? (
                          <span
                            className="tx-sc"
                            data-tone={r.score === null ? "none" : r.score >= 1 ? "ok" : "bad"}
                            title={`${plural(r.runs, "run")}, batch of ${shortDateTime(r.startedAt)}`}
                          >
                            {score(r.score)}
                          </span>
                        ) : (
                          <span className="tx-muted">
                            {limited ? "not for this vendor" : "not run"}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Coverage({ data }: { data: Tests }) {
  const { coverage } = data;
  const [vendor, setVendor] = useState<string>("all");
  const vendors = useMemo(
    () => [...new Set(coverage.components.map((c) => c.vendor))].sort(),
    [coverage.components],
  );
  const shown = coverage.components.filter((c) => vendor === "all" || c.vendor === vendor);
  const expected = shown
    .filter((c) => c.expectedBy.length > 0)
    .sort(
      (a, b) =>
        ORDER.indexOf(a.outcome) - ORDER.indexOf(b.outcome) || a.name.localeCompare(b.name, "en"),
    );
  const gap = shown
    .filter((c) => c.expectedBy.length === 0)
    .sort(
      (a, b) =>
        ORDER.indexOf(a.outcome) - ORDER.indexOf(b.outcome) || a.name.localeCompare(b.name, "en"),
    );
  const scenarios = useMemo(
    () => [...new Set(expected.flatMap((c) => c.cells.map((x) => x.scenario)))].sort(),
    [expected],
  );
  const show = useUi.getState;

  return (
    <section aria-labelledby="tx-coverage" className="tx-section">
      <SectionHeader
        id="tx-coverage"
        title="Coverage"
        aside="scenario × component: runs that fired it"
        actions={
          vendors.length > 1 ? (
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
          ) : undefined
        }
      />
      {expected.length === 0 ? (
        <EmptyState
          title="No scenario expects a component"
          hint="Add graders such as skill_invoked, agent_spawned, hook_fired or instruction_loaded: the matrix shows whether each one fires."
        />
      ) : (
        <div className="dz-wtable-wrap">
          <table className="dz-wtable tx-table tx-matrix">
            <caption className="sr-only">
              Components expected by scenarios, and in how many runs of each scenario they fired
            </caption>
            <thead>
              <tr>
                <th scope="col">Component</th>
                <th scope="col">Outcome</th>
                {scenarios.map((s) => (
                  <th scope="col" key={s} className="tx-num" title={s}>
                    {s.replace(/^default\//, "")}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {expected.map((c) => (
                <tr key={c.nodeId}>
                  <th scope="row">
                    <button
                      type="button"
                      className="dz-link dz-textbtn tx-comp"
                      onClick={() => show().showNode(c.nodeId)}
                    >
                      <KindDot kind={c.kind} /> {c.name}
                    </button>
                    <div className="tx-sub">
                      {kindLabel(c.kind)} · {vendorLabel(c.vendor)}
                    </div>
                  </th>
                  <td>
                    <span title={OUTCOME[c.outcome].hint}>
                      <LevelTag level={OUTCOME[c.outcome].level} word={OUTCOME[c.outcome].word} />
                    </span>
                    {c.expectedRuns > 0 && (
                      <div className="tx-sub">
                        {c.expectedFired}/{c.expectedRuns} expected runs
                      </div>
                    )}
                  </td>
                  {scenarios.map((s) => {
                    const cell = c.cells.find((x) => x.scenario === s);
                    return (
                      <td key={s} className="tx-num">
                        <Cell cell={cell} />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {gap.length > 0 && (
        <Panel className="tx-gap">
          <SectionHeader
            title={`No scenario expects ${plural(gap.length, "component")}`}
            level={3}
            aside="a gap in the dataset, not in the harness"
          />
          <ul className="tx-gaplist">
            {gap.map((c) => (
              <li key={c.nodeId}>
                <button
                  type="button"
                  className="dz-link dz-textbtn tx-comp"
                  onClick={() => show().showNode(c.nodeId)}
                >
                  <KindDot kind={c.kind} /> {c.name}
                </button>
                <span className="tx-muted">
                  {kindLabel(c.kind)} · {vendorLabel(c.vendor)} ·{" "}
                  {c.outcome === "unexpected"
                    ? `fired in ${plural(c.unexpectedFired, "run")}`
                    : "never fired"}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {coverage.notRun.length > 0 && (
        <p className="tx-note">Not run yet: {coverage.notRun.join(", ")}</p>
      )}
    </section>
  );
}

function Cell({ cell }: { cell: Component["cells"][number] | undefined }) {
  if (!cell) return <span className="tx-muted">·</span>;
  if (cell.runs === 0)
    return (
      <span className="tx-muted" title="Expected, but the scenario did not run on this vendor">
        not run
      </span>
    );
  const tone = cell.expected
    ? cell.fired === cell.runs
      ? "ok"
      : "bad"
    : cell.fired > 0
      ? "info"
      : "none";
  const what = cell.expected ? "expected" : "not expected";
  return (
    <span
      className="tx-cell"
      data-tone={tone}
      title={`${what}; fired in ${cell.fired} of ${plural(cell.runs, "run")}`}
    >
      {cell.expected ? (cell.fired === cell.runs ? "✓ " : "▲ ") : ""}
      {cell.fired}/{cell.runs}
    </span>
  );
}

type Verdict = NonNullable<Tests["ablation"]>["arms"][number]["verdict"];

const VERDICT_TONE: Partial<Record<Verdict["kind"], string>> = { helps: "ok", harms: "bad" };

/** The numbers are those of `VERDICT` in the runner, which the page does not load. */
function verdictTitle({ kind, p, cases, runs, failed, onlyIn }: Verdict): string {
  const chance =
    p === null
      ? ""
      : `: chance alone gives such a difference in ${(p * 100).toFixed(p < 0.1 ? 1 : 0)}% of cases`;
  const where = onlyIn ? `, but only in ${onlyIn}: the other scenarios do not show it` : "";
  switch (kind) {
    case "helps":
      return `Worse without it${where}${chance}`;
    case "harms":
      return `Better without it${where}${chance}`;
    case "no-difference":
      return `No difference shown in these scenarios${chance}. A small one shows only in many runs`;
    case "not-used":
      return "The agent used it in none of the runs that asked for it: its description may not say when to use it";
    case "not-enough-data":
      return `${plural(cases, "scenario")} with ${plural(runs, "run")} of each${
        failed ? `, ${failed} of them failed in every run` : ""
      }: it takes 3 scenarios, and to say that there is no difference 5 runs of each and 3 that do not always fail`;
  }
}

function Ablation({ ablation }: { ablation: NonNullable<Tests["ablation"]> }) {
  return (
    <section aria-labelledby="tx-ablation" className="tx-section">
      <SectionHeader
        id="tx-ablation"
        title={<Term id="ablation" />}
        aside={`batch of ${shortDateTime(ablation.startedAt)}: mean score with and without`}
      />
      <div className="dz-wtable-wrap">
        <table className="dz-wtable tx-table">
          <caption className="sr-only">Mean score with each component and without it</caption>
          <thead>
            <tr>
              <th scope="col">Without</th>
              <th scope="col" className="tx-num">
                With
              </th>
              <th scope="col" className="tx-num">
                Without
              </th>
              <th scope="col" className="tx-num">
                Change
              </th>
              <th scope="col">Scenarios</th>
            </tr>
          </thead>
          <tbody>
            {ablation.arms.map((a) => {
              const delta = a.delta === null ? null : Math.round(a.delta * 100) / 100;
              return (
                <tr key={`${a.vendor} ${a.component}`}>
                  <th scope="row">
                    <div className="tx-name">{a.label}</div>
                    <div className="tx-sub">
                      {vendorLabel(a.vendor)}
                      {a.use && ` · used in ${a.use.used} of ${plural(a.use.runs, "run")}`}
                    </div>
                  </th>
                  <td className="tx-num">{score(a.with)}</td>
                  <td className="tx-num">{score(a.without)}</td>
                  <td className="tx-num">
                    {delta === null && a.verdict.kind !== "not-used" ? (
                      <span
                        className="tx-muted"
                        title={
                          a.scenarios.some((s) => s.useOnly)
                            ? "The scenarios only ask whether it was used: add a grader for the result"
                            : "No scenario was scored both ways"
                        }
                      >
                        not comparable
                      </span>
                    ) : (
                      <span
                        className="tx-sc"
                        data-tone={VERDICT_TONE[a.verdict.kind] ?? "none"}
                        title={verdictTitle(a.verdict)}
                      >
                        {delta !== null && `${delta > 0 ? "+" : ""}${delta.toFixed(2)} `}
                        {a.verdict.kind.replaceAll("-", " ")}
                        {a.verdict.onlyIn && " in one scenario"}
                      </span>
                    )}
                  </td>
                  <td>
                    {a.scenarios.map((s) => (
                      <div key={`${s.dataset}/${s.scenario}`} className="tx-sub">
                        {s.scenario}:{" "}
                        {s.useOnly
                          ? "no grader for the result"
                          : `${score(s.with)} → ${score(s.without)}`}
                      </div>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="tx-note">
        Whether a skill or agent was used is counted apart: without it the answer is known
        beforehand. A change that chance alone could give is no verdict; a small one shows only in
        many runs, so raise <code>--runs</code> or add scenarios.
      </p>
    </section>
  );
}

function Batches({ data }: { data: Tests }) {
  const { data: runs } = useRunBatch();
  const running = isActive(runs?.batch) ? runs?.batch?.batchId : undefined;
  if (data.batches.length === 0)
    return (
      <EmptyState
        title="No runs yet"
        hint="Run the scenarios above, or from a terminal; their results appear here."
      />
    );
  return (
    <section aria-labelledby="tx-batches" className="tx-section">
      <SectionHeader id="tx-batches" title="Batches" aside="newest first" />
      <ul className="tx-batches">
        {data.batches.map((b) => (
          <li key={b.batchId}>
            <span className="tx-when">{shortDateTime(b.startedAt)}</span>
            <span>{plural(b.runs, "run")}</span>
            <span title={b.unpriced ? `Cost: ${spentText(b)}` : undefined}>{spentShort(b)}</span>
            {b.batchId === running ? (
              <LevelTag level="info" word="running" />
            ) : (
              b.status === "partial" && (
                <span title={b.stopped}>
                  <LevelTag level="warn" word="partial" />
                </span>
              )
            )}
            {b.ablated && (
              <span className="tx-muted">ablation of {plural(b.ablated.length, "component")}</span>
            )}
            {b.models && <span className="tx-muted">on {b.models.join(", ")}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
