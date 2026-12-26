import { NEW_KINDS, type NewFile, type NewFileKind } from "@daedalyze/server/protocol";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { kindLabel } from "../labels.ts";
import { CreateBody, useVendors } from "./CreateBody.tsx";
import { type NewStart, useNew } from "./newState.ts";
import { HookBody, ServerBody } from "./RunBody.tsx";
import { VendorPicker } from "./VendorPicker.tsx";
import { WorkflowBody } from "./WorkflowBody.tsx";
import { WriteDialog } from "./writing.tsx";

/**
 * The form for a new component, the same as `dz new`, or for a workflow of several
 * agents (`WorkflowBody.tsx`): the server works out for whom it is
 * (`create/plan`, in `CreateBody.tsx`), then the files are shown and written like
 * any other change (`writing.tsx`). Mounted once by the App; open it with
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

/** A file, a hook, a server, or a workflow of several agents. */
function NewForm({ start, onWritten }: BodyProps) {
  const [kind, setKind] = useState(start.kind);
  // The choice is in every form: when one takes the place of another, it keeps the focus.
  const swapped = useRef(false);
  const kindPicker = (
    <KindPicker
      kind={kind}
      focus={swapped}
      onPick={(next) => {
        swapped.current = formOf(kind) !== formOf(next);
        setKind(next);
      }}
    />
  );
  if (kind === "workflow") return <WorkflowBody kindPicker={kindPicker} onWritten={onWritten} />;
  if (kind === "hook") return <HookBody kindPicker={kindPicker} onWritten={onWritten} />;
  if (kind === "mcpServer") return <ServerBody kindPicker={kindPicker} onWritten={onWritten} />;
  return <FileBody kind={kind} kindPicker={kindPicker} start={start} onWritten={onWritten} />;
}

/** Kinds with one form between them. */
const formOf = (kind: NewStart["kind"]): string =>
  kind === "workflow" || kind === "hook" || kind === "mcpServer" ? kind : "file";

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

const NAME_HINT: Record<NewFileKind, string> = {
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

function FileBody({
  kind,
  kindPicker,
  start,
  onWritten,
}: BodyProps & { kind: NewFileKind; kindPicker: ReactNode }) {
  const { creates, vendors, onPick, named } = useVendors();
  const [name, setName] = useState(start.name);
  const [description, setDescription] = useState("");
  const [text, setText] = useState("");
  const [tools, setTools] = useState("");
  const [model, setModel] = useState("");

  const instruction = kind === "instruction";
  const chosenByModel = kind === "skill" || kind === "agent";
  const fields: NonNullable<NewFile["fields"]> = {
    ...(!instruction && description.trim() ? { description: description.trim() } : {}),
    ...(kind === "agent" && lines(tools).length > 0 ? { tools: lines(tools) } : {}),
    ...(kind === "agent" && model.trim() ? { model: model.trim() } : {}),
  };
  const component: NewFile = {
    kind,
    name: name.trim(),
    fields,
    ...(text.trim() ? { text } : {}),
    ...(instruction ? {} : named),
  };
  const complete =
    component.name !== "" &&
    (!chosenByModel || fields.description !== undefined) &&
    (instruction || vendors.length > 0);

  return (
    <CreateBody component={component} complete={complete} onWritten={onWritten}>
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
          The description. The model decides by it alone whether to use the {kind}, and it is loaded
          in every session.
        </small>
      )}
      {!instruction && <VendorPicker creates={creates} vendors={vendors} onPick={onPick} />}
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
    </CreateBody>
  );
}
