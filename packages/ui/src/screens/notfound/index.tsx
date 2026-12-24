/**
 * Not found (`route: "notfound"`, `missing`; the item and session screens
 * render it for an id the data lacks, with `what` and `id`). As in the
 * Loadout concept: Back, what was asked for, the way home, and a search
 * field already filled with the last part of the id, listing matches.
 */
import { type KeyboardEvent, useMemo, useState } from "react";
import { useReload, useRpc } from "../../api.ts";
import { kindColor } from "../../components.tsx";
import { shortId } from "../../format.ts";
import {
  agentLabel,
  kindLabel,
  type NamedNode,
  nodeDisplayName,
  sessionFacts,
  sessionName,
  vendorLabel,
} from "../../labels.ts";
import { matchEntries, type PaletteEntry } from "../../shell/Palette.tsx";
import { ROUTE_TITLES, useUi } from "../../store.ts";
import { Button, Icon, Panel, SectionHeader } from "../../ui/index.ts";
import "./notfound.css";

/** At most this many matches are listed. */
const SHOWN = 12;

/** What kind of thing a missing id or link names: `Item`, `Session` or `Page`. */
export function whatIsMissing(asked: string): string {
  const s = asked.replace(/^[#/]+/, "");
  if (/^item\b/.test(s) || /^[\w.-]+:[a-zA-Z]+:/.test(s)) return "Item";
  if (/^session\b/.test(s)) return "Session";
  return "Page";
}

/** The name-like last part of an id or link, to search for. */
export const guessOf = (asked: string): string =>
  asked
    .split(/[:/#?]/)
    .filter(Boolean)
    .pop() ?? "";

/** Components, agents, sessions and screens to jump to. */
function useTargets(): PaletteEntry[] {
  const ir = useRpc("workspace/ir");
  const contexts = useRpc("context/list");
  const sessions = useRpc("sessions/list", { limit: 500 });
  return useMemo(() => {
    const ui = useUi.getState;
    const out: PaletteEntry[] = [];
    for (const node of ir.data?.nodes ?? []) {
      out.push({
        id: `node:${node.id}`,
        group: "Components",
        title: nodeDisplayName(node as NamedNode),
        sub: `${kindLabel(node.kind)} · ${vendorLabel(node.vendor)} · ${node.source.file}`,
        icon: node.kind,
        color: kindColor(node.kind),
        run: () => ui().showNode(node.id),
      });
    }
    for (const c of contexts.data?.contexts ?? []) {
      out.push({
        id: `agent:${c.vendor}/${c.agent ?? ""}`,
        group: "Agents",
        title: agentLabel(c.agent),
        sub: `${vendorLabel(c.vendor)} · context at start`,
        icon: "agent",
        color: "var(--dz-kind-agent)",
        run: () => ui().showContext({ vendor: c.vendor, agent: c.agent }),
      });
    }
    for (const s of sessions.data?.sessions ?? []) {
      out.push({
        id: `session:${s.vendor}/${s.sessionId}`,
        group: "Sessions",
        title: sessionName(s),
        sub: `${sessionFacts(s)} · ${s.sessionId} · ${shortId(s.sessionId)}`,
        icon: "session",
        color: "var(--dz-fg-2)",
        run: () => ui().showSession({ vendor: s.vendor, sessionId: s.sessionId }),
      });
    }
    for (const route of ["context", "structure", "sessions", "live", "vendors", "map"] as const) {
      out.push({
        id: `screen:${route}`,
        group: "Go to",
        title: ROUTE_TITLES[route],
        sub: "screen",
        icon: "screen",
        color: "var(--dz-accent-text)",
        run: () => ui().showScreen(route),
      });
    }
    return out;
  }, [ir.data, contexts.data, sessions.data]);
}

export function NotFoundScreen({ what, id }: { what?: string; id?: string }) {
  const missing = useUi((s) => s.missing);
  const back = useUi((s) => s.back);
  const canBack = useUi((s) => s.history.length > 0);
  const showContext = useUi((s) => s.showContext);
  const reload = useReload();
  const asked = id ?? missing ?? "";
  const kind = what ?? whatIsMissing(asked);
  const [query, setQuery] = useState(() => guessOf(asked));
  const targets = useTargets();
  const found = useMemo(
    () => (query.trim() ? matchEntries(targets, query).slice(0, SHOWN) : []),
    [targets, query],
  );

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && found[0]) {
      e.preventDefault();
      found[0].run();
    }
    if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
    }
  };

  return (
    <div className="dz-page">
      <div className="dz-stage dz-nf">
        {canBack && (
          <button type="button" className="dz-nf-back" onClick={back}>
            <Icon name="back" size={14} /> Back
          </button>
        )}
        <header>
          <div className="dz-eyebrow">{kind} not found</div>
          <h1 tabIndex={-1}>This {kind.toLowerCase()} is not in the current data</h1>
          {asked && <p className="dz-mono dz-nf-id">{asked}</p>}
        </header>
        <div className="dz-nf-acts">
          <Button onClick={() => showContext()}>Go to Context</Button>
          <Button
            kind="secondary"
            disabled={reload.isPending}
            onClick={() => reload.mutate()}
            title="Read the harness files again: it may have been added since"
          >
            {reload.isPending ? "Reloading…" : "Reload config"}
          </Button>
        </div>
        <SectionHeader title={<label htmlFor="dz-nf-q">Find it</label>} />
        <div className="dz-nf-field">
          <input
            id="dz-nf-q"
            type="search"
            className="dz-nf-input"
            value={query}
            placeholder="Type a name…"
            autoComplete="off"
            spellCheck={false}
            aria-controls="dz-nf-list"
            aria-describedby="dz-nf-hint"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            // biome-ignore lint/a11y/noAutofocus: the page exists to search; the heading names it
            autoFocus
          />
          {query && (
            <button
              type="button"
              className="dz-nf-clear"
              aria-label="Clear the search"
              onClick={() => setQuery("")}
            >
              <Icon name="x" size={16} />
            </button>
          )}
        </div>
        <p id="dz-nf-hint" className="sr-only">
          Enter opens the first match.
        </p>
        <ul id="dz-nf-list" className="dz-nf-list" aria-label="Matches">
          {query.trim() === "" ? (
            <li className="dz-nf-none">Type a component, agent, session or file name.</li>
          ) : found.length === 0 ? (
            <li className="dz-nf-none">No match in the current data.</li>
          ) : (
            found.map((e) => (
              <li key={e.id}>
                <Panel
                  as="button"
                  className="dz-nf-hit"
                  style={{ "--k": e.color } as React.CSSProperties}
                  onClick={e.run}
                >
                  <span className="dz-nf-ic" aria-hidden="true">
                    <Icon name={e.icon} size={18} />
                  </span>
                  <b>{e.title}</b>
                  <span className="dz-nf-group">{e.group}</span>
                  <span className="dz-nf-sub">{e.sub}</span>
                </Panel>
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  );
}
