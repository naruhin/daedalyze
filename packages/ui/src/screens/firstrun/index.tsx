/**
 * First run (`route: "firstrun"`): opens at start when no session is
 * imported. One fact read from the config alone (what the main agent loads
 * before the first prompt) and one thing to do, the import. After it the
 * screen stays and shows what came in and what stands out first; the other
 * steps wait on Context (`context/Guide.tsx`).
 */
import type { ContextSummary } from "@daedalyze/server/protocol";
import { useHasAutoImport, useImport, useImporting, useRpc } from "../../api.ts";
import { formatNumber, plural } from "../../format.ts";
import { vendorLabel } from "../../labels.ts";
import { useAgents } from "../../shell/data.ts";
import { NoHarness, useNoHarness } from "../../shell/NoHarness.tsx";
import { UserLayerNote } from "../../shell/UserLayer.tsx";
import { useUi } from "../../store.ts";
import {
  Button,
  CapacityBar,
  CapacityLegend,
  ErrorView,
  Loading,
  OriginTag,
} from "../../ui/index.ts";
import { TopHighlight } from "../context/Highlights.tsx";
import { day, partLabel, sortLines } from "../context/model.ts";
import "../context/loadout.css";
import "./firstrun.css";

export function FirstRunScreen() {
  return useNoHarness() ? <NoHarness /> : <Welcome />;
}

function Welcome() {
  const { agents, isPending, error } = useAgents();
  const mains = agents.filter((a) => a.agent === null);
  const main = mains[0] ?? agents[0];
  return (
    <div className="dz-page">
      <div className="dz-stage dz-welcome">
        {error ? (
          <ErrorView error={error} />
        ) : isPending ? (
          <Loading what="the agents" />
        ) : (
          <>
            <Fact main={main} others={mains.slice(1)} />
            <ImportPanel />
          </>
        )}
      </div>
    </div>
  );
}

/** The one number the config alone gives, with the items it is made of. */
function Fact({ main, others }: { main?: ContextSummary; others: readonly ContextSummary[] }) {
  const init = useRpc("initialize");
  const showNode = useUi((s) => s.showNode);
  const report = useRpc(
    "context/get",
    { vendor: main?.vendor ?? "", agent: main?.agent ?? null },
    { enabled: !!main },
  );
  const lines = sortLines([...(report.data?.report.lines ?? [])]);
  const vendor = main ? vendorLabel(main.vendor) : "The agent";
  const origin = init.data?.tokens.method === "api" ? "config" : "est";
  return (
    <>
      <div className="dz-eyebrow">{init.data?.root}</div>
      <h1 tabIndex={-1}>
        {main && main.total > 0 ? (
          <>
            {vendor} loads{" "}
            <em className="dz-num">
              {origin === "est" ? "≈" : ""}
              {formatNumber(main.total)} tokens
            </em>{" "}
            before your first prompt
          </>
        ) : (
          `${vendor} loads nothing from this repository before your first prompt`
        )}
      </h1>
      <p className="dz-welcome-sub">
        <OriginTag origin={origin} explain />{" "}
        {main?.unknown ? `Plus ${main.unknown} of unknown size. ` : ""}
        {others.map((c) => `${vendorLabel(c.vendor)}: ${formatNumber(c.total)} tokens. `).join("")}
        They are read again at every start, whether the session needs them or not.
      </p>
      {lines.length > 0 && (
        <>
          <CapacityLegend
            kinds={[...new Set(lines.map((l) => l.kind))]}
            unknown={lines.filter((l) => l.tokens === null).length}
          />
          <CapacityBar
            segments={lines.map((l) => ({
              id: l.nodeId,
              label: l.name,
              kind: l.kind,
              tokens: l.tokens,
              detail: partLabel(l.part),
            }))}
            onSelect={showNode}
          />
        </>
      )}
      <UserLayerNote />
    </>
  );
}

/** `3 sessions · Nov 1 – Dec 2`: the imported sessions and their dates. */
export function importedText(
  list: { total: number; sessions: readonly { startedAt?: string | null }[] } | undefined,
): string {
  if (!list || list.total === 0) return "";
  const dates = list.sessions
    .map((s) => s.startedAt)
    .filter((d): d is string => !!d)
    .sort();
  const first = dates[0];
  const last = dates[dates.length - 1];
  if (!first || !last) return plural(list.total, "session");
  const all = list.sessions.length >= list.total;
  const range =
    day(first) === day(last)
      ? day(last)
      : all
        ? `${day(first)} – ${day(last)}`
        : `latest ${day(last)}`;
  return `${plural(list.total, "session")} · ${range}`;
}

/** The one time the automatic import is offered; after that it is in the settings menu. */
function AutoImport() {
  const here = useHasAutoImport();
  const on = useUi((s) => s.autoImport);
  const set = useUi((s) => s.setAutoImport);
  if (!here) return null;
  return (
    <label className="dz-welcome-auto">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
      Import new sessions of this repository when this page opens
    </label>
  );
}

function ImportPanel() {
  const init = useRpc("initialize");
  const sessions = useRpc("sessions/list");
  const showContext = useUi((s) => s.showContext);
  const importing = useImport();
  const busy = useImporting();
  const progress = useUi((s) => s.importProgress);
  const traced = (init.data?.vendors ?? []).filter((v) => v.traces).flatMap((v) => v.vendors);
  const result = importing.data;
  const imported = (sessions.data?.total ?? 0) > 0;
  const pct = progress && progress.total > 0 ? (progress.done / progress.total) * 100 : undefined;
  const status = busy
    ? progress
      ? `${vendorLabel(progress.vendor)}: ${progress.done} of ${plural(progress.total, "session")}`
      : "Looking for session logs…"
    : importing.error
      ? `Import failed: ${importing.error.message}`
      : result?.failed.length
        ? `${plural(result.failed.length, "session")} could not be read.`
        : result && !imported && result.imported === 0
          ? "No session of this repository found on this computer. Run the agent here first, then import again."
          : "";
  return (
    <section className="dz-welcome-act" aria-labelledby="dz-welcome-act">
      {imported ? (
        <>
          <h2 id="dz-welcome-act">
            <span className="dz-glyph" data-level="ok" aria-hidden="true" /> Imported{" "}
            {importedText(sessions.data)}
          </h2>
          <p>Compared with your setup, this stands out first:</p>
          <TopHighlight />
          <AutoImport />
        </>
      ) : (
        <>
          <h2 id="dz-welcome-act">Which of them are used?</h2>
          <p>
            {traced.length > 0
              ? `Your ${traced.map(vendorLabel).join(" and ")} session logs tell. Daedalyze compares them with this setup and shows what is never used, what fails and what to fix.`
              : "No adapter here can import session logs, so use cannot be shown."}
          </p>
        </>
      )}
      <div className="dz-welcome-btns">
        {!imported && traced.length > 0 && (
          <Button disabled={busy} onClick={() => importing.mutate(undefined)}>
            {busy ? "Importing…" : "Import sessions"}
          </Button>
        )}
        <Button kind="secondary" onClick={() => showContext()}>
          {imported || traced.length === 0 ? "Open Context" : "Skip for now"}
        </Button>
      </div>
      {busy && (
        <div
          className="dz-welcome-bar"
          role="progressbar"
          aria-label="Import progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct === undefined ? undefined : Math.round(pct)}
          data-busy={pct === undefined ? "" : undefined}
        >
          <i style={pct === undefined ? undefined : { width: `${pct}%` }} />
        </div>
      )}
      <div role="status" className="dz-welcome-status">
        {status}
      </div>
      {!imported && traced.length > 0 && (
        <p className="dz-welcome-privacy">
          Everything stays on this computer. Sizes and digests are kept; prompts and tool output are
          not.
        </p>
      )}
    </section>
  );
}
