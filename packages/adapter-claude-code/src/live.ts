import { readFile, stat } from "node:fs/promises";
import { uptime } from "node:os";
import { join } from "node:path";
import {
  asObject,
  type FollowBatch,
  type FollowOptions,
  isPathUnder,
  type JsonLine,
  JsonlTail,
  type LiveSession,
  type RepoRef,
  type RunName,
  type TraceFollower,
  type TraceSource,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import {
  encodeProjectDir,
  endedAgents,
  isJournal,
  LogReader,
  listNames,
  MAIN,
  type PendingLog,
  pendingLog,
  projectDirs,
  SessionLinks,
  SessionStart,
  sessionsHomeOf,
  subagentFiles,
  subagentReader,
  type TextListener,
  traceSources,
} from "./trace.ts";

/**
 * Running sessions of Claude Code, and following their transcripts.
 *
 * Claude Code keeps one `~/.claude/sessions/<pid>.json` per running process
 * (seen in 2.1.288 to 2.1.357; undocumented). Next to it lie `<pid>.<hash>.key`
 * files with secrets of the process: only `<pid>.json` is opened, and only the
 * fields of `LiveSession` are taken from it.
 */

const REGISTRY_FILE = /^(\d+)\.json$/;
/** Without a registry: a log written this recently belongs to a running session. */
const RECENT_LOG_MS = 2 * 60_000;
/** Process ids start over after a boot; the clock may be adjusted meanwhile. */
const BOOT_SLACK_MS = 60_000;
/** Polls a subagent log waits for the call that started it; of an ended session, one more. */
const PLACE_POLLS = 20;
const PLACE_POLLS_ENDED = 2;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

function isRunning(pid: number): boolean {
  try {
    // Signal 0 checks that the process exists and sends nothing.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const isFile = async (path: string) => (await stat(path).catch(() => null))?.isFile() === true;

/** The transcript of a session: under its cwd, else in another directory of the repository. */
async function logOf(
  repo: RepoRef,
  cwd: string,
  sessionId: string,
): Promise<TraceSource | undefined> {
  const name = `${sessionId}.jsonl`;
  const projects = join(sessionsHomeOf(repo), "projects");
  const direct = join(projects, encodeProjectDir(cwd), name);
  if (await isFile(direct)) return { path: direct, sessionId, files: [direct] };
  for (const dir of await projectDirs(repo)) {
    const path = join(dir, name);
    if (await isFile(path)) return { path, sessionId, files: [path] };
  }
  return undefined;
}

const WAITS: Record<string, LiveSession["waitingFor"]> = {
  "permission prompt": "permission",
  "sandbox request": "permission",
  "input needed": "answer",
};

/** The words are those of `claude agents --json`; one that is new here is no guess. */
function statusOf(entry: Record<string, unknown>): Pick<LiveSession, "status" | "waitingFor"> {
  const { status } = entry;
  if (status === "waiting")
    return { status, waitingFor: WAITS[text(entry.waitingFor) ?? ""] ?? "other" };
  return { status: status === "busy" || status === "idle" ? status : "unknown" };
}

/**
 * Sessions of the registry, of any directory. `undefined` when there is no
 * registry or none of its files can be read; an empty one says that nothing runs.
 */
async function registry(repo: RepoRef): Promise<Omit<LiveSession, "source">[] | undefined> {
  const dir = join(sessionsHomeOf(repo), "sessions");
  const bootedAt = Date.now() - uptime() * 1000;
  const exists = (await stat(dir).catch(() => null))?.isDirectory() === true;
  let files = 0;
  let readable = 0;
  const byId = new Map<string, { startedAt: number; session: Omit<LiveSession, "source"> }>();
  for (const { name, isDirectory } of await listNames(dir)) {
    const pid = Number(REGISTRY_FILE.exec(name)?.[1]);
    if (isDirectory || !Number.isSafeInteger(pid) || pid <= 0) continue;
    files += 1;
    let entry: Record<string, unknown> | undefined;
    try {
      entry = asObject(JSON.parse(await readFile(join(dir, name), "utf8")));
    } catch {
      continue; // removed or being written
    }
    const sessionId = text(entry?.sessionId);
    const cwd = text(entry?.cwd);
    // The id becomes a file name: nothing but an id may get there.
    if (!entry || !sessionId || !cwd || !/^[\w-]+$/.test(sessionId)) continue;
    readable += 1;
    const startedAt = typeof entry.startedAt === "number" ? entry.startedAt : 0;
    if (!isRunning(pid) || (startedAt > 0 && startedAt < bootedAt - BOOT_SLACK_MS)) continue;
    // The same session resumed in a second process: the newer one writes the log.
    if ((byId.get(sessionId)?.startedAt ?? -1) >= startedAt) continue;
    const since = new Date(typeof entry.statusUpdatedAt === "number" ? entry.statusUpdatedAt : 0);
    const title = text(entry.name);
    const version = text(entry.version);
    const entrypoint = text(entry.entrypoint);
    byId.set(sessionId, {
      startedAt,
      session: {
        sessionId,
        cwd,
        ...statusOf(entry),
        ...(since.getTime() > 0 ? { since: since.toISOString() } : {}),
        ...(title ? { name: title } : {}),
        ...(startedAt > 0 ? { startedAt: new Date(startedAt).toISOString() } : {}),
        ...(version ? { vendorVersion: version } : {}),
        ...(entrypoint ? { entrypoint } : {}),
        via: "registry",
      },
    });
  }
  if (!exists || (files > 0 && readable === 0)) return undefined;
  return [...byId.values()].map((s) => s.session);
}

/** Running sessions of the repository, newest first. */
export async function liveSessions(repo: RepoRef): Promise<LiveSession[]> {
  const listed = await registry(repo);
  const sessions: LiveSession[] = [];
  if (listed) {
    for (const session of listed) {
      if (!isPathUnder(session.cwd, repo.root)) continue;
      const source = await logOf(repo, session.cwd, session.sessionId);
      sessions.push({ ...session, ...(source ? { source } : {}) });
    }
  } else {
    // Builds without a registry, or a format this adapter cannot read.
    for (const source of await traceSources(repo)) {
      const info = await stat(source.path).catch(() => null);
      if (!info || !source.sessionId || Date.now() - info.mtimeMs > RECENT_LOG_MS) continue;
      sessions.push({
        sessionId: source.sessionId,
        cwd: repo.root,
        status: "unknown",
        startedAt: info.birthtime.toISOString(),
        via: "log",
        source,
      });
    }
  }
  return sessions.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
}

interface FollowedLog {
  tail: JsonlTail;
  reader: LogReader;
  /** Events of the reader already sent. */
  sent: number;
}

interface WaitingLog {
  tail: JsonlTail;
  log: PendingLog;
  lines: JsonLine[];
  polls: number;
}

/** Bytes of a log that are taken in at once. */
const PART = 16 << 20;

class Rewritten extends Error {}

class SessionFollower {
  private readonly links = new SessionLinks();
  private readonly opening = new SessionStart();
  private start: TraceEvent | undefined;
  private startChanged = false;
  private readonly logs: FollowedLog[] = [];
  private waiting: WaitingLog[] = [];
  /** Of workflow runs; they tell which agents have ended. */
  private readonly journals: JsonlTail[] = [];
  /** Agents by id whose workflow has their result; their logs are read once more first. */
  private ended = new Set<string>();
  private readonly byAgent = new Map<string, LogReader>();
  private readonly files = new Set<string>();
  private readonly seqs = new Map<TraceEvent, number>();
  /** Texts of calls; empty unless they are asked for. */
  private readonly texts = new Map<TraceEvent, string>();
  private readonly names = new Map<TraceEvent, RunName>();
  private readonly listener: TextListener;
  private readonly patience: number;

  constructor(
    private readonly source: TraceSource,
    private readonly sessionId: string,
    options: FollowOptions,
  ) {
    this.patience = options.ended ? PLACE_POLLS_ENDED : PLACE_POLLS;
    this.listener = {
      run: (event, name) => this.names.set(event, name),
      ...(options.texts ? { call: (event, text) => this.texts.set(event, text) } : {}),
    };
    this.follow(
      new JsonlTail(source.path),
      new LogReader(
        { sessionId, file: source.path, path: [MAIN], child: false },
        this.links,
        this.listener,
      ),
    );
  }

  private follow(tail: JsonlTail, reader: LogReader): FollowedLog {
    this.files.add(tail.file);
    const log = { tail, reader, sent: 0 };
    this.logs.push(log);
    return log;
  }

  private async lines(tail: JsonlTail): Promise<JsonLine[]> {
    const { lines, rewritten } = await tail.read();
    if (rewritten) throw new Rewritten();
    return lines;
  }

  /** What is new in a log, part by part: a long session has hundreds of megabytes. */
  private async take(log: FollowedLog): Promise<void> {
    for (let more = true; more; ) {
      const part = await log.tail.read(PART);
      if (part.rewritten) throw new Rewritten();
      if (log === this.logs[0]) this.open(part.lines);
      log.reader.read(part.lines, true);
      more = part.more;
    }
  }

  async poll(): Promise<FollowBatch["events"]> {
    const out = new Map<number, TraceEvent>();
    const send = (event: TraceEvent) => {
      let seq = this.seqs.get(event);
      if (seq === undefined) {
        seq = this.seqs.size;
        this.seqs.set(event, seq);
      }
      out.set(seq, event);
    };

    for (const log of this.logs) await this.take(log);
    for (const id of this.ended) {
      const reader = this.byAgent.get(id);
      if (!reader) continue;
      reader.end();
      this.ended.delete(id);
    }
    await this.placeSubagents();
    for (const tail of this.journals)
      for (const id of endedAgents(await this.lines(tail))) this.ended.add(id);

    // Nothing below fails: an error above leaves what was read for the next poll.
    if (this.start && this.startChanged) send(this.start);
    this.startChanged = false;
    for (const log of this.logs) {
      const fresh = log.reader.events.slice(log.sent);
      if (fresh.some((e) => e.type === "agent.returned")) log.reader.tagSpawns();
      log.sent = log.reader.events.length;
      for (const event of fresh) send(event);
      for (const event of log.reader.changed) send(event);
      log.reader.changed.clear();
    }
    // Copies: a later poll may change the reader's events.
    return [...out]
      .sort(([a], [b]) => a - b)
      .map(([seq, event]) => {
        const text = this.texts.get(event);
        const run = this.names.get(event);
        return { seq, event: { ...event }, ...(text ? { text } : {}), ...(run ? { run } : {}) };
      });
  }

  /** The start event; its model is only known with the first reply. */
  private open(lines: readonly JsonLine[]): void {
    if (lines.length === 0) return;
    this.opening.add(lines);
    const now = this.opening.event(this.source);
    if (!now) return;
    if (!this.start) this.start = now;
    else if (JSON.stringify(this.start) === JSON.stringify(now)) return;
    else Object.assign(this.start, now);
    this.startChanged = true;
  }

  private async placeSubagents(): Promise<void> {
    for (const file of await subagentFiles(this.source.path, this.sessionId)) {
      if (this.files.has(file)) continue;
      this.files.add(file);
      if (isJournal(file)) {
        this.journals.push(new JsonlTail(file));
        continue;
      }
      this.waiting.push({
        tail: new JsonlTail(file),
        log: await pendingLog(file),
        lines: [],
        polls: 0,
      });
    }
    for (const item of this.waiting) {
      item.lines.push(...(await this.lines(item.tail)));
      item.polls += 1;
      // The meta file may be written after the log.
      if (!item.log.meta) item.log = await pendingLog(item.log.file);
    }
    // A nested agent can be placed once the log of its parent is read.
    for (let progress = true; progress; ) {
      progress = false;
      const left: WaitingLog[] = [];
      for (const item of this.waiting) {
        const run = this.links.runOf(item.log);
        // The meta file of a workflow's agent says what it is and which group it is in.
        const unnamed = item.log.workflow !== undefined && !item.log.meta;
        if ((!run || unnamed) && item.polls < this.patience) {
          left.push(item);
          continue;
        }
        const reader = subagentReader(this.sessionId, item.log, run, this.links, this.listener);
        reader.read(item.lines, true);
        this.byAgent.set(item.log.id, reader);
        this.follow(item.tail, reader);
        // The import learns the id from the agent's result, which is still to come.
        const callId = item.log.meta?.toolUseId;
        if (typeof callId === "string")
          for (const { reader: parent } of this.logs) parent.tagSpawn(callId, item.log.id);
        progress = true;
      }
      this.waiting = left;
    }
  }
}

/** Follows the transcript of a session and of its subagents. */
export function followTrace(source: TraceSource, options: FollowOptions = {}): TraceFollower {
  const sessionId = source.sessionId;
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
