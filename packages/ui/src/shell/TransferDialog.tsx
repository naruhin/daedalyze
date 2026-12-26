import { visible } from "@daedalyze/server/visible";
import { useMutation } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { useTransport } from "../api.ts";
import { vendorLabel } from "../labels.ts";
import { LevelTag } from "../ui/primitives.tsx";
import { type TransferStart, useTransfer } from "./transferState.ts";
import { ChangeView, onCtrlEnter, Problem, useChange, WriteDialog, WriteFoot } from "./writing.tsx";

/**
 * Carries a component over to another vendor, the same as `dz transfer`: the
 * server works out the change and what is lost (`transfer/plan`), then it is
 * shown and written like any other change. Mounted once by the App; open it
 * with `useTransfer.getState().open()`.
 */
export function TransferDialog() {
  const start = useTransfer((s) => s.start);
  const close = useTransfer((s) => s.close);
  const [status, setStatus] = useState("");
  return (
    <WriteDialog open={start !== undefined} close={close} status={status}>
      {start && (
        <TransferBody key={`${start.id}>${start.to}`} start={start} onWritten={setStatus} />
      )}
    </WriteDialog>
  );
}

function TransferBody({
  start,
  onWritten,
}: {
  start: TransferStart;
  onWritten: (status: string) => void;
}) {
  const { id, name, from, to } = start;
  const transport = useTransport();
  const close = useTransfer((s) => s.close);
  const [description, setDescription] = useState("");
  // Asked for once, not a query: after writing, the same question has another answer.
  const plan = useMutation({
    mutationFn: (when: string) =>
      transport.request("transfer/plan", { id, to, ...(when ? { description: when } : {}) }),
  });
  const { mutate } = plan;
  useEffect(() => mutate(""), [mutate]);

  const planned = plan.data && "patch" in plan.data ? plan.data : undefined;
  const refused = plan.data && "refused" in plan.data ? plan.data : undefined;
  const wanted = description.trim();
  const asks = refused?.needs === "description" || plan.variables;
  const dirty = Boolean(asks) && plan.variables !== wanted;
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
    if (!wanted) return;
    write.reset();
    mutate(wanted);
  };
  const submit = () => {
    if (dirty) show();
    else if (writable && shown) write.mutate(shown.id);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div className="dz-fixin" onKeyDown={onCtrlEnter(submit)}>
      <header className="dz-fixhead">
        <Dialog.Title>
          Copy {visible(name)} to {vendorLabel(to)}
        </Dialog.Title>
        <p>
          {planned?.replaces
            ? `${vendorLabel(to)} has a counterpart, which gets the text of ${vendorLabel(from)}.`
            : `The one of ${vendorLabel(from)} stays as it is.`}{" "}
          Nothing is written before you have seen the change.
        </p>
      </header>
      <section
        className="dz-fixscroll"
        aria-label="The change"
        data-autofocus=""
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard
        tabIndex={0}
      >
        <div aria-live="polite">
          {plan.isPending && <p className="dz-fixnote">Working out what goes where…</p>}
          {plan.error && <Problem>{plan.error.message}</Problem>}
          {refused && <Problem>{visible(refused.refused)}</Problem>}
          {planned?.notes.map((note) => (
            <p key={note} className="dz-fixnote">
              {visible(note)}
            </p>
          ))}
          {planned && planned.losses.length === 0 && (
            <p className="dz-fixnote">
              <LevelTag level="ok" /> Nothing is lost
              {planned.same ? ", and both are the same afterwards." : "."}
            </p>
          )}
        </div>
        {planned && planned.losses.length > 0 && (
          <ul className="dz-fixfacts" aria-label="Lost on the way">
            {planned.losses.map((l) => (
              <li key={`${l.what}${l.reason}`}>
                <LevelTag level="warn" /> <b>{visible(l.what)}</b>: {visible(l.reason)}
              </li>
            ))}
          </ul>
        )}
        {asks && (
          <form
            className="dz-newform"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty) show();
            }}
          >
            <label data-wide="">
              When to use it
              <input
                value={description}
                autoComplete="off"
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <button
              type="submit"
              className="dz-btn dz-motion dz-secondary"
              disabled={!dirty || !wanted || plan.isPending}
            >
              Show the files
            </button>
          </form>
        )}
        <ChangeView change={change} />
      </section>
      <WriteFoot change={change} dirty={dirty} close={close} />
    </div>
  );
}
