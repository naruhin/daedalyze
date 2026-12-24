/**
 * "What matters now" at the top of Context: one to five statements about the
 * whole harness (`highlights` of the server package), each with one place to
 * go. Findings the user dismissed from the Fix queue are left out.
 */
import { type Highlight, type HighlightTarget, highlights } from "@daedalyze/server/highlights";
import type { Finding } from "@daedalyze/server/protocol";
import { useEffect, useId, useMemo } from "react";
import { useImport, useImporting, useRpc } from "../../api.ts";
import { agentLabel, vendorLabel } from "../../labels.ts";
import { sameAgent, useQueueRows } from "../../shell/data.ts";
import { openQueueAt } from "../../shell/Frame.tsx";
import { rescueFocus } from "../../shell/focus.ts";
import { CountUserLayer } from "../../shell/UserLayer.tsx";
import { type ContextRef, useUi } from "../../store.ts";
import { Button, ErrorView, LevelTag, SectionHeader, Term } from "../../ui/index.ts";

/** The statements, once everything they are made of has been read. */
function useHighlights(findings: readonly Finding[], ready: boolean): Highlight[] | undefined {
  const init = useRpc("initialize");
  const ir = useRpc("workspace/ir");
  const sessions = useRpc("sessions/list", { limit: 1 });
  const rules = useRpc("rules/get");
  const pending = !ready || init.isPending || ir.isPending || sessions.isPending || rules.isPending;
  return useMemo(() => {
    if (pending) return undefined;
    return highlights({
      findings,
      sessions: { total: sessions.data?.total ?? 0, last: sessions.data?.sessions[0] },
      // A list that could not be read is not an empty one.
      canImport: !!sessions.data && (init.data?.vendors ?? []).some((v) => v.traces),
      components: ir.data?.nodes.length ?? 0,
      rules: rules.data?.rules,
    });
  }, [pending, findings, sessions.data, init.data, ir.data, rules.data]);
}

/** On the page of the agent itself its budget is explained by the queue, not by another move. */
function targetHere(
  target: HighlightTarget,
  agent: ContextRef | undefined,
  findings: readonly Finding[],
): HighlightTarget {
  if (target.to !== "context" || !sameAgent(target, agent)) return target;
  const own = findings.filter(
    (f) =>
      f.source === "budget" && f.vendor === target.vendor && (f.agent ?? null) === target.agent,
  );
  return { to: "queue", codes: [...new Set(own.map((f) => f.code))] };
}

function labelOf(target: HighlightTarget): string {
  switch (target.to) {
    case "import":
      return "Import sessions";
    case "user-layer":
      return "Count personal settings";
    case "queue":
      return "Show in the fix queue";
    case "component":
      return "Open the component";
    case "context":
      return `Open ${agentLabel(target.agent)} (${vendorLabel(target.vendor)})`;
    case "session":
      return "Open the session";
    case "rules":
      return "Open the rules";
    case "vendors":
      return "Compare the vendors";
  }
}

function follow(target: HighlightTarget, level: Highlight["level"]): void {
  const ui = useUi.getState();
  if (target.to === "queue") openQueueAt(target.codes, level);
  else if (target.to === "component") ui.showNode(target.nodeId);
  else if (target.to === "context") ui.showContext({ vendor: target.vendor, agent: target.agent });
  else if (target.to === "session") ui.showSession(target.session);
  else if (target.to !== "import" && target.to !== "user-layer") ui.showScreen(target.to);
}

function ImportButton({ describedBy }: { describedBy: string }) {
  const importing = useImport();
  const busy = useImporting();
  // The statement goes once sessions are there.
  useEffect(() => rescueFocus, []);
  return (
    <Button
      size="sm"
      aria-describedby={describedBy}
      disabled={busy}
      onClick={() => importing.mutate(undefined)}
    >
      {busy ? "Importing…" : labelOf({ to: "import" })}
    </Button>
  );
}

function Statement({
  item,
  target,
  main = false,
}: {
  item: Highlight;
  target?: HighlightTarget;
  /** Its button is the main thing to do on the screen. */
  main?: boolean;
}) {
  const textId = useId();
  return (
    <li className="ld-hl">
      <LevelTag level={item.level} />
      <span className="ld-hl-text" id={textId}>
        {item.text}
      </span>
      {target?.to === "import" ? (
        <ImportButton describedBy={textId} />
      ) : target?.to === "user-layer" ? (
        <CountUserLayer describedBy={textId} />
      ) : (
        target && (
          <Button
            kind={main ? "primary" : "secondary"}
            size="sm"
            aria-describedby={textId}
            onClick={() => follow(target, item.level)}
          >
            {labelOf(target)}
          </Button>
        )
      )}
    </li>
  );
}

/** The first statement alone, for the end of the first run. */
export function TopHighlight() {
  const { rows, isPending, error, refetch } = useQueueRows();
  const findings = useMemo(() => rows.flatMap((r) => r.findings), [rows]);
  // Until the sessions just imported have been read, the statement would still be about the import.
  const top = useHighlights(findings, !isPending && !error)?.find((h) => h.code !== "no-sessions");
  if (error) return <ErrorView error={error} retry={refetch} />;
  if (!top) return <p className="ld-note">Reading the findings and sessions…</p>;
  return (
    <ol className="ld-hl-list">
      <Statement item={top} target={top.target} main />
    </ol>
  );
}

export function Highlights({ agent }: { agent?: ContextRef }) {
  const { rows, isPending, error, refetch } = useQueueRows();
  const findings = useMemo(() => rows.flatMap((r) => r.findings), [rows]);
  const items = useHighlights(findings, !isPending && !error);
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="ld-hls">
      <SectionHeader
        id={titleId}
        title="What matters now"
        aside={
          <>
            the whole <Term id="harness">harness</Term>
          </>
        }
      />
      {error ? (
        <ErrorView error={error} retry={refetch} />
      ) : items ? (
        <ol className="ld-hl-list">
          {items.map((item) => (
            <Statement
              key={item.code}
              item={item}
              target={item.target && targetHere(item.target, agent, findings)}
            />
          ))}
        </ol>
      ) : (
        <p className="ld-note">Reading the findings and sessions…</p>
      )}
    </section>
  );
}
