import { ErrorCodes, type RunParams, type RunPlan } from "@daedalyze/server/protocol";
import { visible } from "@daedalyze/server/visible";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { keyOf, useTransport } from "../../api.ts";
import { Button } from "../../components.tsx";
import { plural } from "../../format.ts";
import { vendorLabel } from "../../labels.ts";
import { VendorPicker } from "../../shell/VendorPicker.tsx";
import { Problem, WriteDialog } from "../../shell/writing.tsx";
import { inEditor, RpcError } from "../../transport.ts";
import { dollars } from "./RunPanel.tsx";
import { useRuns } from "./runState.ts";

/**
 * Starts scenarios, the same as `dz run`: first the plan with the estimate and
 * the limit (`runs/plan`), then the start of exactly that plan by its id.
 */
export function RunDialog() {
  const asked = useRuns((s) => s.asked);
  const close = useRuns((s) => s.close);
  const [status, setStatus] = useState("");
  return (
    <WriteDialog open={asked !== undefined} close={close} status={status}>
      {asked && <Body scenarios={asked} onStarted={() => setStatus("The runs have started")} />}
    </WriteDialog>
  );
}

const WAIT_MS = 300;
const MAX_RUNS = 50;

/** The value once it has not changed for a moment: every plan asks Docker. */
function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), WAIT_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

function Body({ scenarios, onStarted }: { scenarios: string[]; onStarted: () => void }) {
  const transport = useTransport();
  const client = useQueryClient();
  const close = useRuns((s) => s.close);
  const [runs, setRuns] = useState("");
  const [limit, setLimit] = useState("1");
  const [picked, setPicked] = useState<readonly string[]>();
  // Kept while a new plan is made: without it the picker would come and go.
  const [vendors, setVendors] = useState<readonly string[]>([]);

  const count = Number(runs);
  const maxCostUsd = Number(limit.replace(",", "."));
  const wrong =
    runs.trim() !== "" && !(Number.isInteger(count) && count >= 1 && count <= MAX_RUNS)
      ? `Runs of each scenario: a whole number from 1 to ${MAX_RUNS}, or nothing.`
      : !(maxCostUsd > 0 && maxCostUsd <= 10_000)
        ? "The limit has to be more than 0 dollars."
        : picked?.length === 0
          ? "Choose a vendor."
          : undefined;
  const params: RunParams = {
    scenarios,
    maxCostUsd,
    ...(runs.trim() !== "" ? { runs: count } : {}),
    ...(picked ? { vendors: [...picked] } : {}),
  };
  const now = JSON.stringify(params);
  const settled = useSettled(now);
  const plan = useQuery({
    queryKey: ["runs/plan", settled],
    queryFn: ({ signal }) =>
      transport.request("runs/plan", JSON.parse(settled) as RunParams, signal),
    enabled: wrong === undefined && settled === now,
    // The history, Docker and the files may all be other ones the next time.
    staleTime: 0,
    gcTime: 0,
  });
  const known = plan.data?.vendors.join(" ");
  useEffect(() => {
    if (known) setVendors(known.split(" "));
  }, [known]);
  const start = useMutation({
    mutationFn: (id: string) => transport.request("runs/start", { ...params, id }),
    onSuccess: (batch) => {
      client.setQueryData(keyOf("runs/state"), { batch });
      onStarted();
      close();
    },
    onError: (error) => {
      if (error instanceof RpcError && error.code === ErrorCodes.Stale) void plan.refetch();
    },
  });
  const shown = wrong === undefined && settled === now && !plan.isFetching ? plan.data : undefined;
  const ready =
    shown !== undefined && shown.blocked.length === 0 && shown.missingKeys.length === 0
      ? shown
      : undefined;

  return (
    <div className="dz-fixin">
      <header className="dz-fixhead">
        <Dialog.Title>
          Run{" "}
          {scenarios.length === 1 ? visible(scenarios[0] ?? "") : `${scenarios.length} scenarios`}
        </Dialog.Title>
        <p>Runs call a model and cost money. Nothing starts before you press Start.</p>
      </header>
      <section
        className="dz-fixscroll"
        aria-label="The plan"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard
        tabIndex={0}
      >
        <form className="dz-newform" onSubmit={(e) => e.preventDefault()}>
          <label>
            Cost limit in dollars
            <input
              data-autofocus=""
              inputMode="decimal"
              autoComplete="off"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
          </label>
          <label>
            Runs of each scenario
            <input
              inputMode="numeric"
              autoComplete="off"
              placeholder="as the scenario says"
              value={runs}
              onChange={(e) => setRuns(e.target.value)}
            />
          </label>
          {vendors.length > 1 && (
            <VendorPicker
              creates={vendors.map((vendor) => ({ vendor, here: true }))}
              vendors={picked ?? vendors}
              onPick={setPicked}
            />
          )}
        </form>
        <div aria-live="polite">
          {wrong ? (
            <Problem>{wrong}</Problem>
          ) : plan.error && !plan.isFetching ? (
            <Problem>{plan.error.message}</Problem>
          ) : shown ? (
            <Plan plan={shown} />
          ) : (
            <p className="dz-fixnote">Making the plan…</p>
          )}
          {start.error && <Problem>{start.error.message}</Problem>}
        </div>
      </section>
      <footer className="dz-fixfoot">
        <Button kind="secondary" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={!ready || start.isPending}
          onClick={() => ready && start.mutate(ready.id)}
        >
          {start.isPending
            ? "Starting…"
            : ready
              ? `Start ${plural(ready.runs, "run")}, limit ${dollars(ready.maxCostUsd)}`
              : "Start"}
        </Button>
      </footer>
    </div>
  );
}

function estimateText({ estimate, runs }: RunPlan): string {
  if (estimate.expected === null)
    return estimate.unknown === runs
      ? "unknown, there are no past runs to go by"
      : `unknown, there are no past runs to go by for ${estimate.unknown} of ${runs}`;
  const guessed = [
    ...(estimate.fromVendorAverage
      ? [`${plural(estimate.fromVendorAverage, "run")} by the average of the vendor`]
      : []),
    ...(estimate.fromOtherModels
      ? [`${plural(estimate.fromOtherModels, "run")} by runs on other models`]
      : []),
  ];
  return `about ${dollars(estimate.expected)}, going by past runs${guessed.length > 0 ? ` (${guessed.join(", ")})` : ""}`;
}

function Plan({ plan }: { plan: RunPlan }) {
  const { host } = useTransport();
  const { judge } = plan;
  const graders = judge
    ? [
        ...(judge.graders > 0 ? [plural(judge.graders, "grader")] : []),
        ...(judge.ruleChecks > 0 ? [plural(judge.ruleChecks, "rule check")] : []),
      ].join(" and ")
    : "";
  return (
    <>
      {plan.blocked.map((why) => (
        <Problem key={why}>It cannot start: {visible(why)}.</Problem>
      ))}
      {plan.missingKeys.map(({ vendor, variables, help }) => (
        <Problem key={vendor}>
          {vendorLabel(vendor)} has no key. Set{" "}
          {variables.map((name, i) => (
            <span key={name}>
              {i > 0 && " or "}
              <code>{name}</code>
            </span>
          ))}{" "}
          {inEditor(host)
            ? "in the environment of your user account and restart the IDE."
            : "in the terminal where the server runs: stop it with Ctrl+C, set the variable and start it again."}{" "}
          {help}
        </Problem>
      ))}
      {plan.warnings.map((why) => (
        <Problem key={why} level="warn">
          {visible(why)}.
        </Problem>
      ))}
      <dl className="tx-plan">
        <div>
          <dt>Runs</dt>
          <dd>
            {plan.runs}
            <ul>
              {plan.scenarios.map((s) => (
                <li key={`${s.dataset}/${s.scenario} ${s.vendor}`}>
                  {s.dataset === "default" ? s.scenario : `${s.dataset}/${s.scenario}`} on{" "}
                  {vendorLabel(s.vendor)}
                  {s.model && ` (${s.model})`}: {plural(s.runs, "run")}
                </li>
              ))}
              {plan.skipped.map((s) => (
                <li key={`${s.scenario} ${s.vendor} skipped`}>
                  {s.scenario} not on {vendorLabel(s.vendor)}: {s.reason}
                </li>
              ))}
            </ul>
          </dd>
        </div>
        <div>
          <dt>Estimate</dt>
          <dd>
            {estimateText(plan)}
            {plan.estimate.ceiling !== null &&
              `. The limits of the scenarios allow ${dollars(plan.estimate.ceiling)} at most.`}
          </dd>
        </div>
        <div>
          <dt>Limit</dt>
          <dd>{dollars(plan.maxCostUsd)}. Once it is spent, no other run starts.</dd>
        </div>
        {judge && (
          <div>
            <dt>Judge</dt>
            <dd>
              {graders} asked of {judge.model}, through the <code>{judge.command}</code> CLI on this
              machine with your login. It counts toward the limit.
            </dd>
          </div>
        )}
        <div>
          <dt>Where</dt>
          <dd>
            In Docker, each run in a copy of the repository. There the agent carries out commands
            and the hooks of the harness run; the network is closed but for the vendor.
            {plan.buildsImage && " The sandbox is built first, which takes a few minutes."}
          </dd>
        </div>
      </dl>
      {plan.notes.map((note) => (
        <p key={note} className="dz-fixnote">
          {visible(note)}
        </p>
      ))}
    </>
  );
}
