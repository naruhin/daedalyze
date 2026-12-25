/**
 * The lower part of the Context screen: growth in real sessions, items not
 * loaded at start, hooks, and ghosts (used in the logs, missing from the config).
 */
import type { CoverageResult, SessionListItem } from "@daedalyze/server/protocol";
import { formatNumber, plural, shortTokens } from "../../format.ts";
import { kindLabel, nodeDisplayName, sessionFacts, sessionName } from "../../labels.ts";
import { useUi } from "../../store.ts";
import { Button, OriginTag, SectionHeader, Sparkline, Term } from "../../ui/index.ts";
import { day, loadText, type Report } from "./model.ts";
import { type IRNode, MiniCard } from "./parts.tsx";

/** Sessions of the vendor, newest first: start, peak, compactions and the context curve. */
export function GrowthTable({
  sessions,
  total,
  vendorName,
}: {
  sessions: readonly SessionListItem[];
  total: number;
  vendorName: string;
}) {
  const showSession = useUi((s) => s.showSession);
  const showScreen = useUi((s) => s.showScreen);
  return (
    <section aria-labelledby="ld-growth" className="ld-sec">
      <SectionHeader
        id="ld-growth"
        title="Growth in real sessions"
        aside={
          <>
            peak and context curve of the main agent per session <OriginTag origin="logs" />
          </>
        }
      />
      <div className="ld-tablewrap">
        <table className="ld-table">
          <thead>
            <tr>
              <th scope="col">Session</th>
              <th scope="col">Date</th>
              <th scope="col" className="ld-r">
                Peak context
              </th>
              <th scope="col" className="ld-r">
                <Term id="compaction">Compactions</Term>
              </th>
              <th scope="col">Growth</th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((s) => {
              const sum = s.summary;
              return (
                <tr key={`${s.vendor}/${s.sessionId}`}>
                  <td>
                    <button
                      type="button"
                      className="dz-link dz-textbtn"
                      onClick={() => showSession({ vendor: s.vendor, sessionId: s.sessionId })}
                    >
                      {sessionName(s)}
                    </button>
                    {sessionName(s) !== sessionFacts(s) && (
                      <span className="ld-dim"> · {sessionFacts(s)}</span>
                    )}
                  </td>
                  <td>{day(s.startedAt)}</td>
                  <td className="ld-r dz-num">
                    {sum?.peakContext == null ? "—" : formatNumber(sum.peakContext)}
                  </td>
                  <td className="ld-r dz-num">{sum?.compactions ? sum.compactions : "—"}</td>
                  <td>
                    {sum?.sparkline.some((v) => v !== null) ? (
                      <Sparkline
                        points={sum.sparkline}
                        width={150}
                        height={26}
                        label={`Main-agent context per model call, peak ${formatNumber(sum.peakContext ?? 0)} tokens`}
                      />
                    ) : (
                      <span className="ld-dim">no model calls</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {total > sessions.length && (
        <p className="ld-note">
          <Button kind="text" onClick={() => showScreen("sessions")}>
            All {formatNumber(total)} {vendorName} sessions
          </Button>
        </p>
      )}
    </section>
  );
}

type CoverageRow = CoverageResult["rows"][number];

/** Items of the vendor this agent does not load at start: on demand, by path, or never. */
export function BenchShelf({ nodes }: { nodes: readonly IRNode[] }) {
  const showNode = useUi((s) => s.showNode);
  if (nodes.length === 0) return null;
  return (
    <section aria-labelledby="ld-bench" className="ld-sec">
      <SectionHeader
        id="ld-bench"
        title="Not loaded at start"
        flavor="bench"
        aside="on demand, by path, or never · body size"
      />
      <ul className="ld-shelf">
        {nodes.map((n) => (
          <li key={n.id}>
            <MiniCard
              kind={n.kind}
              name={nodeDisplayName(n)}
              sub={loadText(n.kind, n.load)}
              right={
                n.tokens ? (
                  <>
                    {shortTokens(n.tokens.count)}
                    <small> tok body</small>
                  </>
                ) : undefined
              }
              tone={n.load === "never" ? "dead" : undefined}
              onClick={() => showNode(n.id)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Files the agent reads only if it follows a link from what it has at start. */
export function LinkedShelf({ lines }: { lines: NonNullable<Report["linked"]> }) {
  const showNode = useUi((s) => s.showNode);
  if (lines.length === 0) return null;
  const total = lines.reduce((sum, line) => sum + (line.tokens ?? 0), 0);
  return (
    <section aria-labelledby="ld-linked" className="ld-sec">
      <SectionHeader
        id="ld-linked"
        title="Read when a link is followed"
        flavor="bench"
        aside={`${formatNumber(total)} tok in all, not counted at start`}
      />
      <ul className="ld-shelf">
        {lines.map((line) => (
          <li key={`${line.nodeId} ${line.reason}`}>
            <MiniCard
              kind={line.kind}
              name={line.name}
              sub={line.reason}
              right={
                line.tokens === null ? undefined : (
                  <>
                    {shortTokens(line.tokens)}
                    <small> tok</small>
                  </>
                )
              }
              onClick={() => showNode(line.nodeId)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Hooks of the vendor: they run outside the context window and cost no tokens. */
export function HookShelf({
  hooks,
  coverage,
  sessions,
}: {
  hooks: readonly IRNode[];
  coverage: ReadonlyMap<string, CoverageRow>;
  sessions: number;
}) {
  const showNode = useUi((s) => s.showNode);
  if (hooks.length === 0) return null;
  return (
    <section aria-labelledby="ld-hooks" className="ld-sec">
      <SectionHeader
        id="ld-hooks"
        title="Hooks"
        flavor="triggers"
        aside="run outside the context window: 0 tokens"
      />
      <ul className="ld-shelf">
        {hooks.map((h) => {
          const row = coverage.get(h.id);
          const command =
            h.kind === "hook" && h.handler.type === "command" ? h.handler.command : "";
          const use = !sessions
            ? "no sessions"
            : !row?.observable
              ? "logs can't show it"
              : row.uses === 0
                ? `never fired · 0 / ${sessions} sessions`
                : `fired ${row.partial ? "≥" : ""}${row.uses}× · ${row.sessions}/${sessions} sessions`;
          return (
            <li key={h.id}>
              <MiniCard
                kind="hook"
                name={nodeDisplayName(h)}
                sub={command ? `${command} · ${use}` : use}
                right="0 tok"
                tone={sessions && row?.observable && row.uses === 0 ? "dead" : undefined}
                onClick={() => showNode(h.id)}
                title={h.name}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Components the logs used that the config lacks; each opens the session where it was seen. */
export function GhostShelf({ ghosts }: { ghosts: CoverageResult["unbound"] }) {
  const showSession = useUi((s) => s.showSession);
  if (ghosts.length === 0) return null;
  return (
    <section aria-labelledby="ld-ghosts" className="ld-sec">
      <SectionHeader
        id="ld-ghosts"
        title="Used, not in config"
        aside={
          <>
            seen in sessions <OriginTag origin="logs" />
          </>
        }
      />
      <ul className="ld-shelf">
        {ghosts.map((g) => (
          <li key={`${g.kind}/${g.name}`}>
            <MiniCard
              kind={g.kind}
              name={g.name}
              tone="ghost"
              sub={`${kindLabel(g.kind)} · not in config · ${plural(g.sessions, "session")}`}
              right={`${g.uses}×`}
              title="Open the session where it was used"
              label={`${g.kind} ${g.name}, not in config, used ${g.uses} times: open the session where it was used`}
              onClick={() => showSession({ vendor: g.vendor, sessionId: g.example.sessionId })}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
