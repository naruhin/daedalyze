/**
 * Demo entry: the real bundle on responses recorded from the server on
 * fixtures/basic (test/data/basic.json). For screenshots, UI work without a
 * server and the public demo (.github/workflows/pages.yml). The address opens a place (location.ts):
 *   ?route=context&vendor=codex&agent=reviewer   ?route=item&node=<id>
 *   ?route=sessions   ?route=session&vendor=codex&session=<id>&event=3
 *   ?route=live   ?route=live&session=new   ?route=live&vendor=claude-code&session=demo
 *   ?route=live&vendor=claude-code&session=demo-past
 *   ?route=vendors   ?route=map   ?route=firstrun   ?route=notfound&missing=x
 *   ?route=look&look=frogs   the sheet of a look (demoLook.ts)
 * Live plays a made-up session (demoLive.ts); `?look=frogs` chooses its look,
 * `?level=all|used|often|main` how much of the graph is shown, `?view=map` the running
 * sessions as a map, `?full=0.95` how full the context is, for the weather of a look.
 * (old `?tab=…` links still open). `?theme=ide|light|dark|daedalyze` picks the theme, else
 * the one saved by the switch. `?palette=<text>` opens the command palette
 * with that text (`?palette=1`: empty); `?queue=open` opens the fix queue
 * drawer; `?rail=open` the agent rail drawer (narrow windows);
 * `?help=glossary|keys` the help window;
 * `?empty=sessions` answers as if no session was imported (First run, and
 * every screen without logs); `?sample=dead` bends the recording into a
 * SAMPLE with dead weight, a crossed budget and findings with impact
 * (demoData.ts), to check the hatching, the limit ticks and the Tokens order.
 */
import { matchesSearch, searchWords } from "@daedalyze/server/event-search";
import type { EventsResult, SessionsParams, SessionsResult } from "@daedalyze/server/protocol";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import data from "../test/data/basic.json" with { type: "json" };
import { App } from "./App.tsx";
import { createQueryClient, TransportContext } from "./api.ts";
import { type DemoMode, demoAnswer, type Lookup } from "./demoData.ts";
import { demoLive } from "./demoLive.ts";
import { showSheet } from "./demoLook.ts";
import { demoCompare, demoTrends } from "./demoTrends.ts";
import { useHelp } from "./help.ts";
import { syncBrowserHistory } from "./history.ts";
import { formatPlace, parsePlace } from "./location.ts";
import { LEVELS, storeDetail, storedDetail } from "./screens/live/detail.ts";
import { storeView } from "./screens/live/isles.ts";
import { LOOKS, storeLook } from "./screens/live/looks/index.ts";
import { listPage } from "./screens/sessions/list.ts";
import { useQueueState } from "./shell/queueState.ts";
import { useUi } from "./store.ts";
import { initialTheme, storedTheme } from "./theme.ts";
import { RpcError, type Transport } from "./transport.ts";
import "./theme.css";
import "./calm.css";
import "./brand.css";

interface Recorded {
  method: string;
  params?: unknown;
  result: unknown;
}
const calls = (data as { calls: Recorded[] }).calls;

interface EventPage {
  vendor: string;
  sessionId: string;
  offset?: number;
  limit?: number;
  agentPath?: string[];
  types?: string[];
  text?: string;
}

/** sessions/events like the server: the recorded session, filtered and paged. */
function events(params: EventPage) {
  const hit = calls.find(
    (c) =>
      c.method === "sessions/events" &&
      (c.params as EventPage).vendor === params.vendor &&
      (c.params as EventPage).sessionId === params.sessionId,
  );
  if (!hit) throw new RpcError(-32002, `demo has no session ${params.sessionId}`);
  const words = searchWords(params.text ?? "");
  const all = (hit.result as EventsResult).events.filter(
    (e) =>
      (!params.agentPath || e.agentPath.join("/") === params.agentPath.join("/")) &&
      (!params.types || params.types.includes(e.type)) &&
      matchesSearch(e, words),
  );
  const offset = params.offset ?? 0;
  return structuredClone({
    total: all.length,
    events: all.slice(offset, offset + (params.limit ?? 1000)),
  });
}

const query = new URLSearchParams(window.location.search);
const mode: DemoMode | undefined =
  query.get("empty") === "sessions" ? "empty" : query.get("sample") === "dead" ? "dead" : undefined;

const isCall = (method: string, params: unknown) => (c: Recorded) =>
  c.method === method && JSON.stringify(c.params ?? null) === JSON.stringify(params ?? null);

/** A fresh copy of the recorded answer: same method and params, else the first of the method. */
const lookup: Lookup = (method, params) => {
  const hit = calls.find(isCall(method, params)) ?? calls.find((c) => c.method === method);
  return hit ? structuredClone(hit.result) : undefined;
};

const live = demoLive(Date.now(), Number(query.get("full")) || undefined);

/** The demo is also published on GitHub Pages: say what to do instead. */
const DEMO_ONLY = "This demo shows sample data. For your own: npx @daedalyze/cli ui";

const WRITES = new Set([
  "trace/import",
  "workspace/reload",
  "workspace/layers",
  "create/plan",
  "describe/directories",
  "describe/plan",
  "transfer/plan",
  "handoff/plan",
  "init/plan",
  "edit/apply",
  "runs/plan",
  "runs/start",
  "runs/cancel",
  "structure/layout",
  "sessions/label",
]);

const transport: Transport = {
  host: "test",
  async request(method, params, signal) {
    if (method === "live/list") return live.list() as never;
    if (method === "live/crews") return live.crews() as never;
    if (method === "live/limits") return live.limits() as never;
    if (method === "live/events") return live.events(params as never, signal) as never;
    if (method === "trends/get")
      return (
        mode === "empty" ? { ...demoTrends(), vendors: [] } : demoTrends(params as never)
      ) as never;
    if (method === "trends/compare") return demoCompare(params as never) as never;
    if (method === "sessions/events") return events(params as EventPage) as never;
    if (method === "sessions/list") {
      // The recorded history, filtered, sorted and paged like the server does.
      const all = lookup(method, undefined) as SessionsResult | undefined;
      const page = listPage(all?.sessions ?? [], params as SessionsParams | undefined);
      return demoAnswer(mode, method, params, page, lookup) as never;
    }
    if (method === "runs/state") return { batch: null } as never;
    if (method === "workspace/used") return [] as never;
    const answer = lookup(method, params);
    // The preview of another change would be a lie.
    if (WRITES.has(method) || (method === "edit/preview" && !calls.some(isCall(method, params))))
      throw new RpcError(-32002, DEMO_ONLY);
    if (answer === undefined) throw new RpcError(-32002, `demo has no answer for ${method}`);
    return demoAnswer(mode, method, params, answer, lookup) as never;
  },
  onNotification: () => () => {},
  open: (location) => console.log("open", location),
};

useUi.getState().setTheme(
  initialTheme({
    host: transport.host,
    query: query.get("theme"),
    attribute: document.documentElement.dataset.theme,
    stored: storedTheme(),
  }),
);
const place = parsePlace(window.location.search);
if (place) useUi.getState().restore(place);
// The browser's Back walks through the demo too. The first entry gets its place, to come back to.
if (window.location.hash === "") {
  window.history.replaceState(null, "", `#${formatPlace(useUi.getState())}`);
}
syncBrowserHistory();
// Screenshots start from the same queue every time.
useQueueState.getState().setPersist(false);
const palette = query.get("palette");
if (palette !== null) useUi.getState().openPalette(palette === "1" ? "" : palette);
if (query.get("queue") === "open") useUi.getState().setQueueOpen(true);
const help = query.get("help");
if (help === "glossary" || help === "keys") useHelp.getState().show(help);
if (query.get("commands") === "on") useUi.setState({ liveCommands: true });
if (query.get("rail") === "open") useUi.getState().setRailOpen(true);

const look = LOOKS.find((l) => l.value === query.get("look"));
if (look) storeLook(look.value);
const view = query.get("view");
if (view === "map" || view === "list") storeView(view);
const level = LEVELS.find((l) => l.value === query.get("level"));
if (level) storeDetail({ ...storedDetail(), level: level.value });

const root = document.getElementById("root");
if (root && query.get("route") === "look")
  showSheet(root, query.get("look") ?? "template", {
    fill: Number(query.get("full")),
    tools: query.get("tools")?.split(","),
  });
else if (root) {
  createRoot(root).render(
    <StrictMode>
      <TransportContext.Provider value={transport}>
        <QueryClientProvider client={createQueryClient()}>
          <App />
        </QueryClientProvider>
      </TransportContext.Provider>
    </StrictMode>,
  );
}
