/**
 * "Getting started" on Context: what is left to set up once the sessions are
 * in, as one line with the next step; the others unfold. Each step is judged by
 * the data, not by a click, so a step done in the config or by a fix is ticked
 * by itself; the list goes once nothing is left.
 * It can be hidden, and comes back from the help menu.
 */
import { useId, useState } from "react";
import { useRpc } from "../../api.ts";
import { plural } from "../../format.ts";
import { useHelp } from "../../help.ts";
import { useAgents, useQueueRows } from "../../shell/data.ts";
import { openQueue } from "../../shell/Frame.tsx";
import { rescueFocus } from "../../shell/focus.ts";
import { GUIDE_ID } from "../../shell/Help.tsx";
import { countToFix } from "../../shell/queueModel.ts";
import { useUi } from "../../store.ts";
import { Button } from "../../ui/index.ts";
import { limitOf } from "./model.ts";
import { openLimit } from "./state.ts";

export interface GuideStep {
  id: "queue" | "limit" | "vendors";
  done: boolean;
  title: string;
  why: string;
  action: string;
  run(): void;
}

/** The steps, once everything they are judged by has been read. */
function useGuideSteps(): GuideStep[] | undefined {
  const queue = useQueueRows();
  const { agents, isPending } = useAgents();
  const drift = useRpc("drift/get");
  const showScreen = useUi((s) => s.showScreen);
  if (queue.isPending || isPending || drift.isPending) return undefined;
  const { toFix } = countToFix(queue.rows);
  const diverged = (drift.data?.items ?? []).filter((i) => i.status === "diverged").length;
  return [
    {
      id: "limit",
      done: agents.some((a) => limitOf(a.threshold)),
      title: "Set a token limit",
      why: "Get a warning when the context at start grows, here and in CI.",
      action: "Show the setting",
      run: openLimit,
    },
    {
      id: "queue",
      done: toFix === 0,
      title: "Clear the fix queue",
      why: toFix === 0 ? "Nothing to fix." : `${toFix} to fix, most important first.`,
      action: "Open the fix queue",
      run: openQueue,
    },
    ...((drift.data?.vendors.length ?? 0) > 1
      ? [
          {
            id: "vendors" as const,
            done: diverged === 0,
            title: "Bring the vendors in line",
            why:
              diverged === 0
                ? "The components they share say the same."
                : `${plural(diverged, "shared component differs", "shared components differ")}.`,
            action: "Compare the vendors",
            run: () => showScreen("vendors"),
          },
        ]
      : []),
  ];
}

export function Guide() {
  const shown = useUi((s) => s.guide);
  const setGuide = useUi((s) => s.setGuide);
  const sessions = useRpc("sessions/list", { limit: 1 });
  const steps = useGuideSteps();
  const asked = useHelp((s) => s.asked);
  const [open, setOpen] = useState(false);
  const listId = useId();
  // Before the import there is one step, and "What matters now" names it.
  if (!shown || !steps || !sessions.data?.total) return null;
  const next = steps.find((s) => !s.done);
  if (!next && !asked) return null;
  return (
    <section aria-label="Getting started" id={GUIDE_ID} tabIndex={-1} className="ld-guide">
      <div className="ld-guide-row">
        <span className="ld-guide-text">
          <b>Getting started</b>{" "}
          <span className="ld-dim">
            {steps.filter((s) => s.done).length} of {steps.length} done
          </span>
          {!open && next && (
            <>
              {" · "}Next: {next.title.charAt(0).toLowerCase() + next.title.slice(1)}. {next.why}
            </>
          )}
        </span>
        {!open && next && (
          <Button kind="secondary" size="sm" onClick={next.run}>
            {next.action}
          </Button>
        )}
        <Button
          kind="text"
          size="sm"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(!open)}
        >
          {open ? "Fold" : "All steps"}
        </Button>
        <Button
          kind="text"
          size="sm"
          title="The help menu brings it back"
          onClick={() => {
            setGuide(false);
            useHelp.setState({ asked: false });
            rescueFocus();
          }}
        >
          Hide
        </Button>
      </div>
      {open && (
        <ol id={listId} className="ld-steps">
          {steps.map((step) => (
            <li key={step.id} className="ld-step" data-done={step.done ? "" : undefined}>
              <span className="ld-step-box" aria-hidden="true">
                {step.done ? "✓" : ""}
              </span>
              <span>
                <b>{step.title}</b>
                {step.done && <span className="sr-only"> (done)</span>} <span>{step.why}</span>
              </span>
              {!step.done && (
                <Button kind="secondary" size="sm" onClick={step.run}>
                  {step.action}
                </Button>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
