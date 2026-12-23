import {
  type EditFile,
  type EditPreview,
  ErrorCodes,
  type Finding,
} from "@daedalyze/server/protocol";
import { visible } from "@daedalyze/server/visible";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTransport } from "../api.ts";
import { Button } from "../components.tsx";
import { formatNumber } from "../format.ts";
import { agentLabel, vendorLabel } from "../labels.ts";
import { useUi } from "../store.ts";
import { KeyHint, LevelTag } from "../ui/primitives.tsx";
import { fixesOf, useFix } from "./fixState.ts";
import { rescueFocus } from "./focus.ts";
import type { QueueRow } from "./queueModel.ts";

type Fix = NonNullable<Finding["fixes"]>[number];

/** The operations of a fix, with what the user typed in their place. */
const opsOf = (fix: Fix, typed: string): Fix["patch"]["ops"] =>
  fix.patch.ops.map((op, i) =>
    i === fix.input?.op && op.op === "setField" ? { ...op, value: typed } : op,
  );

/**
 * The preview of a fix: what changes in the files, what follows from it, and
 * the only place in the UI where a change is written. Write sends the id of
 * the preview on screen, so nothing else can be written. Mounted once by the
 * App; open it with `useFix.getState().open(row)`.
 *
 * Keys: Ctrl+Enter writes (or shows the change of what was typed), Esc
 * closes. The focus starts away from Write, so that a stray Enter writes nothing.
 */
export function FixDialog() {
  const row = useFix((s) => s.row);
  const close = useFix((s) => s.close);
  const [status, setStatus] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  return (
    <>
      <Dialog.Root open={row !== undefined} onOpenChange={(open) => !open && close()}>
        <Dialog.Portal>
          <Dialog.Overlay className="dz-palette-bg" />
          <Dialog.Content
            ref={body}
            className="dz-blade dz-palette dz-fixbox"
            aria-describedby={undefined}
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              opener.current = document.activeElement;
              body.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
            }}
            // Radix gives the focus back to a trigger only, and this dialog has none.
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              if (opener.current instanceof HTMLElement) opener.current.focus();
              rescueFocus();
            }}
          >
            {row && <FixBody key={row.id} row={row} onWritten={setStatus} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <div role="status" className="sr-only">
        {status}
      </div>
    </>
  );
}

function FixBody({ row, onWritten }: { row: QueueRow; onWritten: (status: string) => void }) {
  const transport = useTransport();
  const close = useFix((s) => s.close);
  const fixes = fixesOf(row);
  const [chosen, setChosen] = useState(0);
  const [text, setText] = useState("");
  /** The text the preview was made of. */
  const [typed, setTyped] = useState("");
  const group = useId();
  const fix = fixes[chosen];
  const ready = fix !== undefined && (!fix.input || typed !== "");
  const ops = fix ? opsOf(fix, typed) : [];

  const write = useMutation({
    mutationFn: (id: string) => transport.request("edit/apply", { ops, id }),
    onError: (error) => {
      if ("code" in error && error.code === ErrorCodes.Stale) void preview.refetch();
    },
    onSuccess: ({ files }) => {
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
  const preview = useQuery({
    queryKey: ["edit/preview", ops],
    queryFn: ({ signal }) => transport.request("edit/preview", { ops }, signal),
    // While it is written the files change by our own hand.
    enabled: ready && !write.isPending && !write.isSuccess,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const result = preview.data;
  const shown = result && "preview" in result ? result.preview : undefined;

  // A preview made again, because a file changed meanwhile, has to be read again.
  const subject = JSON.stringify(ops);
  const first = useRef<{ subject: string; id: string } | undefined>(undefined);
  useEffect(() => {
    if (shown && first.current?.subject !== subject) first.current = { subject, id: shown.id };
  }, [shown, subject]);
  const changed =
    shown !== undefined && first.current?.subject === subject && first.current.id !== shown.id;

  const dirty = fix?.input !== undefined && text.trim() !== typed;
  const canWrite =
    shown !== undefined &&
    shown.files.length > 0 &&
    !dirty &&
    !preview.isFetching &&
    !write.isPending;
  const show = () => {
    write.reset();
    setTyped(text.trim());
  };
  const submit = () => {
    if (dirty) show();
    else if (canWrite && shown) write.mutate(shown.id);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.repeat)
      return;
    e.preventDefault();
    submit();
  };
  const stale = write.error && "code" in write.error && write.error.code === ErrorCodes.Stale;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter works from every control of the dialog
    <div className="dz-fixin" onKeyDown={onKey}>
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
        <div aria-live="polite">
          {ready && preview.isPending && <p className="dz-fixnote">Working out the change…</p>}
          {preview.error && <Problem>{preview.error.message}</Problem>}
          {write.error && !stale && <Problem>{write.error.message}</Problem>}
          {changed && !preview.isFetching && (
            <Problem level="warn">
              A file changed since the last preview, and nothing was written. This is the new
              preview: read it again.
            </Problem>
          )}
          {result && "refused" in result && (
            <Problem>
              This cannot be written: {result.refused.map((r) => r.reason).join("; ")}
            </Problem>
          )}
          {shown?.files.length === 0 && <p className="dz-fixnote">Nothing would change.</p>}
        </div>
        {shown && shown.files.length > 0 && <Change preview={shown} />}
      </section>
      <footer className="dz-fixfoot">
        <KeyHint
          keys={[
            [["Ctrl", "Enter"], dirty ? "show the change" : "write"],
            [["Esc"], "close"],
          ]}
        />
        <Button kind="secondary" onClick={() => close()}>
          Cancel
        </Button>
        <Button
          onClick={() => shown && write.mutate(shown.id)}
          disabled={!canWrite}
          aria-keyshortcuts="Control+Enter"
        >
          {write.isPending ? "Writing…" : "Write"}
        </Button>
      </footer>
    </div>
  );
}

function Problem({ level = "error", children }: { level?: "error" | "warn"; children: ReactNode }) {
  return (
    <p className="dz-fixnote" data-level={level}>
      <LevelTag level={level} /> {children}
    </p>
  );
}

const GIT_WARNING: Partial<Record<NonNullable<EditFile["git"]>, string>> = {
  modified: "has uncommitted changes; git cannot undo this edit alone",
  untracked: "is not committed to git, so git cannot undo this edit",
  none: "has no git commit to be restored from",
};

/** What the change does: git warnings, the files, then what follows for the harness. */
function Change({ preview }: { preview: EditPreview }) {
  const { added, removed } = preview.components;
  const warnings = preview.files.flatMap((f) => {
    const text = f.git && GIT_WARNING[f.git];
    return text ? [`${visible(f.target ?? f.file)} ${text}`] : [];
  });
  return (
    <>
      {preview.files.map((f) => (
        <Diff key={f.file} file={f} />
      ))}
      <ul className="dz-fixfacts" aria-label="What follows">
        {removed.map((c) => (
          <li key={`-${c.id}`}>
            Component gone: {c.kind} {visible(c.name)} ({vendorLabel(vendorOf(c.id))})
          </li>
        ))}
        {added.map((c) => (
          <li key={`+${c.id}`}>
            New component: {c.kind} {visible(c.name)} ({vendorLabel(vendorOf(c.id))})
          </li>
        ))}
        {preview.findings.fixed.map((f) => (
          <li key={`-${f.code}${f.nodeId}${f.message}`}>
            <LevelTag level="ok" /> Fixed: {visible(f.message)}
          </li>
        ))}
        {preview.findings.added.map((f) => (
          <li key={`+${f.code}${f.nodeId}${f.message}`}>
            <LevelTag level={f.level} /> New finding: {visible(f.message)}
          </li>
        ))}
        {preview.budget.contexts.map((c) => (
          <li key={`${c.vendor}/${c.agent ?? ""}`}>
            Session start, {vendorLabel(c.vendor)}, {agentLabel(c.agent)}:{" "}
            <span className="dz-num">
              {c.base === null ? "new" : formatNumber(c.base)} →{" "}
              {c.head === null ? "gone" : formatNumber(c.head)}
            </span>{" "}
            tokens
          </li>
        ))}
        {preview.budget.contexts.length === 0 && <li>Tokens at session start stay the same.</li>}
        {warnings.map((text) => (
          <li key={text}>
            <LevelTag level="warn" /> {text}
          </li>
        ))}
      </ul>
    </>
  );
}

const vendorOf = (id: string) => id.split(":")[0] ?? "";

const LINE_KIND: Record<string, string> = { "+": "add", "-": "del", "@": "at" };

function Diff({ file }: { file: EditFile }) {
  const verb = { created: "New file", changed: "Changed", deleted: "Deleted" }[file.change];
  // The names are in the caption; `\r` at the end of every line of a Windows file is no news.
  const lines = file.diff.replace(/\r$/gm, "").trimEnd().split("\n").slice(2);
  return (
    <figure className="dz-diff">
      <figcaption>
        {file.link === undefined ? verb : "Deleted link"} <b>{visible(file.file)}</b>
        {file.target && ` (a link to ${visible(file.target)}, which is edited)`}
        {file.link !== undefined && ` → ${visible(file.link)}; its target stays`}
      </figcaption>
      {file.link === undefined && (
        <pre>
          {lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a diff never move
            <span key={i} className="dz-diff-line" data-k={LINE_KIND[line[0] ?? ""]}>
              {visible(line)}
              {"\n"}
            </span>
          ))}
        </pre>
      )}
    </figure>
  );
}
