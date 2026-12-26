import type { HandOffHold, HandOffParams, StructureResult } from "@daedalyze/server/protocol";
import { visible } from "@daedalyze/server/visible";
import { useMutation } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { useRpc, useTransport } from "../api.ts";
import { kindLabel, vendorLabel } from "../labels.ts";
import { LevelTag } from "../ui/primitives.tsx";
import { type HandOffStart, useHandOff } from "./handOffState.ts";
import { VendorPicker } from "./VendorPicker.tsx";
import { ChangeView, onCtrlEnter, Problem, useChange, WriteDialog, WriteFoot } from "./writing.tsx";

/**
 * Has a skill, command or agent hand work to an agent, the same as `dz
 * handoff`: the server works out the step in each text and says what holds it
 * (`handoff/plan`), then the change is shown and written like any other.
 * Mounted once by the App; open it with `useHandOff.getState().open()`.
 */
export function HandOffDialog() {
  const start = useHandOff((s) => s.start);
  const close = useHandOff((s) => s.close);
  const [status, setStatus] = useState("");
  return (
    <WriteDialog open={start !== undefined} close={close} status={status}>
      {start && <HandOffBody start={start} onWritten={setStatus} />}
    </WriteDialog>
  );
}

/** Whether the vendor allows what the text asks for. */
export function Hold({ hold: { vendor, can, reason } }: { hold: HandOffHold }) {
  const tag = {
    yes: <LevelTag level="ok" word="allowed" />,
    no: <LevelTag level="error" word="not allowed" />,
    unknown: <LevelTag level="warn" word="not sure" />,
  }[can];
  return (
    <div>
      {tag} {vendorLabel(vendor)}: {visible(reason)}
    </div>
  );
}

/** The same component at every vendor, the agents they have, and the steps it has now. */
function around(structure: StructureResult | undefined, { from }: HandOffStart) {
  const ends = [
    ...(structure?.items ?? []).map((i) => ({ ...i, id: i.nodeId, end: `n${i.nodeId}` })),
    ...(structure?.agents ?? []).flatMap((a) =>
      a.agent !== null && a.nodeId && !a.ghost
        ? [{ vendor: a.vendor, kind: "agent", name: a.agent, id: a.nodeId, end: `a${a.key}` }]
        : [],
    ),
  ];
  const same = ends.filter(
    (e) =>
      e.kind === from.kind && e.name === from.name && /^[^:]*:[^:]*:(?:project|local):/.test(e.id),
  );
  const vendors = [...new Set(same.map((e) => e.vendor))];
  const agents = new Set(
    ends
      .filter((e) => e.kind === "agent" && vendors.includes(e.vendor))
      .filter((e) => from.kind !== "agent" || e.name !== from.name)
      .map((e) => e.name),
  );
  const own = ends.find((e) => e.id === from.id)?.end;
  const steps = (structure?.links ?? []).flatMap((l) => {
    const source = "agent" in l.from ? `a${l.from.agent}` : `n${l.from.node}`;
    if (source !== own || !l.asked?.step || !("agent" in l.to)) return [];
    const { agent: key } = l.to;
    const name = structure?.agents.find((a) => a.key === key)?.agent;
    return name ? [{ name, number: l.asked.step.number }] : [];
  });
  return {
    vendors,
    agents: [...agents].sort(),
    steps: steps.sort((a, b) => a.number - b.number),
  };
}

const STAYS = "=";
const LAST = "";

function HandOffBody({
  start,
  onWritten,
}: {
  start: HandOffStart;
  onWritten: (status: string) => void;
}) {
  const { from, step, remove } = start;
  const transport = useTransport();
  const close = useHandOff((s) => s.close);
  const { vendors: all, agents, steps } = around(useRpc("structure/get").data, start);
  const [picked, setPicked] = useState<readonly string[]>();
  const [chosen, setChosen] = useState(step?.to);
  const [task, setTask] = useState(step?.task ?? "");
  const [place, setPlace] = useState(step ? STAYS : LAST);
  const handed = steps.map((s) => s.name);
  // First one that gets no work yet.
  const to = chosen ?? agents.find((a) => !handed.includes(a)) ?? agents[0] ?? "";
  const others = steps.filter((s) => s.name !== to);

  const params: HandOffParams = {
    from: from.id,
    to,
    ...(picked ? { vendors: [...picked] } : {}),
    ...(remove
      ? { remove }
      : {
          ...(step || task.trim() ? { task: task.trim() } : {}),
          ...(place === STAYS ? {} : { before: place === LAST ? null : place }),
        }),
  };
  const complete = to !== "" && picked?.length !== 0;
  // Asked for by the user, not a query: after writing, the same question has another answer.
  const plan = useMutation({
    mutationFn: (asked: HandOffParams) => transport.request("handoff/plan", asked),
  });
  const { mutate } = plan;
  const first = useRef(remove ? params : undefined);
  useEffect(() => {
    if (first.current) mutate(first.current);
  }, [mutate]);
  const dirty =
    plan.variables === undefined || JSON.stringify(plan.variables) !== JSON.stringify(params);
  const planned = plan.data && "patch" in plan.data ? plan.data : undefined;
  const refused = plan.data && "refused" in plan.data ? plan.data.refused : undefined;
  const change = useChange({
    change: { ops: planned?.patch.ops ?? [] },
    ready: planned !== undefined,
    onWritten: (files) => {
      onWritten(`Written: ${files.join(", ")}`);
      close();
    },
  });
  const { shown, write, writable } = change;
  const show = () => {
    if (!complete) return;
    write.reset();
    mutate(params);
  };
  const answer = useRef<HTMLDivElement>(null);
  const settled = shown?.id ?? plan.error ?? refused;
  useEffect(() => {
    if (settled) answer.current?.scrollIntoView?.({ block: "start" });
  }, [settled]);
  const submit = () => {
    if (dirty) show();
    else if (writable && shown) write.mutate(shown.id);
  };
  const who = `${kindLabel(from.kind).toLowerCase()} ${visible(from.name)}`;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div className="dz-fixin" onKeyDown={onCtrlEnter(submit)}>
      <header className="dz-fixhead">
        <Dialog.Title>
          {remove
            ? `Take the step for ${visible(to)} away`
            : step
              ? `Change the step for ${visible(to)}`
              : `Hand work on from ${who}`}
        </Dialog.Title>
        <p>
          {remove
            ? `The ${who} no longer asks for it.`
            : `It becomes a step in the text of the ${who}.`}{" "}
          Nothing is written before you have seen the change.
        </p>
      </header>
      <section
        className="dz-fixscroll"
        aria-label="The step"
        data-autofocus={remove || agents.length === 0 ? "" : undefined}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard
        tabIndex={0}
      >
        {agents.length === 0 ? (
          <Problem level="warn">
            There is no agent to hand work to. Add one first, with “Add agent”.
          </Problem>
        ) : (
          <form
            className="dz-newform"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty) show();
            }}
          >
            {!step && (
              <label>
                Agent
                <select data-autofocus="" value={to} onChange={(e) => setChosen(e.target.value)}>
                  {agents.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            )}
            {!remove && (
              <>
                <label data-wide="">
                  What it is to do (optional)
                  <input
                    data-autofocus={step ? "" : undefined}
                    value={task}
                    autoComplete="off"
                    onChange={(e) => setTask(e.target.value)}
                  />
                </label>
                {others.length > 0 && (
                  <label>
                    Place
                    <select value={place} onChange={(e) => setPlace(e.target.value)}>
                      {step && <option value={STAYS}>Where it is</option>}
                      <option value={LAST}>Last</option>
                      {others.map(({ name }) => (
                        <option key={name} value={name}>
                          Before {name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}
            {all.length > 1 && (
              <VendorPicker
                creates={all.map((vendor) => ({ vendor, here: true }))}
                vendors={picked ?? all}
                onPick={setPicked}
              />
            )}
            {(!remove || all.length > 1) && (
              <button
                type="submit"
                className="dz-btn dz-motion dz-secondary"
                disabled={!dirty || !complete || plan.isPending}
              >
                Show the change
              </button>
            )}
          </form>
        )}
        <div aria-live="polite" ref={answer}>
          {plan.error && <Problem>{plan.error.message}</Problem>}
          {refused?.map(({ vendor, reason }) => (
            <Problem key={`${vendor}${reason}`}>
              {vendor && `${vendorLabel(vendor)}: `}
              {visible(reason)}
            </Problem>
          ))}
          {planned?.notes.map((n) => (
            <p key={`${n.vendor}${n.text}`} className="dz-fixnote">
              {vendorLabel(n.vendor)} {visible(n.text)}.
            </p>
          ))}
        </div>
        {planned && planned.holds.length > 0 && (
          <ul className="dz-fixfacts" aria-label="What holds it">
            <li>
              <LevelTag level="info" word="only asked for" /> The text asks for it. The model can
              leave it out, and nothing stops it.
            </li>
            {planned.holds.map((hold) => (
              <li key={hold.vendor}>
                <Hold hold={hold} />
              </li>
            ))}
          </ul>
        )}
        <ChangeView change={change} />
      </section>
      <WriteFoot change={change} dirty={dirty} close={close} />
    </div>
  );
}
