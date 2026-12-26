import {
  type EditFile,
  type EditParams,
  type EditPreview,
  ErrorCodes,
} from "@daedalyze/server/protocol";
import { visible } from "@daedalyze/server/visible";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useTransport } from "../api.ts";
import { Button } from "../components.tsx";
import { formatNumber } from "../format.ts";
import { agentLabel, kindLabel, vendorLabel } from "../labels.ts";
import { KeyHint, LevelTag } from "../ui/primitives.tsx";
import { rescueFocus } from "./focus.ts";

/**
 * The only place in the UI where the harness is changed: the preview of a
 * patch and the writing of it. Write sends the id of the preview on screen, so
 * nothing else can be written. The fix of a finding and the form for a new
 * component are the two dialogs around it.
 */

/** A dialog that gives the focus to `[data-autofocus]`, and back to where it was. */
export function WriteDialog({
  open,
  close,
  status,
  children,
}: {
  open: boolean;
  close: () => void;
  /** Said to screen readers, also after the dialog has closed. */
  status: string;
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  return (
    <>
      <Dialog.Root open={open} onOpenChange={(next) => !next && close()}>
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
            {children}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <div role="status" className="sr-only">
        {status}
      </div>
    </>
  );
}

/** The preview of a patch and the writing of exactly that preview. */
export function useChange({
  change,
  ready,
  onWritten,
}: {
  change: EditParams;
  /** The patch is complete. */
  ready: boolean;
  onWritten: (files: string[], preview: EditPreview | undefined) => void;
}) {
  const transport = useTransport();
  /** The preview the user wants although something stops it. Another preview has to be read anew. */
  const [insisted, setInsisted] = useState<string>();
  const write = useMutation({
    mutationFn: (id: string) =>
      transport.request("edit/apply", {
        ...change,
        id,
        ...(insisted === id ? { insist: true } : {}),
      }),
    onError: (error) => {
      if ("code" in error && error.code === ErrorCodes.Stale) void preview.refetch();
    },
    onSuccess: ({ files }): void => onWritten(files, shown),
  });
  const preview = useQuery({
    queryKey: ["edit/preview", change],
    queryFn: ({ signal }) => transport.request("edit/preview", change, signal),
    // While it is written the files change by our own hand.
    enabled: ready && !write.isPending && !write.isSuccess,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const result = preview.data;
  const shown = result && "preview" in result ? result.preview : undefined;

  const stopped = (shown?.stopped ?? []).length > 0;
  const insists = stopped && insisted === shown?.id;

  // A preview made again, because a file changed meanwhile, has to be read again.
  const subject = JSON.stringify(change);
  const first = useRef<{ subject: string; id: string } | undefined>(undefined);
  useEffect(() => {
    if (shown && first.current?.subject !== subject) first.current = { subject, id: shown.id };
  }, [shown, subject]);
  const changed =
    shown !== undefined && first.current?.subject === subject && first.current.id !== shown.id;

  return {
    ready,
    preview,
    shown,
    refused: result && "refused" in result ? result.refused : undefined,
    changed: changed && !preview.isFetching,
    write,
    insists,
    insist: (yes: boolean) => setInsisted(yes ? shown?.id : undefined),
    /** Whether what is on screen can be written. */
    writable:
      shown !== undefined &&
      shown.files.length > 0 &&
      (!stopped || insists) &&
      !preview.isFetching &&
      !write.isPending,
  };
}

type ChangeState = ReturnType<typeof useChange>;

/** What the change does, or why it cannot be written. */
export function ChangeView({ change }: { change: ChangeState }) {
  const { ready, preview, shown, refused, changed, write } = change;
  const stale = write.error && "code" in write.error && write.error.code === ErrorCodes.Stale;
  return (
    <>
      <div aria-live="polite">
        {ready && preview.isPending && <p className="dz-fixnote">Working out the change…</p>}
        {preview.error && <Problem>{preview.error.message}</Problem>}
        {write.error && !stale && <Problem>{write.error.message}</Problem>}
        {changed && (
          <Problem level="warn">
            A file changed since the last preview, and nothing was written. This is the new preview:
            read it again.
          </Problem>
        )}
        {refused && (
          <Problem>This cannot be written: {refused.map((r) => r.reason).join("; ")}</Problem>
        )}
        {shown?.files.length === 0 && <p className="dz-fixnote">Nothing would change.</p>}
      </div>
      {shown && <Runs preview={shown} insists={change.insists} onInsist={change.insist} />}
      {shown && shown.files.length > 0 && <Change preview={shown} />}
    </>
  );
}

/** Ctrl+Enter, from every control of the dialog. */
export const onCtrlEnter = (submit: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.repeat) return;
  e.preventDefault();
  submit();
};

export function WriteFoot({
  change,
  dirty,
  close,
}: {
  change: ChangeState;
  /** Something was typed that the preview does not show yet. */
  dirty: boolean;
  close: () => void;
}) {
  const { shown, write, writable } = change;
  return (
    <footer className="dz-fixfoot">
      <KeyHint
        keys={[
          [["Ctrl", "Enter"], dirty ? "show the change" : "write"],
          [["Esc"], "close"],
        ]}
      />
      <Button kind="secondary" onClick={close}>
        Cancel
      </Button>
      <Button
        onClick={() => shown && write.mutate(shown.id)}
        disabled={!writable || dirty}
        aria-keyshortcuts="Control+Enter"
      >
        {write.isPending ? "Writing…" : "Write"}
      </Button>
    </footer>
  );
}

export function Problem({
  level = "error",
  children,
}: {
  level?: "error" | "warn";
  children: ReactNode;
}) {
  return (
    <p className="dz-fixnote" data-level={level}>
      <LevelTag level={level} /> {children}
    </p>
  );
}

/** What will run, before the files: a hook or a server is more than its lines in one. */
function Runs({
  preview: { runs = [], stopped = [] },
  insists,
  onInsist,
}: {
  preview: EditPreview;
  insists: boolean;
  onInsist: (yes: boolean) => void;
}) {
  if (runs.length === 0) return null;
  const remote = runs.every((run) => run.remote);
  const reasons = [...new Set(stopped.map((f) => f.message))];
  return (
    <section className="dz-runs" aria-labelledby="dz-runs">
      <h3 id="dz-runs">
        {remote ? "This will send data to another machine" : "This will run code on your machine"}
      </h3>
      <p className="dz-fixnote">Nothing was {remote ? "connected" : "started"} to try it.</p>
      {runs.map((run) => (
        <dl key={run.nodeId}>
          <div data-wide="">
            <dt>
              {vendorLabel(run.vendor)} · {kindLabel(run.kind)}
            </dt>
            <dd>
              <code>{visible(run.what)}</code>
            </dd>
          </div>
          <div>
            <dt>When</dt>
            <dd>{visible(run.when)}</dd>
          </div>
          <div>
            <dt>Rights</dt>
            <dd>{run.rights}</dd>
          </div>
          {run.variables.length > 0 && (
            <div>
              <dt>Is given</dt>
              <dd>{visible(run.variables.join(", "))} from your environment</dd>
            </div>
          )}
          {run.warnings.map((text) => (
            <div key={text}>
              <dt>
                <LevelTag level="warn" />
              </dt>
              <dd>{visible(text)}</dd>
            </div>
          ))}
        </dl>
      ))}
      {reasons.length > 0 && (
        <>
          <div role="alert">
            {reasons.map((text) => (
              <Problem key={text}>{visible(text)}</Problem>
            ))}
          </div>
          <label className="dz-insist">
            <input type="checkbox" checked={insists} onChange={(e) => onInsist(e.target.checked)} />
            I know what it does and want it all the same
          </label>
        </>
      )}
    </section>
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
