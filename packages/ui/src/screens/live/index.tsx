/**
 * Live (`route: "live"`): a session that runs now, on the graph of its
 * harness. Without a session the running ones are listed, with a wait for the
 * next one; with it the canvas shows every call as it is logged, next to it
 * the context, the feed and the components by tokens. It only watches: the
 * session cannot be controlled from here, and nothing of it is stored. A
 * session that has ended is played from its start on the same screen; one that
 * runs can be paused, wound back and brought to the present again.
 */
import type { LiveCrew, LiveSessionInfo, SessionRef } from "@daedalyze/server/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Popover } from "radix-ui";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { useRpc, useTransport } from "../../api.ts";
import { formatNumber, plural, shortId, shortTokens } from "../../format.ts";
import {
  automaticName,
  kindLabel,
  sessionFacts,
  sessionName,
  shortDateTime,
  vendorLabel,
} from "../../labels.ts";
import { shown, tellHost, useHost } from "../../shell/host.ts";
import { useRoomNotice, useSlowNotice, useStuckNotice } from "../../shell/notices.ts";
import { SessionLabelButtons } from "../../shell/SessionName.tsx";
import { NOTICE_KINDS, type NoticeKind, useUi } from "../../store.ts";
import {
  Button,
  EmptyState,
  ErrorView,
  Icon,
  KindIcon,
  LinkButton,
  Loading,
  OriginTag,
  PlaceLink,
  Segmented,
} from "../../ui/index.ts";
import { durationOf, formatDuration } from "../sessions/list.ts";
import { type Alert, alertsOf, alertsOfWorks } from "./alerts.ts";
import { AlertPills, DetailLevel, Doors, Finder, LookMenu, Zoom } from "./Controls.tsx";
import { type Detail, lasting, storeDetail, storedDetail } from "./detail.ts";
import { useLiveFeed } from "./feed.ts";
import {
  countText,
  crewText,
  type ListView,
  moodOf,
  roughly,
  statusText,
  storedView,
  storeView,
  withShort,
} from "./isles.ts";
import { LiveCanvas, type Move, PART_TOKEN } from "./LiveCanvas.tsx";
import { LOOKS, type LookInfo, storedLook, storeLook } from "./looks/index.ts";
import {
  agentState,
  contextParts,
  fullness,
  type Headroom,
  headroomOf,
  isActive,
  type LiveNode,
  type NodeKey,
  openCalls,
  type Row,
  runsAround,
  shownRun,
} from "./model.ts";
import { PlayerBar } from "./PlayerBar.tsx";
import { type Player, usePlayer, type View } from "./player.ts";
import { type MapIsle, SessionMap } from "./SessionMap.tsx";
import { useSound } from "./sound/index.ts";
import { MAIN } from "./sound/score.ts";
import {
  callLine,
  callText,
  callTokens,
  clock,
  duration,
  hintText,
  isUntold,
  repoPath,
  rowText,
  STATE_TEXT,
  shortPath,
  tintOf,
  untoldText,
  waitText,
} from "./text.ts";
import { type Work, worksOf } from "./works.ts";
import "../graph/graph.css";
import { MiddleCut } from "../../ui/MiddleCut.tsx";
import "./live.css";

/** How often the list of running sessions is read while it is on screen. */
const LIST_MS = 2000;
/** Lines of the feed on screen; the rest is on the session page after an import. */
const FEED_ROWS = 200;

const keyOf = (s: SessionRef) => `${s.vendor}/${s.sessionId}`;

function useLiveList(enabled = true) {
  const transport = useTransport();
  return useQuery({
    queryKey: ["live/list"],
    queryFn: ({ signal }) => transport.request("live/list", undefined, signal),
    enabled,
    staleTime: 0,
    refetchInterval: LIST_MS,
  });
}

/** What the listed sessions have called so far, read as often as the list. */
function useCrews(): ReadonlyMap<string, LiveCrew> | undefined {
  const transport = useTransport();
  const client = useQueryClient();
  const queryKey = ["live/crews"];
  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const before = client.getQueryData<Map<string, LiveCrew>>(queryKey);
      const { crews } = await transport.request("live/crews", undefined, signal);
      return new Map(crews.map((c) => [keyOf(c), withShort(c, before?.get(keyOf(c)))]));
    },
    staleTime: 0,
    refetchInterval: LIST_MS,
  }).data;
}

/** The time, a step a second while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

export function LiveScreen() {
  const live = useUi((s) => s.live);
  if (live === "new") return <Waiting />;
  if (live) return <Followed key={keyOf(live)} target={live} />;
  return <Picker />;
}

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="dz-page">
      <div className="dz-stage">{children}</div>
    </div>
  );
}

function Hero({
  title,
  meta,
  actions,
  replay,
}: {
  title: string;
  meta: ReactNode;
  actions?: ReactNode;
  /** A session that has ended. */
  replay?: boolean;
}) {
  return (
    <header className="dz-hero">
      <div className="min-w-0">
        <div className="dz-eyebrow">Sessions · {replay ? "replay" : "live"}</div>
        <h1 tabIndex={-1}>{title}</h1>
        <div className="dz-meta max-w-[110ch]">{meta}</div>
      </div>
      {actions && <div className="dz-gswitches">{actions}</div>}
    </header>
  );
}

// ---------- the list ----------

/** The vendor's title, which may retell the prompt, else vendor and id. */
const plainTitle = (s: LiveSessionInfo): string =>
  s.name || `${vendorLabel(s.vendor)} ${shortId(s.sessionId)}`;

const titleOf = (s: LiveSessionInfo): string => s.label?.name || plainTitle(s);

/** The directory below the root of the repository, when it works in one. */
function placeOf(s: LiveSessionInfo, root: string | undefined): string | undefined {
  const where = repoPath(s.cwd, root);
  return where !== root?.replaceAll("\\", "/") && where !== s.cwd ? where : undefined;
}

function SessionRow({ s, now }: { s: LiveSessionInfo; now: number }) {
  const root = useRpc("initialize").data?.root;
  const { terminal } = useHost();
  const facts = [
    vendorLabel(s.vendor),
    s.name || s.label?.name ? shortId(s.sessionId) : undefined,
    s.entrypoint,
    placeOf(s, root),
  ].filter(Boolean);
  return (
    <li className="lv-session-row">
      <PlaceLink
        className="lv-session"
        place={{ route: "live", live: { vendor: s.vendor, sessionId: s.sessionId } }}
      >
        <i className="lv-dot" data-status={s.status} aria-hidden="true" />
        <span className="lv-session-main">
          <b>
            <MiddleCut text={titleOf(s)} />
          </b>
          <small>{facts.join(" · ")}</small>
        </span>
        <span className="lv-session-side">
          <span>{statusText(s)}</span>
          {s.startedAt && <small>open for {duration(now - Date.parse(s.startedAt))}</small>}
        </span>
      </PlaceLink>
      {terminal && <TerminalButton session={s.sessionId} />}
    </li>
  );
}

/** The page around this one shows the terminal the session runs in. */
function TerminalButton({ session }: { session: string }) {
  return (
    <Button
      kind="secondary"
      title="Shows the terminal this session runs in"
      onClick={() => tellHost({ type: "live:terminal", session })}
    >
      Terminal
    </Button>
  );
}

const NOTICE_LABEL: Record<NoticeKind, string> = {
  turn: "Finished its turn",
  asks: "Needs a permission or an answer",
  ended: "Ended in the middle of its work",
  stuck: "May be stuck",
  compaction: "Is close to a compaction",
};
/** The log of a session is followed only while it is open here. */
const OF_THE_OPEN_ONE: readonly NoticeKind[] = ["stuck", "compaction"];

/** The switches of the notices, one per event; nothing where the shell has none. */
function NoticesButton() {
  const { notices } = useTransport();
  const chosen = useUi((s) => s.liveNotices);
  const set = useUi((s) => s.setLiveNotice);
  const [refused, setRefused] = useState(false);
  if (!notices) return null;
  const on = notices.allowed() ? chosen : [];
  const toggle = async (kind: NoticeKind, wanted: boolean) => {
    if (wanted && !(await notices.allow())) return setRefused(true);
    setRefused(false);
    set(kind, wanted);
  };
  return (
    <Popover.Root>
      <Popover.Trigger
        className="dz-btn dz-motion dz-secondary"
        data-kind="secondary"
        title="Choose what you want to hear of running sessions while you look elsewhere"
      >
        {on.length > 0 ? `Notify me: ${on.length} on` : "Notify me"}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="dz-blade dz-termbox lv-notices"
          aria-label="Notices"
          align="end"
          sideOffset={6}
          collisionPadding={10}
        >
          <b>While I look elsewhere, tell me when a session</b>
          {NOTICE_KINDS.map((kind) => (
            <label key={kind}>
              <input
                type="checkbox"
                checked={on.includes(kind)}
                onChange={(e) => void toggle(kind, e.target.checked)}
              />
              <span>
                {NOTICE_LABEL[kind]}
                {OF_THE_OPEN_ONE.includes(kind) && <small> (the open session only)</small>}
              </span>
            </label>
          ))}
          {refused && (
            <p role="alert">
              The browser does not let this page show notifications: allow them in its settings for
              this site.
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const SAID_BY_ISLANDS = [
  "a machine = a component it has called; larger, with more boxes = more calls",
  "a belt with cargo = a call runs",
  "the mill turns = works",
  "the beam goes round, ! or ? = stopped until you answer",
  "the lamp is lit = finished, your turn",
  "dark, zz = your turn for more than an hour",
];
const SAID_BY_AGENTS = [
  "around it = what it has called most: tools, MCP servers, skills, subagents; larger = more calls",
  "a moving link = a call runs",
  "arcs run around it = works",
  "a beacon, ! or ? = stopped until you answer",
  "✓ = finished, your turn",
  "faint, zz = your turn for more than an hour",
];

/** The sessions of the list as islands, and those that only the page around this one knows. */
function MapOfSessions({
  sessions,
  elsewhere,
  now,
}: {
  sessions: readonly LiveSessionInfo[];
  elsewhere: readonly LiveSessionInfo[];
  now: number;
}) {
  const showLive = useUi((s) => s.showLive);
  const root = useRpc("initialize").data?.root;
  const [look, setLook] = useState(storedLook);
  const crews = useCrews();
  const isles = [...sessions, ...elsewhere]
    // The oldest first: a new island does not move the others.
    .sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""))
    .map((s): MapIsle => {
      const away = elsewhere.includes(s);
      const since = s.since ? roughly(now - Date.parse(s.since)) : "";
      const { vendor, sessionId } = s;
      const crew = crews?.get(keyOf(s));
      const none = s.started ? undefined : { calls: 0, members: [] };
      return {
        key: keyOf(s),
        mood: moodOf(s, now),
        crew: crew ?? none,
        title: titleOf(s),
        state: [statusText(s), since].filter(Boolean).join(" · "),
        facts: [
          crew && crewText(crew),
          vendor === "claude-code" ? undefined : vendorLabel(vendor),
          away ? s.cwd : placeOf(s, root),
        ]
          .filter(Boolean)
          .join(" · "),
        hint: away
          ? "Its log is not read here: shows its terminal"
          : crew?.members.map((m) => `${m.label}: ${formatNumber(m.uses)}`).join("\n"),
        onOpen: () =>
          away
            ? tellHost({ type: "live:terminal", session: sessionId })
            : showLive({ vendor, sessionId }),
      };
    });
  return (
    <>
      <div className="lv-tools">
        <LookMenu
          look={look}
          onChange={(name) => {
            setLook(name);
            storeLook(name);
          }}
        />
      </div>
      <SessionMap isles={isles} look={look} />
      <div className="dz-mlegend">
        <b>{countText(isles.map((s) => s.mood))}</b>
        {(look === "blocks" ? SAID_BY_ISLANDS : SAID_BY_AGENTS).map((words) => (
          <span key={words}>{words}</span>
        ))}
      </div>
    </>
  );
}

/** Running sessions the page around this one has told of and the list does not have. */
function useElsewhere(listed: readonly LiveSessionInfo[]): readonly LiveSessionInfo[] {
  const { terminal, sessions } = useHost();
  const known = new Set(listed.map(keyOf));
  return terminal ? sessions.filter((s) => !known.has(keyOf(s))) : [];
}

function Picker() {
  const list = useLiveList();
  const [view, setView] = useState(storedView);
  const now = useNow(true);
  const wait = (
    <LinkButton kind="secondary" place={{ route: "live", live: "new" }}>
      Wait for a new session
    </LinkButton>
  );
  const sessions = list.data?.sessions ?? [];
  const elsewhere = useElsewhere(sessions);
  const some = sessions.length + elsewhere.length > 0;
  const onMap = some && view === "map";
  return (
    <Page>
      <Hero
        title="Live"
        meta="Sessions running in this repository. Open one to watch its calls on the graph of the harness, or wait for a new one. Daedalyze only reads the log: the session is not touched, and nothing of it is stored."
        actions={
          <>
            {some && (
              <Segmented<ListView>
                label="Show the sessions as"
                value={view}
                options={[
                  { value: "list", label: "List" },
                  { value: "map", label: "Map" },
                ]}
                onChange={(next) => {
                  setView(next);
                  storeView(next);
                }}
              />
            )}
            <NoticesButton />
            {(sessions.length > 0 || onMap) && wait}
          </>
        }
      />
      {list.error && !list.data ? (
        <ErrorView error={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading what="the running sessions" />
      ) : onMap ? (
        <MapOfSessions sessions={sessions} elsewhere={elsewhere} now={now} />
      ) : sessions.length === 0 ? (
        <EmptyState
          icon="live"
          title="No session is running here"
          hint={`Start ${(list.data?.vendors ?? []).map(vendorLabel).join(" or ") || "a session"} in this repository and it appears in this list, at the latest with its first prompt.`}
          actions={wait}
        />
      ) : (
        <ul className="lv-sessions" aria-label="Running sessions">
          {sessions.map((s) => (
            <SessionRow key={keyOf(s)} s={s} now={now} />
          ))}
        </ul>
      )}
      <Recent running={sessions} />
    </Page>
  );
}

/** Imported sessions to play again. */
const RECENT = 5;

function Recent({ running }: { running: readonly LiveSessionInfo[] }) {
  const recent = useRpc("sessions/list", { limit: RECENT + running.length });
  const live = new Set(running.map(keyOf));
  const sessions = (recent.data?.sessions ?? []).filter((s) => !live.has(keyOf(s)));
  if (sessions.length === 0) return null;
  return (
    <section className="lv-recent" aria-label="Replay a session">
      <h2>Replay a session</h2>
      <p>Played from its start on the same graph.</p>
      <ul className="lv-sessions">
        {sessions.slice(0, RECENT).map((s) => (
          <li key={keyOf(s)}>
            <PlaceLink
              className="lv-session"
              place={{ route: "live", live: { vendor: s.vendor, sessionId: s.sessionId } }}
            >
              <i className="lv-dot" aria-hidden="true" />
              <span className="lv-session-main">
                <b>
                  <MiddleCut text={sessionName(s)} />
                </b>
                <small>
                  {sessionFacts(s)} · {shortId(s.sessionId)}
                </small>
              </span>
              <span className="lv-session-side">
                <small>{formatDuration(durationOf(s))}</small>
              </span>
            </PlaceLink>
          </li>
        ))}
      </ul>
      <LinkButton kind="text" size="sm" place={{ route: "sessions" }}>
        All sessions
      </LinkButton>
    </section>
  );
}

/** Waits for a session that was not running when the wait began, and follows it. */
function Waiting() {
  const list = useLiveList();
  const attach = useUi((s) => s.attachLive);
  const since = useUi((s) => s.since);
  const known = useRef<Set<string> | undefined>(undefined);
  const sessions = list.data?.sessions;
  // A list read before this screen opened is no start line.
  const fresh = list.isFetchedAfterMount;
  useEffect(() => {
    if (!sessions || !fresh) return;
    known.current ??= new Set(
      sessions
        .filter((s) => since === undefined || !(Date.parse(s.startedAt ?? "") >= since))
        .map(keyOf),
    );
    const next = sessions.find((s) => !known.current?.has(keyOf(s)));
    if (next) attach({ vendor: next.vendor, sessionId: next.sessionId });
  }, [sessions, fresh, since, attach]);
  const vendors = (list.data?.vendors ?? []).map(vendorLabel).join(" or ");
  return (
    <Page>
      <Hero
        title="Waiting for a new session"
        meta="The next session started in this repository opens here by itself."
        actions={
          <LinkButton kind="secondary" place={{ route: "live" }}>
            Running sessions
          </LinkButton>
        }
      />
      {list.error && !list.data ? (
        <ErrorView error={list.error} retry={() => void list.refetch()} />
      ) : (
        <div className="lv-wait" role="status">
          <span className="lv-radar" aria-hidden="true" />
          <span>
            Start {vendors || "a session"} in this repository. In a session that already runs,{" "}
            <code>/clear</code> starts a new one too.
          </span>
        </div>
      )}
    </Page>
  );
}

// ---------- one session ----------

function Followed({ target }: { target: SessionRef }) {
  const structure = useRpc("structure/get");
  if (structure.error) {
    return (
      <Page>
        <Hero title="Live" meta="The harness of this repository could not be read." />
        <ErrorView error={structure.error} retry={() => void structure.refetch()} />
      </Page>
    );
  }
  if (!structure.data) {
    return (
      <Page>
        <Hero title="Live" meta={vendorLabel(target.vendor)} />
        <Loading what="the harness" />
      </Page>
    );
  }
  return <Session target={target} structure={structure.data} />;
}

type Pane = "graph" | "details";
type Side = "feed" | "nodes" | "hints";

function Session({
  target,
  structure,
}: {
  target: SessionRef;
  structure: Parameters<typeof useLiveFeed>[1];
}) {
  const commands = useUi((s) => s.liveCommands);
  const feed = useLiveFeed(target, structure, commands);
  useStuckNotice(feed);
  useRoomNotice(feed);
  const player = usePlayer(feed);
  const { model, session, phase } = player;
  const { past } = feed;
  // A session that has ended may be imported: then it has a name of its own there.
  const imported = useRpc("sessions/get", target, { enabled: feed.phase === "ended" }).data;
  // The seconds of a wait; while it is played the player renders.
  useNow(player.edge && (phase === "following" || phase === "loading"));
  const now = player.clock();
  const [selected, setSelected] = useState<NodeKey>();
  const [side, setSide] = useState<Side>("feed");
  /** Which half a narrow panel shows. */
  const [pane, setPane] = useState<Pane>("graph");
  const [move, setMove] = useState<Move>();
  const [detail, setDetail] = useState(storedDetail);
  const [look, setLook] = useState(storedLook);
  const limits = useRpc("live/limits", { vendor: target.vendor }).data?.limits;
  const ui = useUi.getState;
  const host = useHost();
  const works = worksOf(host.groups, target.sessionId);
  // What needs the user is a matter of now, not of a moment played again.
  const needs = player.edge && phase === "following" ? alertsOf(model, session, now) : [];
  const alerts = [...needs, ...alertsOfWorks(works)];
  useSlowNotice(target, needs);
  useHostAlerts(target.sessionId, needs, now);
  useWantedMoment(player, target.sessionId);
  const sound = useSound(look, model, session, now, player.frozen);

  if (phase === "gone") {
    return (
      <Page>
        <Hero title="Live" meta={`${vendorLabel(target.vendor)} session ${target.sessionId}`} />
        <EmptyState
          icon="live"
          title="This session was not found"
          hint="It does not run in this repository, and neither its log nor an import of it is here."
          actions={
            <>
              <LinkButton place={{ route: "live" }}>Running sessions</LinkButton>{" "}
              <LinkButton kind="secondary" place={{ route: "sessions" }}>
                Sessions
              </LinkButton>
            </>
          }
        />
      </Page>
    );
  }

  const node = selected ? model.nodes.get(selected) : undefined;
  const choose = (next: Detail) => {
    setDetail(next);
    storeDetail(next);
  };
  const flyTo = (key: Alert["key"]) => {
    if (!key.startsWith("w:")) setSelected(key as NodeKey);
    setMove({ key });
  };
  const openWork = (work: Work) => tellHost({ type: "live:open", id: work.id });
  const untold = untoldText(vendorLabel(target.vendor), session?.untold);
  const openPage = (key: NodeKey) => {
    const n = model.nodes.get(key);
    if (n?.nodeId) ui().showNode(n.nodeId);
    else if (n?.main) ui().showContext({ vendor: target.vendor, agent: null });
  };
  const start = session?.startedAt ?? model.startedAt;
  const running = feed.phase === "following";
  const label = running ? session?.label : (imported?.label ?? undefined);
  const automatic =
    session?.name ||
    (imported?.summary && automaticName({ ...imported.session, summary: imported.summary })) ||
    (session ? plainTitle(session) : `Session ${shortId(target.sessionId)}`);
  const until = player.edge && phase === "ended" && model.lastAt ? Date.parse(model.lastAt) : now;
  return (
    <Page>
      <Hero
        replay={past}
        title={label?.name || automatic}
        meta={
          <>
            <StateLine feed={player} now={now} />
            <span className="lv-facts">
              {[
                vendorLabel(target.vendor),
                past && start ? shortDateTime(start) : undefined,
                model.model,
                start ? duration(until - Date.parse(start)) : undefined,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </>
        }
        actions={
          <>
            {(running || imported) && (
              <SessionLabelButtons
                size="md"
                session={{ ...target, own: label?.name, automatic }}
                pinned={label?.pinned ?? false}
              />
            )}
            {past && (
              <LinkButton kind="secondary" place={{ route: "session", session: target }}>
                Session page
              </LinkButton>
            )}
            {feed.phase === "following" && <NoticesButton />}
            {running && host.terminal && <TerminalButton session={target.sessionId} />}
            <LinkButton kind="secondary" place={{ route: "live" }}>
              Running sessions
            </LinkButton>
          </>
        }
      />
      {phase === "ended" && !past && <Ended target={target} startedAt={start} />}
      {feed.error && (
        <p className="lv-note" role="status">
          <span className="dz-glyph" data-level="warn" aria-hidden="true" /> No answer from the
          server, trying again: {feed.error.message}
        </p>
      )}
      {untold && <p className="lv-note">{untold}</p>}
      <Totals feed={player} now={now} />
      <Segmented<Pane>
        label="Part of the screen"
        className="lv-panes"
        size="sm"
        value={pane}
        options={[
          { value: "graph", label: "Graph" },
          { value: "details", label: "Context and feed" },
        ]}
        onChange={setPane}
      />
      <div className="lv-body" data-pane={pane}>
        <div className="lv-graph">
          <div className="lv-tools">
            <LookMenu
              look={look}
              onChange={(name) => {
                setLook(name);
                storeLook(name);
              }}
            />
            {sound.has && (
              <button
                type="button"
                className="lv-sound"
                aria-pressed={sound.on}
                title={
                  sound.alarm
                    ? "Whoever has a call is heard, and so is a compaction; else no sound"
                    : "Whoever has a call is heard; no calls, no sound"
                }
                onClick={() => sound.turn(!sound.on)}
              >
                <Icon name={sound.on ? "sound" : "mute"} size={16} />
                {sound.on ? "Sound on" : "Sound off"}
              </button>
            )}
          </div>
          {phase === "loading" ? (
            <Loading what="the session" />
          ) : (
            <div className="lv-canvas">
              <LiveCanvas
                feed={player}
                selected={node?.key}
                onSelect={(key) => {
                  setSelected(key);
                  const played = key && model.nodes.get(key);
                  if (played) sound.play(played.key, played.main ? MAIN : played.kind);
                }}
                onOpen={openPage}
                move={move}
                look={look}
                detail={detail}
                alerts={alerts}
                works={works}
                fill={limits ? fullness(model, session, now, limits) : 0}
                onWork={openWork}
              />
              <div className="lv-over" data-over="top">
                <Finder model={model} session={session} onFind={flyTo} />
                <DetailLevel model={model} detail={detail} onChange={choose} />
              </div>
              <AlertPills alerts={alerts} onShow={(a) => flyTo(a.key)} />
              <Zoom onMove={setMove} />
              <Doors
                works={works}
                look={LOOKS.find((l) => l.value === look) as LookInfo}
                onOpen={openWork}
              />
            </div>
          )}
          {phase !== "loading" && <PlayerBar player={player} />}
          <Legend look={LOOKS.find((l) => l.value === look)} />
        </div>
        <aside className="lv-side" aria-label="Session details">
          {node ? (
            <NodeDetails
              feed={player}
              node={node}
              now={now}
              onOpen={() => openPage(node.key)}
              onHide={() => {
                setSelected(undefined);
                choose({ ...detail, off: new Set([...detail.off, lasting(node)]) });
              }}
              onClose={() => setSelected(undefined)}
            />
          ) : (
            <ContextPanel feed={player} nodeKey={model.mainKey} now={now} />
          )}
          <div className="lv-side-head">
            <Segmented<Side>
              label="Details"
              size="sm"
              value={side}
              options={[
                { value: "feed", label: "Feed" },
                { value: "nodes", label: "By tokens" },
                {
                  value: "hints",
                  label: model.hints.list.length ? `Hints ${model.hints.list.length}` : "Hints",
                },
              ]}
              onChange={setSide}
            />
            {side === "feed" && (
              <Button
                kind="secondary"
                size="sm"
                title="Commands, search patterns and URLs of the calls. Known secrets are cut out; nothing is stored."
                onClick={() => ui().setLiveCommands(!commands)}
              >
                {commands ? "Hide commands" : "Show commands"}
              </Button>
            )}
          </div>
          {side === "feed" ? (
            <FeedList feed={player} node={node?.key} now={now} onSelect={setSelected} />
          ) : side === "hints" ? (
            <HintList feed={player} onSelect={setSelected} onTime={(ts) => player.seekTime(ts)} />
          ) : (
            <NodeList feed={player} selected={node?.key} onSelect={setSelected} />
          )}
        </aside>
      </div>
    </Page>
  );
}

/**
 * Tells the page around this one what needs the user, at once and with every half minute.
 * Nobody watches a session that was left: its alerts are taken back.
 */
function useHostAlerts(session: string, alerts: readonly Alert[], now: number): void {
  const last = useRef(alerts);
  last.current = alerts;
  const news = `${alerts.map((a) => a.id).join()} ${alerts.length && Math.floor(now / 30_000)}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only with news
  useEffect(() => {
    const list = last.current.map(({ id, level, text }) => ({ id, level, text }));
    tellHost({ type: "live:alerts", session, alerts: list });
  }, [session, news]);
  useEffect(() => () => tellHost({ type: "live:alerts", session, alerts: [] }), [session]);
}

/** Goes to the moment the page around this one asked for, once the session is here. */
function useWantedMoment(player: Player, sessionId: string): void {
  const { wanted } = useHost();
  const ready = player.phase !== "loading" && !player.feed.partial;
  useEffect(() => {
    if (!ready || wanted?.session !== sessionId) return;
    shown();
    if (wanted.at) {
      player.pause();
      player.seekTime(wanted.at);
    } else if (player.feed.session?.running) player.toEdge();
  }, [ready, wanted, sessionId, player]);
}

const STATE_SAID: Record<string, string> = {
  busy: "The session works",
  idle: "The session waits for you",
  waiting: "The session asks you",
  off: "The session ended",
};

/** What the session does now, in words: the same the canvas shows around the main agent. */
function StateLine({ feed, now }: { feed: View; now: number }) {
  const { model, session } = feed;
  const root = useRpc("initialize").data?.root;
  let status: string = "busy";
  let text = "Connecting";
  if (session && !session.running) {
    status = "off";
    text = "Ended";
  } else if (session) {
    const { state } = agentState(model, model.mainKey, session, now);
    const calls = openCalls(model, session, now);
    const call = calls.at(0);
    status = state === "idle" ? "idle" : state === "asking" ? "waiting" : "busy";
    const asks = `${waitText(session)[0]?.toUpperCase()}${waitText(session).slice(1)}`;
    text =
      state === "asking"
        ? // With more calls open nothing tells which one it is about.
          session.waitingFor === "permission" && call && calls.length === 1
          ? `${asks}: ${callLine(model, call, root)}`
          : asks
        : state === "calling" && call
          ? `Running ${callLine(model, call, root)}${session.untold?.includes("waits") ? ", or asking you about it" : ""}`
          : state === "idle"
            ? model.totals.replies === 0
              ? "Work has not started yet"
              : "Waiting for you"
            : "Thinking";
  }
  return (
    <span className="lv-state">
      <i className="lv-dot" data-status={status} aria-hidden="true" />
      {text}
      {/* Said when the state changes, not with every call. */}
      <span className="sr-only" role="status">
        {STATE_SAID[status]}
      </span>
    </span>
  );
}

/** After the end: newer sessions, which `/clear` may have started, or a wait for the next. */
function Ended({ target, startedAt }: { target: SessionRef; startedAt: string | undefined }) {
  const list = useLiveList();
  const newer = (list.data?.sessions ?? []).filter(
    (s) => keyOf(s) !== keyOf(target) && (!startedAt || (s.startedAt ?? "") > startedAt),
  );
  return (
    <div className="lv-note">
      <span>The session ended; everything it logged is below.</span>
      {newer.slice(0, 2).map((s) => (
        <LinkButton key={keyOf(s)} size="sm" place={{ route: "live", live: s }}>
          Follow {titleOf(s).slice(0, 40)}
        </LinkButton>
      ))}
      <LinkButton kind="secondary" size="sm" place={{ route: "live", live: "new" }}>
        Wait for a new session
      </LinkButton>
    </div>
  );
}

function Totals({ feed, now }: { feed: View; now: number }) {
  const { model, session } = feed;
  const t = model.totals;
  const main = shownRun(model, model.mainKey, session, now);
  const subs = [...model.runs.values()].filter((r) => r.parent !== undefined);
  const active = subs.filter((r) => isActive(r, session, now)).length;
  const facts: [string, string, string?][] = [
    ["Context", main?.context === undefined ? "—" : formatNumber(main.context)],
    ["Written", formatNumber(t.output)],
    ["Replies", formatNumber(t.replies)],
    ["Calls", formatNumber(t.calls)],
    ["Failed", formatNumber(t.errors), t.errors > 0 ? "error" : undefined],
    ["Denied", formatNumber(t.denied), t.denied > 0 ? "warn" : undefined],
    ["Subagents", active > 0 ? `${subs.length} (${active} running)` : formatNumber(subs.length)],
    ["Compactions", formatNumber(t.compactions)],
  ];
  return (
    <dl className="lv-totals">
      {facts.map(([name, value, tone]) => (
        <div key={name} data-tone={tone}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const roomSource = (room: Headroom): string =>
  `Median of ${plural(room.compactions, "compaction")} of this model in ${
    room.own ? "this session" : "the imported sessions"
  }; the log does not have the limit itself. A compaction can come earlier`;

function ContextPanel({ feed, nodeKey, now }: { feed: View; nodeKey: NodeKey; now: number }) {
  const { model, session } = feed;
  const run = shownRun(model, nodeKey, session, now);
  const node = model.nodes.get(nodeKey);
  const parts = contextParts(run);
  const limits = useRpc("live/limits", { vendor: model.vendor }).data?.limits;
  const room = session?.running && limits ? headroomOf(model, run, limits) : undefined;
  return (
    <section className="lv-context" aria-label={`Context of ${node?.label ?? "the agent"}`}>
      <h2>
        Context of {node?.main ? "the main agent" : node?.label} <OriginTag origin="logs" />
      </h2>
      <div className="lv-big">
        {run?.context === undefined ? (
          <span className="text-muted">No reply yet</span>
        ) : (
          <>
            {formatNumber(run.context)} <small>tokens in the last request</small>
          </>
        )}
      </div>
      {parts.length > 0 && (
        <>
          <div className="lv-bar" aria-hidden="true">
            {parts.map((p) => (
              <i
                key={p.key}
                style={{ flexGrow: p.tokens, background: `var(${PART_TOKEN[p.key]})` }}
              />
            ))}
            {room && room.left > 0 && <i className="lv-room" style={{ flexGrow: room.left }} />}
          </div>
          <ul className="lv-parts">
            {parts.map((p) => (
              <li key={p.key}>
                <i aria-hidden="true" style={{ background: `var(${PART_TOKEN[p.key]})` }} />
                {p.label}
                <b>
                  {p.exact ? "" : "≈"}
                  {shortTokens(p.tokens)}
                </b>
              </li>
            ))}
          </ul>
        </>
      )}
      {room && (
        <p className="lv-hint" title={roomSource(room)}>
          {room.left > 0 ? (
            <>
              <b>≈{shortTokens(room.left)} left</b> before a compaction, usual at{" "}
              {shortTokens(room.limit)} (of {room.compactions}; some come earlier)
              {room.requests !== undefined &&
                `: about ${plural(room.requests, "request")} at the recent pace`}
            </>
          ) : (
            <>
              <b>Past {shortTokens(room.limit)}</b>, where a compaction is usual: it can come any
              time
            </>
          )}
        </p>
      )}
      {session?.running && limits && !room && run?.context !== undefined && (
        <p className="lv-hint">
          Room before a compaction: unknown, too few of {run.model ?? "this model"} in the imported
          sessions.
        </p>
      )}
      {node && node.peak > (run?.context ?? 0) && (
        <p className="lv-hint">Largest request so far: {formatNumber(node.peak)} tokens.</p>
      )}
    </section>
  );
}

function NodeDetails({
  feed,
  node,
  now,
  onOpen,
  onHide,
  onClose,
}: {
  feed: View;
  node: LiveNode;
  now: number;
  onOpen: () => void;
  onHide: () => void;
  onClose: () => void;
}) {
  const { model, session } = feed;
  const isAgent = node.kind === "agent";
  const { state, runs } = agentState(model, node.key, session, now);
  const est = node.estimated > 0;
  return (
    <section className="lv-context" aria-label={`Details of ${node.label}`}>
      <div className="dz-sd-head">
        <div className="min-w-0">
          <div className="dz-sd-kind">
            {node.tint === undefined ? (
              <KindIcon kind={node.kind} size={15} />
            ) : (
              <i className="lv-tint" style={{ "--tint": tintOf(node.tint) } as CSSProperties} />
            )}
            {node.main ? "Main agent" : isAgent ? "Subagent" : kindLabel(node.kind)}
          </div>
          <h2>{node.label}</h2>
        </div>
        <Button kind="text" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
      <dl className="dz-sd-facts">
        {isAgent && (
          <>
            <dt>Now</dt>
            <dd>
              {STATE_TEXT[state]}
              {runs > 1 ? `, ${runs} runs at once` : ""}
            </dd>
            <dt>Wrote</dt>
            <dd>{formatNumber(node.output)} tokens</dd>
          </>
        )}
        {!node.main && (
          <>
            <dt>{isAgent ? "Started" : "Used"}</dt>
            <dd>
              {node.uses > 0
                ? plural(node.uses, "time")
                : node.loaded
                  ? "in context from the start"
                  : isUntold(node, session)
                    ? `not known: ${vendorLabel(session?.vendor ?? "")} does not log hook runs`
                    : "not in this session"}
            </dd>
          </>
        )}
        {node.errors > 0 && (
          <>
            <dt>Failed</dt>
            <dd className="text-error">{node.errors}</dd>
          </>
        )}
        {node.denied > 0 && (
          <>
            <dt>Denied</dt>
            <dd className="text-warn">{node.denied}</dd>
          </>
        )}
        {node.tokens > 0 && (
          <>
            <dt>
              {isAgent ? "Results" : "Tokens"} <OriginTag origin={est ? "est" : "derived"} />
            </dt>
            <dd>{formatNumber(node.tokens)} added to the context</dd>
          </>
        )}
        {node.sent > 0 && (
          <>
            <dt>
              Sent <OriginTag origin="est" />
            </dt>
            <dd title="Every request sends the whole context again, most of it from the prompt cache">
              {formatNumber(node.sent)} over all requests that held it
            </dd>
          </>
        )}
      </dl>
      {isAgent && <ContextPanel feed={feed} nodeKey={node.key} now={now} />}
      {isAgent && <RunList feed={feed} node={node} now={now} />}
      <div className="dz-sd-actions">
        {(node.nodeId || node.main) && (
          <Button size="sm" onClick={onOpen}>
            {node.main ? "Open its context" : "Open component page"}
          </Button>
        )}
        {!node.main && (
          <Button
            kind="secondary"
            size="sm"
            title={
              isAgent
                ? "Takes it off the graph, with what only it used"
                : "Takes it and its links off the graph, in every session"
            }
            onClick={onHide}
          >
            Hide on the graph
          </Button>
        )}
      </div>
    </section>
  );
}

/** The runs of a subagent by name, those that go on first: the dots around its node. */
function RunList({ feed, node, now }: { feed: View; node: LiveNode; now: number }) {
  const { model, session } = feed;
  const runs = runsAround(model, node.key, session, now);
  if (runs.length === 0) return null;
  const rows = runs.map((run) => ({ run, going: isActive(run, session, now) }));
  rows.sort((a, b) => Number(b.going) - Number(a.going));
  return (
    <ul className="lv-runs" aria-label={`Runs of ${node.label}`}>
      {rows.map(({ run, going }) => {
        const call = [...run.pending].map((id) => model.calls.get(id)).find(Boolean);
        return (
          <li key={run.key} data-going={going ? "" : undefined}>
            <i
              className="lv-tint"
              data-calls={going && call ? "" : undefined}
              style={{ "--tint": tintOf(node.tint ?? 0) } as CSSProperties}
            />
            <span>{run.name ?? shortId(run.key.slice(run.key.lastIndexOf("#") + 1))}</span>
            <small>
              {!going ? "done" : call ? callText(model, call, undefined)[0] : "thinking"}
            </small>
            <b>{shortTokens(run.context)}</b>
          </li>
        );
      })}
    </ul>
  );
}

const running = (ms: number) => (ms < 1000 ? "running" : `running ${Math.floor(ms / 1000)}s`);

const ROW_ICON: Partial<Record<Row["kind"], string>> = {
  prompt: "command",
  reply: "agent",
  loaded: "instruction",
  compacted: "import",
  denied: "permission",
  error: "finding",
  start: "live",
  end: "live",
};

function FeedList({
  feed,
  node,
  now,
  onSelect,
}: {
  feed: View;
  /** Only the lines of this node. */
  node: NodeKey | undefined;
  now: number;
  onSelect: (key: NodeKey) => void;
}) {
  const { model, session } = feed;
  const root = useRpc("initialize").data?.root;
  const rows = node
    ? model.rows.filter((r) => !r.absorbed && (r.node === node || r.agent === node))
    : model.rows.filter((r) => !r.absorbed);
  const shown = rows.slice(-FEED_ROWS).reverse();
  const open = new Set(openCalls(model, session, now));
  if (shown.length === 0) {
    return (
      <p className="lv-hint">
        {node
          ? "Nothing in this session."
          : "Nothing logged yet: the feed fills with the first prompt."}
      </p>
    );
  }
  return (
    <ol className="lv-feed" aria-label="Feed, newest first">
      <li className="lv-feed-head" aria-hidden="true">
        <span className="lv-row-text">Newest first</span>
        <span className="lv-row-num">
          <i>wrote</i>
          <span className="lv-added">added</span>
          <small>took</small>
        </span>
      </li>
      {shown.map((row) => {
        const [name, text] = rowText(model, row, root);
        const { call } = row;
        const target = row.node ? model.nodes.get(row.node) : undefined;
        const agent = model.nodes.get(row.agent);
        // The name of the run where it has one: twenty of a kind are told apart by it.
        const who = (row.run && model.runs.get(row.run)?.name) || agent?.label || "";
        const tone =
          call?.status === "error" ? "error" : call?.status === "denied" ? "warn" : row.tone;
        const status = !call
          ? ""
          : call.status === "error"
            ? "failed"
            : call.status === "denied"
              ? "denied"
              : call.status === "lost"
                ? "no result"
                : call.status
                  ? duration(Date.parse(call.endTs ?? call.ts) - Date.parse(call.ts))
                  : open.has(call)
                    ? running(now - Date.parse(call.ts))
                    : "";
        return (
          <li key={row.id} data-kind={row.kind} data-tone={tone}>
            <button
              type="button"
              onClick={() => onSelect(row.node ?? row.agent)}
              title={[
                clock(row.ts),
                agent?.label,
                who === agent?.label ? "" : who,
                name,
                text,
                call?.text,
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              <KindIcon kind={ROW_ICON[row.kind] ?? target?.kind ?? "tool"} size={14} />
              <span className="lv-row-text">
                {agent && !agent.main && (
                  <em>
                    <i
                      className="lv-tint"
                      style={{ "--tint": tintOf(agent.tint ?? 0) } as CSSProperties}
                    />
                    {who}
                  </em>
                )}
                <b>{name}</b>{" "}
                {row.call?.path
                  ? shortPath(text, agent && !agent.main ? Math.max(28 - who.length, 14) : 30)
                  : text}
              </span>
              <span className="lv-row-num">
                {call?.wrote !== undefined && (
                  <i title="Tokens the model wrote to make the call">{shortTokens(call.wrote)}</i>
                )}
                {call && (
                  <span className="lv-added" title="Tokens the result added to the context">
                    {callTokens(call)}
                  </span>
                )}
                <small>{status}</small>
              </span>
              {call?.text && <code>{call.text}</code>}
            </button>
          </li>
        );
      })}
      {rows.length > shown.length && (
        <li className="lv-hint">{formatNumber(rows.length - shown.length)} earlier lines</li>
      )}
    </ol>
  );
}

/** What is worth a second look up to the moment shown, newest first. */
function HintList({
  feed,
  onSelect,
  onTime,
}: {
  feed: View;
  onSelect: (key: NodeKey) => void;
  /** Shows the session as it was then. */
  onTime: (ts: string) => void;
}) {
  const { model } = feed;
  const root = useRpc("initialize").data?.root;
  if (model.hints.list.length === 0) {
    return (
      <p className="lv-hint">
        Nothing so far. Here appear files read twice, calls that keep failing or being denied, hooks
        that block, and results that fill the context.
      </p>
    );
  }
  return (
    <ul className="lv-hints" aria-label="Hints, newest first">
      {[...model.hints.list].reverse().map((h) => {
        const [title, advice] = hintText(model, h, root);
        const agent = model.nodes.get(h.agent);
        return (
          <li key={h.id}>
            <button type="button" onClick={() => onSelect(h.node ?? h.agent)}>
              <b>{title}</b>
              <span>{advice}</span>
            </button>
            <small>
              <button type="button" title="Show this moment" onClick={() => onTime(h.ts)}>
                {clock(h.ts)}
              </button>
              {agent && !agent.main && (
                <>
                  <i
                    className="lv-tint"
                    style={{ "--tint": tintOf(agent.tint ?? 0) } as CSSProperties}
                  />
                  {model.runs.get(h.run)?.name ?? agent.label}
                </>
              )}
            </small>
          </li>
        );
      })}
    </ul>
  );
}

/** The nodes by what they put into the context: the canvas as a table. */
function NodeList({
  feed,
  selected,
  onSelect,
}: {
  feed: View;
  selected: NodeKey | undefined;
  onSelect: (key: NodeKey) => void;
}) {
  const nodes = [...feed.model.nodes.values()]
    .filter((n) => !n.main && (n.uses > 0 || n.loaded))
    .sort((a, b) => b.tokens - a.tokens || b.uses - a.uses || a.label.localeCompare(b.label));
  if (nodes.length === 0) return <p className="lv-hint">Nothing used yet.</p>;
  return (
    <table className="lv-nodes">
      <caption className="sr-only">Tools and components of the session by tokens</caption>
      <thead>
        <tr>
          <th scope="col">Node</th>
          <th scope="col">Uses</th>
          <th scope="col">Added</th>
          <th scope="col" title="Summed over every request that held it">
            Sent
          </th>
        </tr>
      </thead>
      <tbody>
        {nodes.map((n) => (
          <tr key={n.key} data-selected={n.key === selected ? "" : undefined}>
            <th scope="row">
              <button type="button" onClick={() => onSelect(n.key)}>
                <KindIcon kind={n.kind} size={14} />
                <span>{n.label}</span>
                {n.errors > 0 && <small className="text-error">{n.errors} failed</small>}
                {n.denied > 0 && <small className="text-warn">{n.denied} denied</small>}
              </button>
            </th>
            <td>{n.uses || "—"}</td>
            <td>{n.tokens > 0 ? `${n.estimated > 0 ? "≈" : ""}${shortTokens(n.tokens)}` : "—"}</td>
            <td>{n.sent > 0 ? `≈${shortTokens(n.sent)}` : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Legend({ look }: { look: LookInfo | undefined }) {
  return (
    <div className="dz-mlegend">
      <span>a link moves only while a call runs on it; a still link = no call now</span>
      <span>size = tokens added to the context; an agent: its context</span>
      <span>✕ failed</span>
      <span>⊘ denied</span>
      <span>dots around an agent = its runs, hollow while a call runs</span>
      <span>≈ = estimate until the next reply shows the growth</span>
      {look?.weather && <span>{look.weather}</span>}
    </div>
  );
}
