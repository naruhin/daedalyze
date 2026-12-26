import type { Finding } from "@daedalyze/server/protocol";
import { Dialog } from "radix-ui";
import { useId, useState } from "react";
import { useUi } from "../store.ts";
import { fixesOf, useFix } from "./fixState.ts";
import type { QueueRow } from "./queueModel.ts";
import { ChangeView, onCtrlEnter, useChange, WriteDialog, WriteFoot } from "./writing.tsx";

type Fix = NonNullable<Finding["fixes"]>[number];

/** The operations of a fix, with what the user typed in their place. */
const opsOf = (fix: Fix, typed: string): Fix["patch"]["ops"] =>
  fix.patch.ops.map((op, i) =>
    i === fix.input?.op && op.op === "setField" ? { ...op, value: typed } : op,
  );

/**
 * The preview of a fix: what changes in the files and what follows from it
 * (`writing.tsx`). Mounted once by the App; open it with
 * `useFix.getState().open(row)`.
 *
 * Keys: Ctrl+Enter writes (or shows the change of what was typed), Esc
 * closes. The focus starts away from Write, so that a stray Enter writes nothing.
 */
export function FixDialog() {
  const row = useFix((s) => s.row);
  const close = useFix((s) => s.close);
  const [status, setStatus] = useState("");
  return (
    <WriteDialog open={row !== undefined} close={close} status={status}>
      {row && <FixBody key={row.id} row={row} onWritten={setStatus} />}
    </WriteDialog>
  );
}

function FixBody({ row, onWritten }: { row: QueueRow; onWritten: (status: string) => void }) {
  const close = useFix((s) => s.close);
  const fixes = fixesOf(row);
  const [chosen, setChosen] = useState(0);
  const [text, setText] = useState("");
  /** The text the preview was made of. */
  const [typed, setTyped] = useState("");
  const group = useId();
  const fix = fixes[chosen];
  const change = useChange({
    change: { ops: fix ? opsOf(fix, typed) : [] },
    ready: fix !== undefined && (!fix.input || typed !== ""),
    onWritten: (files, shown) => {
      onWritten(`Written: ${files.join(", ")}`);
      const ui = useUi.getState();
      const gone = shown?.components.removed.some((c) => c.id === ui.nodeId);
      close(true);
      // The page of a component that is no more leads back to where it was opened from.
      if (gone && ui.route === "item") {
        if (ui.history.length > 0) ui.back();
        else ui.showScreen("context");
      }
    },
  });
  const { shown, write, writable } = change;

  const dirty = fix?.input !== undefined && text.trim() !== typed;
  const show = () => {
    write.reset();
    setTyped(text.trim());
  };
  const submit = () => {
    if (dirty) show();
    else if (writable && shown) write.mutate(shown.id);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div className="dz-fixin" onKeyDown={onCtrlEnter(submit)}>
      <header className="dz-fixhead">
        <Dialog.Title tabIndex={-1} data-autofocus={fix?.input ? undefined : ""}>
          {row.title}
        </Dialog.Title>
        <p>{row.detail}</p>
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard */}
      <section className="dz-fixscroll" aria-label="What changes" tabIndex={0}>
        {fixes.length > 1 ? (
          <fieldset className="dz-fixpick">
            <legend>Fix</legend>
            {fixes.map((f, i) => (
              <label key={f.title}>
                <input
                  type="radio"
                  name={group}
                  checked={i === chosen}
                  onChange={() => {
                    write.reset();
                    setChosen(i);
                    setTyped("");
                  }}
                />
                {f.title}
              </label>
            ))}
          </fieldset>
        ) : (
          <p className="dz-fixtitle">{fix?.title}</p>
        )}
        {fix?.input && (
          <form
            className="dz-fixform"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty && text.trim() !== "") show();
            }}
          >
            <label>
              {fix.input.label}
              <input
                data-autofocus=""
                value={text}
                autoComplete="off"
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            <button
              type="submit"
              className="dz-btn dz-motion dz-secondary"
              disabled={!dirty || text.trim() === ""}
            >
              Show the change
            </button>
          </form>
        )}
        <ChangeView change={change} />
      </section>
      <WriteFoot change={change} dirty={dirty} close={() => close()} />
    </div>
  );
}
