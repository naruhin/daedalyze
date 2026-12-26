import type { BlueprintInfo, InitParams } from "@daedalyze/server/protocol";
import { visible } from "@daedalyze/server/visible";
import { useMutation } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { useRpc, useTransport } from "../api.ts";
import { vendorLabel } from "../labels.ts";
import { useUi } from "../store.ts";
import { LevelTag } from "../ui/primitives.tsx";
import { useNew } from "./newState.ts";
import { VendorPicker } from "./VendorPicker.tsx";
import { ChangeView, onCtrlEnter, Problem, useChange, WriteFoot } from "./writing.tsx";

const TITLE: Record<string, string> = {
  chain: "Plan, build, review",
  evaluator: "Do and check",
};

/**
 * The form for a workflow of several agents, the same as `dz init --blueprint`:
 * the server says what it is made of and what it cannot promise (`init/plan`),
 * then the files are shown and written like any other change.
 */
export function WorkflowBody({
  kindPicker,
  onWritten,
}: {
  kindPicker: ReactNode;
  onWritten: (status: string) => void;
}) {
  const transport = useTransport();
  const close = useNew((s) => s.close);
  const onMade = useNew((s) => s.start?.onMade) ?? useUi.getState().showNode;
  const init = useRpc("initialize").data;
  const creates = init?.creates ?? [];
  const blueprints = init?.blueprints ?? [];
  const [name, setName] = useState<BlueprintInfo["name"]>();
  const [picked, setPicked] = useState<readonly string[]>();
  const blueprint = blueprints.find((b) => b.name === name) ?? blueprints[0];
  const vendors = picked ?? creates.filter((c) => c.here).map((c) => c.vendor);
  const asked: InitParams | undefined =
    blueprint && vendors.length > 0
      ? { blueprint: blueprint.name, vendors: [...vendors] }
      : undefined;

  // Asked for by the user, not a query: after writing, the same question has another answer.
  const plan = useMutation({
    mutationFn: (params: InitParams) => transport.request("init/plan", params),
  });
  const dirty =
    plan.variables === undefined || JSON.stringify(plan.variables) !== JSON.stringify(asked);
  const planned = plan.data && !("refused" in plan.data) ? plan.data : undefined;
  const refused = plan.data && "refused" in plan.data ? plan.data.refused : [];
  const change = useChange({
    change: plan.variables ? { init: plan.variables } : { ops: [] },
    ready: planned !== undefined,
    onWritten: (files, shown) => {
      onWritten(`Written: ${files.join(", ")}`);
      const made = shown?.components.added.find((c) => c.kind === "skill");
      close();
      if (made) onMade(made.id);
    },
  });
  const { shown, write, writable } = change;
  const show = () => {
    if (!asked) return;
    write.reset();
    plan.mutate(asked);
  };
  const answer = useRef<HTMLDivElement>(null);
  const settled = shown?.id ?? plan.error ?? (refused.length > 0 ? refused : undefined);
  useEffect(() => {
    if (settled) answer.current?.scrollIntoView?.({ block: "start" });
  }, [settled]);
  const submit = () => {
    if (dirty) show();
    else if (writable && shown) write.mutate(shown.id);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div className="dz-fixin" onKeyDown={onCtrlEnter(submit)}>
      <header className="dz-fixhead">
        <Dialog.Title>New workflow</Dialog.Title>
        <p>Nothing is written before you have seen the files.</p>
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard */}
      <section className="dz-fixscroll" aria-label="New workflow" tabIndex={0}>
        <form
          className="dz-newform"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) show();
          }}
        >
          {kindPicker}
          <fieldset className="dz-flows">
            <legend>Workflow</legend>
            {blueprints.map((b) => (
              <label key={b.name} className="dz-flow">
                <input
                  type="radio"
                  name="blueprint"
                  data-autofocus={b === blueprint ? "" : undefined}
                  checked={b === blueprint}
                  onChange={() => setName(b.name)}
                />
                <span>
                  <b>{TITLE[b.name] ?? b.name}</b>
                  <Steps blueprint={b} />
                </span>
              </label>
            ))}
          </fieldset>
          {blueprint && (
            <small>
              Several agents share one task. You start it with the skill{" "}
              <code>{blueprint.skill}</code>, which hands the work to the agents. Test scenarios
              come with it.
            </small>
          )}
          <VendorPicker creates={creates} vendors={vendors} onPick={setPicked} />
          <button
            type="submit"
            className="dz-btn dz-motion dz-secondary"
            disabled={!dirty || !asked || plan.isPending}
          >
            Show the files
          </button>
        </form>
        <div aria-live="polite" ref={answer}>
          {plan.isPending && <p className="dz-fixnote">Working out the files…</p>}
          {plan.error && <Problem>{plan.error.message}</Problem>}
          {refused.map(({ vendor, reason }) => (
            <Problem key={`${vendor}${reason}`}>
              {vendor && `${vendorLabel(vendor)}: `}
              {visible(reason)}
            </Problem>
          ))}
          {planned?.notes.map((note) => (
            <p key={note} className="dz-fixnote">
              {visible(note)}
            </p>
          ))}
        </div>
        {planned && (
          <ul className="dz-fixfacts" aria-label="What to know">
            {planned.held.map((line) => (
              <li key={line}>
                <LevelTag level="ok" word="ensured" />{" "}
                {visible(line.replace(/^[^:]+/, vendorLabel))}
              </li>
            ))}
            {planned.losses.map((l) => (
              <li key={`${l.vendor}${l.what}`}>
                <LevelTag level="warn" /> {vendorLabel(l.vendor)}, {visible(l.what)}:{" "}
                {visible(l.reason)}
              </li>
            ))}
            {planned.asked.map((line) => (
              <li key={line}>
                <LevelTag level="info" word="only asked for" /> {visible(line)}
              </li>
            ))}
          </ul>
        )}
        {planned && planned.asked.length > 0 && (
          <p className="dz-fixnote">
            “Only asked for” stands in the texts: the model can leave it out, and nothing stops it.
          </p>
        )}
        <ChangeView change={change} />
        {planned?.dataset && shown && shown.files.length > 0 && (
          <p className="dz-fixnote">
            To test it after writing: <code>dz run --dataset {planned.dataset} --dry-run</code>{" "}
            shows what a test does and costs.
          </p>
        )}
      </section>
      <WriteFoot change={change} dirty={dirty} close={close} />
    </div>
  );
}

/** Who works, in which order, and who only reads. */
function Steps({ blueprint: { agents, order } }: { blueprint: BlueprintInfo }) {
  return (
    <span className="dz-flow-steps">
      {agents.map((a, i) => (
        <Fragment key={a.name}>
          {i > 0 && (
            <>
              <span aria-hidden="true">{order === "loop" ? "⇄" : "→"}</span>
              <span className="sr-only">{order === "loop" ? "in turns with" : "then"}</span>
            </>
          )}
          <span className="dz-flow-step">
            {a.name}
            {a.readOnly && <i>reads only</i>}
          </span>
        </Fragment>
      ))}
    </span>
  );
}
