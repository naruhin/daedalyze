/** What in the session is worth a second look (`sessions/hints`): the hints of the Live screen. */
import type { SessionRef } from "@daedalyze/server/protocol";
import { useRpc } from "../../api.ts";
import { ErrorView, OriginTag, SectionHeader } from "../../ui/index.ts";
import { rel } from "./Timeline.tsx";

export function SessionHints({
  session,
  start,
  selected,
  onSelect,
  agentName,
}: {
  session: SessionRef;
  /** Start of the session, for the time of a hint. */
  start: string;
  selected: number;
  onSelect: (event: number) => void;
  agentName: (path: readonly string[]) => string;
}) {
  const query = useRpc("sessions/hints", { vendor: session.vendor, sessionId: session.sessionId });
  const hints = query.data?.hints ?? [];
  // Most sessions have none: then the page says nothing about them.
  if (!query.isError && hints.length === 0) return null;
  return (
    <section className="ss-section" aria-labelledby="ss-hints">
      <SectionHeader
        id="ss-hints"
        title="Worth a second look"
        aside={
          <>
            a click shows the event that brought it <OriginTag origin="logs" />
          </>
        }
      />
      {query.isError ? (
        <ErrorView error={query.error} retry={() => void query.refetch()} />
      ) : (
        <ul className="ss-hints" aria-label="Hints">
          {hints.map((h) => (
            <li className="ss-hint" key={`${h.event} ${h.kind} ${h.title}`}>
              <button
                type="button"
                aria-current={h.event === selected ? "true" : undefined}
                onClick={() => onSelect(h.event)}
              >
                <span className="ss-hint-t">{rel(Date.parse(h.ts) - Date.parse(start))}</span>
                <span className="ss-hint-x">
                  <b>{h.title}</b>
                  {h.agentPath.length > 1 && (
                    <span className="ss-hint-a">{agentName(h.agentPath)}</span>
                  )}
                  <span className="ss-hint-d">{h.advice}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
