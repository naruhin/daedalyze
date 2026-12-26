import { NEW_KINDS, type NewComponent, type NewKind } from "@daedalyze/server/protocol";
import { useMutation } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { useRpc, useTransport } from "../api.ts";
import { kindLabel, vendorLabel } from "../labels.ts";
import { useUi } from "../store.ts";
import { type NewStart, useNew } from "./newState.ts";
import { VendorPicker } from "./VendorPicker.tsx";
import { WorkflowBody } from "./WorkflowBody.tsx";
import { ChangeView, onCtrlEnter, Problem, useChange, WriteDialog, WriteFoot } from "./writing.tsx";

/**
 * The form for a new component, the same as `dz new`, or for a workflow of several
 * agents (`WorkflowBody.tsx`): the server works out for
 * whom it is (`create/plan`), then the files are shown and written like any
 * other change (`writing.tsx`). Mounted once by the App; open it with
 * `useNew.getState().open()`.
 *
 * Keys: Ctrl+Enter shows the change, and then writes it; Esc closes.
 */
export function NewDialog() {
  const start = useNew((s) => s.start);
  const close = useNew((s) => s.close);
  const [status, setStatus] = useState("");
  return (
    <WriteDialog open={start !== undefined} close={close} status={status}>
      {start && <NewForm start={start} onWritten={setStatus} />}
    </WriteDialog>
  );
}

interface BodyProps {
  start: NewStart;
  onWritten: (status: string) => void;
}

/** One component, or a workflow of several agents. */
function NewForm({ start, onWritten }: BodyProps) {
  const [kind, setKind] = useState(start.kind);
  // The choice is in both forms: when the one takes the place of the other, it keeps the focus.
  const swapped = useRef(false);
  const kindPicker = (
    <KindPicker
      kind={kind}
      focus={swapped}
      onPick={(next) => {
        swapped.current = (kind === "workflow") !== (next === "workflow");
        setKind(next);
      }}
    />
  );
  return kind === "workflow" ? (
    <WorkflowBody kindPicker={kindPicker} onWritten={onWritten} />
  ) : (
    <NewBody kind={kind} kindPicker={kindPicker} start={start} onWritten={onWritten} />
  );
}

function KindPicker({
  kind,
  focus,
  onPick,
}: {
  kind: NewStart["kind"];
  focus: RefObject<boolean>;
  onPick: (kind: NewStart["kind"]) => void;
}) {
  const select = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (focus.current) select.current?.focus();
    focus.current = false;
  }, [focus]);
  return (
    <label>
      Kind
      <select
        ref={select}
        value={kind}
        onChange={(e) => onPick(e.target.value as NewStart["kind"])}
      >
        {NEW_KINDS.map((k) => (
          <option key={k} value={k}>
            {kindLabel(k)}
          </option>
        ))}
        <option value="workflow">Workflow</option>
      </select>
    </label>
  );
}

const NAME_HINT: Record<NewKind, string> = {
  skill: "Lower-case words joined by hyphens, such as release-notes.",
  agent: "Letters, digits and hyphens, such as code-reviewer.",
  command: "Letters, digits and hyphens. It is called as /name.",
  instruction:
    "Its path, which says for whom it is: CLAUDE.md, AGENTS.md, .claude/rules/api.md, .github/copilot-instructions.md.",
};

const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

function NewBody({
  kind,
  kindPicker,
  start,
  onWritten,
}: BodyProps & { kind: NewKind; kindPicker: ReactNode }) {
  const transport = useTransport();
  const close = useNew((s) => s.close);
  const creates = useRpc("initialize").data?.creates ?? [];
  const [name, setName] = useState(start.name);
  const [description, setDescription] = useState("");
  const [text, setText] = useState("");
  const [tools, setTools] = useState("");
  const [model, setModel] = useState("");
  /** Undefined: those the repository has files for, as the server finds them. */
  const [picked, setPicked] = useState<readonly string[]>();
  const here = creates.filter((c) => c.here).map((c) => c.vendor);
  const vendors = picked ?? here;

  const instruction = kind === "instruction";
  const chosenByModel = kind === "skill" || kind === "agent";
  const fields: NonNullable<NewComponent["fields"]> = {
    ...(!instruction && description.trim() ? { description: description.trim() } : {}),
    ...(kind === "agent" && lines(tools).length > 0 ? { tools: lines(tools) } : {}),
    ...(kind === "agent" && model.trim() ? { model: model.trim() } : {}),
  };
  const component: NewComponent = {
    kind,
    name: name.trim(),
    fields,
    ...(text.trim() ? { text } : {}),
    ...(!instruction && picked ? { vendors: [...picked] } : {}),
  };
  const complete =
    component.name !== "" &&
    (!chosenByModel || fields.description !== undefined) &&
    (instruction || vendors.length > 0);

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
      if (made) useUi.getState().showNode(made.id);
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
          {kindPicker}
          <label>
            {instruction ? "Path" : "Name"}
            <input
              data-autofocus=""
              value={name}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="dz-new-name"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <small id="dz-new-name">{NAME_HINT[kind]}</small>
          {!instruction && (
            <label data-wide="">
              {chosenByModel ? "When to use it" : "What it does (optional)"}
              <input
                value={description}
                autoComplete="off"
                aria-describedby={chosenByModel ? "dz-new-when" : undefined}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
          )}
          {chosenByModel && (
            <small id="dz-new-when">
              The description. The model decides by it alone whether to use the {kind}, and it is
              loaded in every session.
            </small>
          )}
          {!instruction && <VendorPicker creates={creates} vendors={vendors} onPick={setPicked} />}
          <label data-wide="">
            Text (optional: without it the file gets a start to fill in)
            <textarea
              value={text}
              rows={5}
              spellCheck={false}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          {kind === "agent" && (
            <details>
              <summary>Tools and model</summary>
              <label>
                Tools, one per line (all when empty)
                <textarea
                  value={tools}
                  rows={3}
                  spellCheck={false}
                  onChange={(e) => setTools(e.target.value)}
                />
              </label>
              <label>
                Model (for one vendor only)
                <input
                  value={model}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setModel(e.target.value)}
                />
              </label>
            </details>
          )}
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
          {refused && refused.accepted.length > 0 && !instruction && (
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
