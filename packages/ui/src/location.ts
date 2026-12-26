import { type Place, routeOfTab } from "./store.ts";

/**
 * A place of the UI as text, so a reload in the browser keeps it and a place
 * can be linked. `daedalyze ui` keeps it in the hash as a path:
 *
 *   #/context/<vendor>/<agent|main>   #/item/<nodeId>   #/sessions
 *   #/session/<vendor>/<sessionId>?e=<event>   #/live   #/live/new?since=<ms>
 *   #/live/<vendor>/<sessionId>   #/vendors   #/map   #/structure   #/firstrun
 *
 * The demo and links may give it as query parameters instead:
 * `?route=item&node=<id>`, `?route=session&vendor=codex&session=<id>&event=3`,
 * `?route=live&vendor=claude-code&session=<id>`, `?route=live&session=new`,
 * `?route=context&vendor=codex&agent=reviewer` (no `agent`: the main agent).
 * The tab names of the old UI (`tab=overview|graph|context|sessions`) still open.
 * Text that names no route opens the not-found page.
 */
export function parsePlace(text: string): Place | undefined {
  const raw = text.replace(/^#/, "");
  if (raw.startsWith("/")) return parsePath(raw);
  const query = new URLSearchParams(raw.replace(/^\?/, ""));
  const name = query.get("route") ?? query.get("tab");
  if (!name) return undefined;
  const route = routeOfTab(name);
  if (!route) return { route: "notfound", missing: name };
  const node = query.get("node");
  const vendor = query.get("vendor");
  const session = query.get("session");
  const event = query.get("event") ?? query.get("e");
  // The old Graph tab with a node selected: that component's page.
  if (name === "graph" && node) return { route: "item", nodeId: node };
  const place: Place = { route };
  if (node) place.nodeId = node;
  if (route === "live") {
    if (session === NEW) Object.assign(place, waiting(query));
    else if (vendor && session) place.live = { vendor, sessionId: session };
  } else if (vendor && session) place.session = { vendor, sessionId: session };
  // The old Sessions tab with a session open: that session's page.
  if (route === "sessions" && place.session) place.route = "session";
  if (route === "context" && vendor) place.context = { vendor, agent: query.get("agent") || null };
  if (place.route === "session" && event !== null && /^\d+$/.test(event)) {
    place.event = Number(event);
  }
  if (route === "notfound" && query.get("missing")) place.missing = query.get("missing") as string;
  return completePlace(place, raw);
}

const MAIN = "main";
/** Live: wait for the next session. */
const NEW = "new";

/** `dz launch --live` says since when: its session may be there before this page is. */
function waiting(query: URLSearchParams): Pick<Place, "live" | "since"> {
  const since = query.get("since");
  return { live: NEW, ...(since && /^\d+$/.test(since) ? { since: Number(since) } : {}) };
}

function parsePath(raw: string): Place {
  const [path = "", search = ""] = raw.split("?");
  const parts = path
    .split("/")
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
  const query = new URLSearchParams(search);
  const [name = "context", a, b] = parts;
  const route = routeOfTab(name);
  if (!route) return { route: "notfound", missing: raw };
  const place: Place = { route };
  if (route === "context" && a) place.context = { vendor: a, agent: !b || b === MAIN ? null : b };
  if (route === "item" && a) place.nodeId = parts.slice(1).join("/");
  if (route === "session" && a && b) {
    place.session = { vendor: a, sessionId: parts.slice(2).join("/") };
    const event = query.get("e");
    if (event !== null && /^\d+$/.test(event)) place.event = Number(event);
  }
  if (route === "live" && a === NEW && !b) Object.assign(place, waiting(query));
  if (route === "live" && a && b) {
    place.live = { vendor: a, sessionId: parts.slice(2).join("/") };
  }
  if (route === "notfound" && a) place.missing = parts.slice(1).join("/");
  return completePlace(place, raw);
}

/** An item or session route without its subject is a broken link. */
function completePlace(place: Place, raw: string): Place {
  if (place.route === "item" && !place.nodeId) return { route: "notfound", missing: raw };
  if (place.route === "session" && !place.session) return { route: "notfound", missing: raw };
  return place;
}

const seg = (s: string) => encodeURIComponent(s);

/** The hash path of a place (without `#`): only what the route shows, so a URL names one place. */
export function formatPlace(place: Place): string {
  switch (place.route) {
    case "context":
      return place.context
        ? `/context/${seg(place.context.vendor)}/${seg(place.context.agent ?? MAIN)}`
        : "/context";
    case "item":
      return `/item/${seg(place.nodeId ?? "")}`;
    case "session": {
      if (!place.session) return "/sessions";
      const base = `/session/${seg(place.session.vendor)}/${seg(place.session.sessionId)}`;
      return place.event !== undefined ? `${base}?e=${place.event}` : base;
    }
    case "live":
      if (place.live === NEW)
        return `/live/${NEW}${place.since === undefined ? "" : `?since=${place.since}`}`;
      return place.live ? `/live/${seg(place.live.vendor)}/${seg(place.live.sessionId)}` : "/live";
    case "notfound":
      return place.missing ? `/notfound/${seg(place.missing)}` : "/notfound";
    default:
      return `/${place.route}`;
  }
}

/** The demo's query form of a place (`route=…&node=…`), for links and screenshots. */
export function formatPlaceQuery(place: Place): string {
  const query = new URLSearchParams({ route: place.route });
  if (place.nodeId && place.route === "item") query.set("node", place.nodeId);
  if (place.route === "context" && place.context) {
    query.set("vendor", place.context.vendor);
    if (place.context.agent) query.set("agent", place.context.agent);
  }
  if (place.route === "session" && place.session) {
    query.set("vendor", place.session.vendor);
    query.set("session", place.session.sessionId);
    if (place.event !== undefined) query.set("event", String(place.event));
  }
  if (place.route === "live" && place.live) {
    if (place.live !== NEW) query.set("vendor", place.live.vendor);
    query.set("session", place.live === NEW ? NEW : place.live.sessionId);
    if (place.live === NEW && place.since !== undefined) query.set("since", String(place.since));
  }
  if (place.route === "notfound" && place.missing) query.set("missing", place.missing);
  return query.toString();
}
