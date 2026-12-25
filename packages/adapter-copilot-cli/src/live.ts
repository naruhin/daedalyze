import { open, readdir, readFile, stat } from "node:fs/promises";
import { uptime } from "node:os";
import { join } from "node:path";
import {
  asObject,
  asString,
  type FollowBatch,
  type FollowOptions,
  firstJsonLine,
  homeDirOf,
  isPathUnder,
  JsonlTail,
  type JsonObject,
  type LiveSession,
  parseFrontmatter,
  type RepoRef,
  type RunName,
  type TraceFollower,
  type TraceSource,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { LOG, SessionReader } from "./trace.ts";

/**
 * Running sessions of Copilot CLI, and following their logs.
 *
 * While a session is open its directory `~/.copilot/session-state/<id>/` has a
 * file `inuse.<pid>.lock` (seen in 1.0.129; undocumented). It is removed on
 * exit; after a crash it stays until Copilot starts again. `workspace.yaml`
 * next to it names the working directory before the first prompt makes the log.
 *
 * Whether the session works or waits for the user stands in the log.
 */

const LOCK_FILE = /^inuse\.(\d+)\.lock$/;
/** Without locks: a log written this recently belongs to a running session. */
const RECENT_LOG_MS = 2 * 60_000;
/** Process ids start over after a boot; the clock may be adjusted meanwhile. */
const BOOT_SLACK_MS = 60_000;

const stateDir = (repo: RepoRef) => join(homeDirOf(repo), ".copilot", "session-state");

function isRunning(pid: number): boolean {
  try {
    // Signal 0 checks that the process exists and sends nothing.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// ---------- what a session is doing ----------

type State = Pick<LiveSession, "status" | "waitingFor"> & { ended?: boolean };

const TAIL_BYTES = 256 * 1024;
/** Lines that may tell; most others are not worth parsing. */
const TELLING =
  /"type":\s*"(?:user\.message|assistant\.turn_|permission\.|tool\.execution_|abort"|session\.(?:start|resume|shutdown|error)")/;
/** Tools that put a question to the user. */
const QUESTIONS: readonly unknown[] = ["ask_user", "exit_plan_mode"];

/** What the end of a log says; `cut`: it does not begin with the log. */
function stateOf(lines: readonly string[], cut: boolean): State {
  let status: LiveSession["status"] | undefined;
  let ended = false;
  /** Open questions to the user; `main`: of the main agent. */
  const open = new Map<string, { waitingFor: "permission" | "answer"; main: boolean }>();
  for (const line of lines) {
    if (!TELLING.test(line)) continue;
    let entry: JsonObject | undefined;
    try {
      entry = asObject(JSON.parse(line));
    } catch {
      continue;
    }
    const data = asObject(entry?.data);
    const main = !entry?.agentId;
    switch (entry?.type) {
      case "session.start":
      case "session.resume":
      case "session.shutdown":
      case "abort":
        // What an earlier process left open is not asked any more.
        if (!main) break;
        status = "idle";
        ended = entry.type === "session.shutdown";
        open.clear();
        break;
      case "user.message":
      case "assistant.turn_start":
        if (main) status = "busy";
        break;
      case "assistant.turn_end":
      case "session.error":
        if (!main) break;
        status = "idle";
        for (const [id, question] of open) if (question.main) open.delete(id);
        break;
      case "permission.requested":
        open.set(`permission ${data?.requestId}`, { waitingFor: "permission", main });
        break;
      case "permission.completed":
        open.delete(`permission ${data?.requestId}`);
        break;
      case "tool.execution_start":
        if (QUESTIONS.includes(data?.toolName))
          open.set(`call ${data?.toolCallId}`, { waitingFor: "answer", main });
        break;
      case "tool.execution_complete":
        open.delete(`call ${data?.toolCallId}`);
        break;
      default:
        break;
    }
  }
  const [question] = open.values();
  if (question) return { status: "waiting", waitingFor: question.waitingFor };
  // Hardly anything follows the end of a turn: without any mark a long one goes on.
  return { status: status ?? (cut ? "busy" : "unknown"), ended };
}

async function stateIn(file: string): Promise<State> {
  const handle = await open(file, "r").catch(() => undefined);
  if (!handle) return { status: "unknown" };
  try {
    const { size } = await handle.stat();
    const from = Math.max(0, size - TAIL_BYTES);
    const length = size - from;
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, from);
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n");
    // The last one is empty or still being written; the first one may be cut.
    return stateOf(lines.slice(from > 0 ? 1 : 0, -1), from > 0);
  } catch {
    return { status: "unknown" };
  } finally {
    await handle.close();
  }
}

// ---------- which sessions are open ----------

interface OpenSession {
  dir: string;
  id: string;
  openedAt: Date;
}

/** Sessions with a lock of a living process, and whether there is any lock at all. */
async function openSessions(state: string): Promise<{ locks: boolean; sessions: OpenSession[] }> {
  const bootedAt = Date.now() - uptime() * 1000;
  let locks = false;
  const entries = await readdir(state, { withFileTypes: true }).catch(() => []);
  const sessions = await Promise.all(
    entries.map(async (entry): Promise<OpenSession | undefined> => {
      if (!entry.isDirectory()) return undefined;
      const dir = join(state, entry.name);
      let openedAt: Date | undefined;
      for (const name of await readdir(dir).catch(() => [])) {
        const pid = Number(LOCK_FILE.exec(name)?.[1]);
        if (!Number.isSafeInteger(pid) || pid <= 0) continue;
        locks = true;
        if (!isRunning(pid)) continue;
        const made = (await stat(join(dir, name)).catch(() => null))?.mtime;
        if (!made || made.getTime() < bootedAt - BOOT_SLACK_MS) continue;
        if (!openedAt || made > openedAt) openedAt = made;
      }
      return openedAt && { dir, id: entry.name, openedAt };
    }),
  );
  return { locks, sessions: sessions.filter((s) => s !== undefined) };
}

/** Sessions the logs of which were written just now and do not say that they are over. */
async function recentSessions(state: string): Promise<{ dir: string; id: string }[]> {
  const names = await readdir(state).catch(() => []);
  const recent = await Promise.all(
    names.map(async (id) => {
      const dir = join(state, id);
      const info = await stat(join(dir, LOG)).catch(() => null);
      return info && Date.now() - info.mtimeMs <= RECENT_LOG_MS ? [{ dir, id }] : [];
    }),
  );
  return recent.flat();
}

async function sessionOf(
  repo: RepoRef,
  { dir, id, openedAt }: { dir: string; id: string; openedAt?: Date },
): Promise<LiveSession | undefined> {
  const yaml = await readFile(join(dir, "workspace.yaml"), "utf8").catch(() => "");
  const workspace = parseFrontmatter(`---\n${yaml.trimEnd()}\n---\n`).data;
  const path = join(dir, LOG);
  const first = await firstJsonLine(path, (e) => e.type === "session.start", 1);
  const start = asObject(first?.data);
  const cwd = asString(workspace.cwd) ?? asString(asObject(start?.context)?.cwd);
  if (!cwd || !isPathUnder(cwd, repo.root)) return undefined;
  const { ended, ...state } = first
    ? await stateIn(path)
    : // Nothing has been asked yet.
      { status: "idle" as const, ended: false };
  if (!openedAt && ended) return undefined;
  const sessionId = asString(start?.sessionId) ?? id;
  const name = asString(workspace.name);
  const startedAt = openedAt?.toISOString() ?? asString(start?.startTime);
  const vendorVersion = asString(start?.copilotVersion);
  const entrypoint = asString(workspace.last_client_name) ?? asString(workspace.client_name);
  return {
    sessionId,
    cwd,
    ...state,
    ...(name ? { name } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(vendorVersion ? { vendorVersion } : {}),
    ...(entrypoint ? { entrypoint } : {}),
    via: openedAt ? "registry" : "log",
    ...(first ? { source: { path, sessionId, files: [path] } } : {}),
  };
}

/** Directories in which a lock was seen: there the lack of one says that nothing runs. */
const keepsLocks = new Set<string>();

/** Running sessions of the repository, newest first. */
export async function liveSessions(repo: RepoRef): Promise<LiveSession[]> {
  const state = stateDir(repo);
  const { locks, sessions } = await openSessions(state);
  if (locks) keepsLocks.add(state);
  // Never a lock: nothing has run since we look, or this build keeps none.
  const found = keepsLocks.has(state) ? sessions : await recentSessions(state);
  const out = await Promise.all(found.map((session) => sessionOf(repo, session)));
  return out
    .filter((s) => s !== undefined)
    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
}

// ---------- following ----------

class Rewritten extends Error {}

/** One file has everything, subagents too. */
class SessionFollower {
  private readonly tail: JsonlTail;
  private readonly reader: SessionReader;
  private start: TraceEvent | undefined;
  /** Events of the reader already sent. */
  private sent = 0;
  private readonly seqs = new Map<TraceEvent, number>();
  /** Texts of calls; empty unless they are asked for. */
  private readonly texts = new Map<TraceEvent, string>();
  private readonly names = new Map<TraceEvent, RunName>();

  constructor(source: TraceSource, sessionId: string, options: FollowOptions) {
    this.tail = new JsonlTail(source.path);
    this.reader = new SessionReader(source.path, sessionId, {
      run: (event, name) => this.names.set(event, name),
      ...(options.texts ? { call: (event, text) => this.texts.set(event, text) } : {}),
    });
  }

  async poll(): Promise<FollowBatch["events"]> {
    const { lines, rewritten } = await this.tail.read();
    if (rewritten) throw new Rewritten();
    const { reader } = this;
    reader.read(lines);

    const out = new Set<TraceEvent>();
    const start = reader.start();
    if (!start) return [];
    // The branch may come later than the rest.
    if (!this.start) this.start = start;
    if (this.seqs.size === 0 || JSON.stringify(this.start) !== JSON.stringify(start))
      out.add(Object.assign(this.start, start));
    for (const event of reader.events.slice(this.sent)) out.add(event);
    this.sent = reader.events.length;
    for (const event of reader.changed) out.add(event);
    reader.changed.clear();
    for (const event of out) if (!this.seqs.has(event)) this.seqs.set(event, this.seqs.size);
    // Copies: a later poll may change the reader's events.
    return [...out]
      .map((event) => {
        const text = this.texts.get(event);
        const run = this.names.get(event);
        return {
          seq: this.seqs.get(event) ?? 0,
          event: { ...event },
          ...(text ? { text } : {}),
          ...(run ? { run } : {}),
        };
      })
      .sort((a, b) => a.seq - b.seq);
  }
}

/** Follows the log of a session. */
export function followTrace(source: TraceSource, options: FollowOptions = {}): TraceFollower {
  const { sessionId } = source;
  if (!sessionId) throw new Error("followTrace needs the session id");
  let current = new SessionFollower(source, sessionId, options);
  let reset = false;
  return {
    async poll() {
      let events: FollowBatch["events"];
      try {
        events = await current.poll();
      } catch (error) {
        if (!(error instanceof Rewritten)) throw error;
        current = new SessionFollower(source, sessionId, options);
        reset = true;
        events = await current.poll();
      }
      const batch = { reset, events };
      reset = false;
      return batch;
    },
  };
}
