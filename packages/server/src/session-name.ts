/**
 * A name for a session from what the store keeps: paths of files, names of
 * tools and skills, counts and times. Never from prompts, replies or commands.
 * Pure and without Node imports.
 */
import type { TraceEvent } from "@daedalyze/ir";

/** A longer silence is a pause of the user, not work. */
export const PAUSE_MS = 10 * 60_000;
/** Folders are named by at most this many parts of their path. */
const FOLDER_DEPTH = 2;
const MAX_PART = 40;

/** What the names of the tools of a vendor mean, older names included. */
export interface ToolUse {
  /** Tools that change the files they name. */
  edits?: readonly string[];
  /** Tools that run a shell command. */
  commands?: readonly string[];
}

export interface NameContext {
  /** Root of the repository; folders are named from it. */
  root?: string;
  tools?: ToolUse;
}

export interface NameFacts {
  /** Files in the repository a call changed or read, one entry per call. */
  edited: string[];
  read: string[];
  /** Files a shell command, or a tool of a vendor not described, named: read or changed. */
  touched: string[];
  commands: number;
  toolCalls: number;
  subagents: number;
  prompts: number;
  topSkill?: string;
  activeMs?: number;
}

const slashes = (path: string): string => path.replace(/\\/g, "/").replace(/\/+$/, "");
const isAbsolute = (path: string): boolean => /^(?:[a-z]:)?\//i.test(path);

/** `path` from the root of the repository; `undefined` outside it. */
export function insideRoot(path: string, root: string, cwd = root): string | undefined {
  const base = slashes(root);
  const full = isAbsolute(slashes(path)) ? slashes(path) : `${slashes(cwd)}/${slashes(path)}`;
  // Drive letters and folders of Windows come in any case.
  const same = /^[a-z]:/i.test(base)
    ? (text: string) => text.toLowerCase()
    : (text: string) => text;
  if (!same(full).startsWith(`${same(base)}/`)) return undefined;
  const parts: string[] = [];
  for (const part of full.slice(base.length + 1).split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) return undefined;
  }
  return parts.join("/") || undefined;
}

/** Time with work in it: silences longer than `PAUSE_MS` are left out. */
export function activeTime(events: readonly Pick<TraceEvent, "ts">[]): number | undefined {
  const times = events
    .map((e) => Date.parse(e.ts))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);
  if (times.length === 0) return undefined;
  let sum = 0;
  for (let i = 1; i < times.length; i++) {
    const gap = (times[i] as number) - (times[i - 1] as number);
    if (gap <= PAUSE_MS) sum += gap;
  }
  return sum;
}

/** What a name is made of. Calls that failed or were denied changed nothing and are left out. */
export function nameFacts(
  events: readonly TraceEvent[],
  counts: Pick<NameFacts, "toolCalls" | "subagents" | "prompts" | "topSkill">,
  cwd: string | undefined,
  { root, tools = {} }: NameContext,
): NameFacts {
  const failed = new Set(
    events.flatMap((e) => (e.type === "tool.result" && e.status !== "ok" ? [e.callId] : [])),
  );
  const facts: NameFacts = { ...counts, edited: [], read: [], touched: [], commands: 0 };
  for (const e of events) {
    if (e.type !== "tool.call") continue;
    const command = tools.commands?.includes(e.tool) ?? false;
    if (command) facts.commands += 1;
    if (!root || failed.has(e.callId)) continue;
    const into = tools.edits?.includes(e.tool)
      ? facts.edited
      : command || !tools.edits
        ? facts.touched
        : facts.read;
    for (const path of e.paths ?? []) {
      const inside = insideRoot(path, root, cwd);
      if (inside) into.push(inside);
    }
  }
  const active = activeTime(events);
  if (active !== undefined) facts.activeMs = active;
  return facts;
}

const clean = (text: string): string => {
  const line = text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim();
  return line.length > MAX_PART ? `…${line.slice(1 - MAX_PART)}` : line;
};
const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

const folderOf = (file: string): string =>
  file.split("/").slice(0, -1).slice(0, FOLDER_DEPTH).join("/");
const folderName = (folder: string): string => (folder ? clean(folder) : "the root folder");

/** `in packages/ui`, `in packages/ui and docs`, `mostly in packages/ui`, `in docs and 18 more folders`. */
function where(files: readonly string[]): string {
  if (new Set(files).size === 1) return `in ${clean(files[0] as string)}`;
  const calls = new Map<string, number>();
  for (const file of files) calls.set(folderOf(file), (calls.get(folderOf(file)) ?? 0) + 1);
  const ranked = [...calls].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const [first = "", second = ""] = ranked.map(([folder]) => folderName(folder));
  if (ranked.length === 1) return `in ${first}`;
  if (ranked.length === 2) return `in ${first} and ${second}`;
  return (ranked[0]?.[1] ?? 0) * 2 >= files.length
    ? `mostly in ${first}`
    : `in ${first} and ${ranked.length - 1} more folders`;
}

/** `42 min`, `2 h 5 min`; no time for less than a minute. */
function duration(ms: number | undefined): string | undefined {
  const minutes = Math.round((ms ?? 0) / 60_000);
  if (minutes < 1) return undefined;
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/** `Edits in packages/ui · 3 subagents · 42 min`. */
export function sessionName(facts: NameFacts): string {
  const parts: string[] = [];
  if (facts.edited.length > 0) parts.push(`Edits ${where(facts.edited)}`);
  else if (facts.touched.length > 0) parts.push(`Work ${where([...facts.touched, ...facts.read])}`);
  else if (facts.read.length > 0) parts.push(`Reads ${where(facts.read)}`);
  else {
    const skill = facts.topSkill && clean(facts.topSkill);
    if (skill) parts.push(`${skill} skill`);
    if (facts.commands > 0) parts.push(plural(facts.commands, "command"));
    else if (facts.toolCalls > 0) parts.push(plural(facts.toolCalls, "tool call"));
  }
  if (facts.subagents > 0) parts.push(plural(facts.subagents, "subagent"));
  if (parts.length === 0)
    parts.push(facts.prompts > 0 ? plural(facts.prompts, "prompt") : "No activity");
  const time = duration(facts.activeMs);
  if (time) parts.push(time);
  return parts.join(" · ");
}
