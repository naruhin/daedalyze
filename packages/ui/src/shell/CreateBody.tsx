import type { NewComponent } from "@daedalyze/server/protocol";
import { useMutation } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useRpc, useTransport } from "../api.ts";
import { vendorLabel } from "../labels.ts";
import { useUi } from "../store.ts";
import { useNew } from "./newState.ts";
import { ChangeView, onCtrlEnter, Problem, useChange, WriteFoot } from "./writing.tsx";

/** For whom: those the user picked, or else those the repository has files for, as the server finds them. */
export function useVendors() {
  const creates = useRpc("initialize").data?.creates ?? [];
  const [picked, onPick] = useState<readonly string[]>();
  const vendors = picked ?? creates.filter((c) => c.here).map((c) => c.vendor);
  /** For the component: absent unless the user picked. */
  const named = picked ? { vendors: [...picked] } : {};
  return { creates, vendors, onPick, named };
}

/**
 * The part every form for a new component shares: it asks for whom the component
 * is, shows what it does and what files it needs, and writes them. The fields
 * are the caller's.
 */
export function CreateBody({
  component,
  complete,
  onWritten,
  children,
}: {
  component: NewComponent;
  /** Nothing that is needed is missing. */
  complete: boolean;
  onWritten: (status: string) => void;
  children: ReactNode;
}) {
  const transport = useTransport();
  const close = useNew((s) => s.close);
  const onMade = useNew((s) => s.start?.onMade) ?? useUi.getState().showNode;
  const { kind } = component;
  // Asked for by the user, not a query: after writing, the same question has another answer.
  const plan = useMutation({
    mutationFn: (asked: NewComponent) => transport.request("create/plan", asked),
  });
  const dirty =
    plan.variables === undefined || JSON.stringify(plan.variables) !== JSON.stringify(component);
  const planned = plan.data && "patch" in plan.data ? plan.data : undefined;
  const refused = plan.data && "refused" in plan.data ? plan.data : undefined;
  const change = useChange({
    change: { ops: planned?.patch.ops ?? [] },
    ready: planned !== undefined,
    onWritten: (files, shown) => {
      onWritten(`Written: ${files.join(", ")}`);
      const made = shown?.components.added.find((c) => c.kind === kind);
      close();
      if (made) onMade(made.id);
    },
  });
  const { shown, write, writable } = change;
  const show = () => {
    if (!complete) return;
    write.reset();
    plan.mutate(component);
  };
  // The files are below the form, often out of sight.
  const answer = useRef<HTMLDivElement>(null);
  const settled = change.shown?.id ?? plan.error ?? refused;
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
        <Dialog.Title>New component</Dialog.Title>
        <p>Nothing is written before you have seen the files.</p>
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard */}
      <section className="dz-fixscroll" aria-label="New component" tabIndex={0}>
        <form
          className="dz-newform"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) show();
          }}
        >
          {children}
          <button
            type="submit"
            className="dz-btn dz-motion dz-secondary"
            disabled={!dirty || !complete || plan.isPending}
          >
            Show the files
          </button>
        </form>
        <div aria-live="polite" ref={answer}>
          {plan.error && <Problem>{plan.error.message}</Problem>}
          {refused?.refused.map(({ vendor, reason }) => (
            <Problem key={`${vendor}${reason}`}>
              {vendor && `${vendorLabel(vendor)}: `}
              {reason}
            </Problem>
          ))}
          {refused && refused.accepted.length > 0 && kind !== "instruction" && (
            <p className="dz-fixnote">
              Possible for {refused.accepted.map(vendorLabel).join(" or ")} alone: choose it under
              “For”.
            </p>
          )}
          {planned?.notes.map((n) => (
            <p key={n.vendor} className="dz-fixnote">
              {vendorLabel(n.vendor)} {n.text}.
            </p>
          ))}
          {planned?.starter && (
            <p className="dz-fixnote">The text is a start: fill in its TODO lines after writing.</p>
          )}
        </div>
        <ChangeView change={change} />
      </section>
      <WriteFoot change={change} dirty={dirty} close={close} />
    </div>
  );
}
