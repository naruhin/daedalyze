/**
 * What happens to the work of a session outside of it: a push, a build, a pod. A page that
 * has this screen in a frame sends them (`shell/host.ts`), and they stand under the graph as
 * a row of buildings. Pure; no DOM.
 */
import type { Point } from "../graph/draw.ts";
import type { NodeKey } from "./model.ts";

export const WORK_KINDS = ["approval", "push", "build", "deploy", "pod", "test"] as const;
const STATES = ["waiting", "running", "done", "failed", "idle"] as const;

export interface Work {
  id: string;
  kind: (typeof WORK_KINDS)[number];
  label: string;
  /** `waiting`: for the user; `idle`: not started. */
  state: (typeof STATES)[number];
  note: string;
  /** What a click opens, in one word; empty when it opens nothing. */
  opens: string;
  /** The works before it. */
  after: readonly string[];
}

/** What the camera can fly to: a node, or a work by its id. */
export type Spot = NodeKey | `w:${string}`;

export interface WorkGroup {
  sessions: readonly string[];
  title: string;
  works: readonly Work[];
}

const MOST = { groups: 20, works: 40, after: 12 };
const ID = /^[a-z]+:[A-Za-z0-9._/-]{1,80}$/;
export const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const line = (v: unknown, most: number): string =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, most) : "";
const list = (v: unknown, most: number): unknown[] => (Array.isArray(v) ? v.slice(0, most) : []);

function workOf(v: unknown): Work | undefined {
  if (!record(v) || typeof v.id !== "string" || !ID.test(v.id)) return undefined;
  const kind = WORK_KINDS.find((k) => k === v.kind);
  const state = STATES.find((s) => s === v.state);
  const label = line(v.label, 60);
  if (!kind || !state || !label) return undefined;
  const after = list(v.after, MOST.after).filter((id) => typeof id === "string");
  return { id: v.id, kind, state, label, note: line(v.note, 120), opens: line(v.opens, 20), after };
}

/** What a page sent, without what does not have the right shape. */
export function groupsOf(source: unknown): WorkGroup[] {
  return list(source, MOST.groups).flatMap((v) => {
    if (!record(v)) return [];
    const sessions = list(v.sessions, 50).filter(
      (id): id is string => typeof id === "string" && SESSION_ID.test(id),
    );
    const works = new Map<string, Work>();
    for (const item of list(v.works, MOST.works)) {
      const work = workOf(item);
      if (work && !works.has(work.id)) works.set(work.id, work);
    }
    return sessions.length > 0 && works.size > 0
      ? [{ sessions, title: line(v.title, 60), works: [...works.values()] }]
      : [];
  });
}

/** The works of one session. */
export const worksOf = (groups: readonly WorkGroup[], session: string): readonly Work[] =>
  groups.find((g) => g.sessions.includes(session))?.works ?? [];

export const STATE_WORD: Record<Work["state"], string> = {
  waiting: "waits for you",
  running: "running",
  done: "done",
  failed: "failed",
  idle: "not started",
};

/** Between two buildings, with room for the words under them. */
export const STEP = { x: 208, y: 116 };

/** Columns at most: more works than that in a row are drawn in the last one. */
const COLUMNS = 8;

/** A place for every work: each stands to the right of those before it. The middle is 0, 0. */
export function placed(works: readonly Work[]): Map<string, Point> {
  const column = new Map(works.map((w) => [w.id, 0]));
  // A row in a circle ends at the last column.
  for (let pass = 0; pass < COLUMNS; pass++)
    for (const w of works) {
      const before = w.after.filter((id) => id !== w.id).map((id) => column.get(id) ?? -1);
      column.set(w.id, Math.min(Math.max(...before, -1) + 1, COLUMNS - 1));
    }
  const columns = [...new Set(column.values())]
    .sort((a, b) => a - b)
    .map((c) => works.filter((w) => column.get(w.id) === c));
  const most = Math.max(...columns.map((c) => c.length), 1);
  return new Map(
    columns.flatMap((list, i) =>
      list.map((w, j): [string, Point] => [
        w.id,
        {
          x: (i - (columns.length - 1) / 2) * STEP.x,
          y: (j + (most - list.length) / 2) * STEP.y,
        },
      ]),
    ),
  );
}
