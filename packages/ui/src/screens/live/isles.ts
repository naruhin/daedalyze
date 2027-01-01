/**
 * What the map of running sessions says about each of them, and which way of showing them
 * was chosen last. Pure but for that choice; no DOM.
 */
import type { LiveCrew, LiveCrewMember, LiveSessionInfo } from "@daedalyze/server/protocol";
import { plural } from "../../format.ts";
import type { Mood } from "./archipelago.ts";
import { waitText } from "./text.ts";
import { SESSION_ID } from "./works.ts";

/** A session whose turn it is not for this long was left. */
const LEFT_MS = 60 * 60_000;

const MOOD = { permission: "permission", answer: "answer", other: "asks" } as const;

export function moodOf(s: LiveSessionInfo, now: number): Mood {
  if (s.status === "waiting") return MOOD[s.waitingFor ?? "other"];
  if (s.status === "busy") return "works";
  if (s.status === "unknown" || !s.started) return "runs";
  return s.since && now - Date.parse(s.since) >= LEFT_MS ? "left" : "turn";
}

const STATUS_TEXT: Record<Exclude<LiveSessionInfo["status"], "waiting">, string> = {
  busy: "working",
  idle: "waiting for you",
  unknown: "running",
};

/** What a session does now, in a few words. */
export function statusText(s: LiveSessionInfo): string {
  if (s.status === "waiting") return waitText(s);
  if (!s.started) return "not started yet";
  return s.status === "busy" && s.untold?.includes("waits")
    ? "working or asking you"
    : STATUS_TEXT[s.status];
}

/** A time without its small parts: `12 min`, `3 h`, `2 days`; empty for less than a minute. */
export function roughly(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (!Number.isFinite(ms) || min < 1) return "";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} days`;
}

/** How many sessions are in which state: `1 needs you, 2 work`. */
export function countText(moods: readonly Mood[]): string {
  const count = (...of: Mood[]) => moods.filter((m) => of.includes(m)).length;
  const asks = count("permission", "answer", "asks");
  const works = count("works");
  const rest = count("turn", "left");
  return [
    asks && `${asks} ${asks === 1 ? "needs" : "need"} you now`,
    works && `${works} ${works === 1 ? "works" : "work"}`,
    rest && `${rest} ${rest === 1 ? "waits" : "wait"} for the next prompt`,
  ]
    .filter(Boolean)
    .join(", ");
}

// ---------- sessions of the page around this one ----------

const STATUSES = ["busy", "waiting", "idle"] as const;
const WAITS = ["permission", "answer"] as const;

const line = (v: unknown, most: number): string =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, most) : "";
const time = (v: unknown): string | undefined =>
  typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined;

/** Running sessions a page sent, without what does not have the right shape. */
export function sessionsOf(source: unknown, vendor: string): LiveSessionInfo[] {
  const found = new Map<string, LiveSessionInfo>();
  for (const v of Array.isArray(source) ? source.slice(0, 60) : []) {
    const { id, ...s } = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    if (typeof id !== "string" || !SESSION_ID.test(id)) continue;
    const status = STATUSES.find((one) => one === s.status) ?? "unknown";
    const [name, since, startedAt] = [line(s.name, 120), time(s.since), time(s.startedAt)];
    found.set(id, {
      vendor,
      sessionId: id,
      cwd: line(s.cwd, 260),
      running: true,
      status,
      ...(status === "waiting"
        ? { waitingFor: WAITS.find((one) => one === s.waitingFor) ?? "other" }
        : {}),
      ...(since ? { since } : {}),
      ...(name ? { name } : {}),
      ...(startedAt ? { startedAt } : {}),
      via: "registry",
      started: true,
    });
  }
  return [...found.values()];
}

// ---------- what was chosen last ----------

export type ListView = "list" | "map";
const KEY = "daedalyze.live.view";

export function storedView(): ListView {
  try {
    return globalThis.localStorage?.getItem(KEY) === "map" ? "map" : "list";
  } catch {
    return "list";
  }
}

export function storeView(view: ListView): void {
  try {
    globalThis.localStorage?.setItem(KEY, view);
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}

/** Most calls are over before the next look: a component that was called since the last one is open. */
export function withShort(crew: LiveCrew, before: LiveCrew | undefined): LiveCrew {
  if (!before) return crew;
  const uses = new Map(before.members.map((m) => [m.key, m.uses]));
  // One that was not among the shown ones may have had its calls long ago.
  const called = (m: LiveCrewMember) =>
    m.uses > (uses.get(m.key) ?? (before.size > uses.size ? m.uses : 0));
  return {
    ...crew,
    members: crew.members.map((m) => (!m.state && called(m) ? { ...m, state: "open" } : m)),
  };
}

/** How much it has called, for the words under it. */
export const crewText = ({ calls, size }: LiveCrew): string =>
  calls === 0 ? "no calls yet" : `${plural(calls, "call")} to ${plural(size, "component")}`;
