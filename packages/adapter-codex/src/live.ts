import { open, readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  asObject,
  type FollowBatch,
  type FollowOptions,
  firstJsonLine,
  homeDirOf,
  isPathUnder,
  JsonlTail,
  type JsonObject,
  type LiveSession,
  type RepoRef,
  type RunName,
  readJsonLines,
  type TraceFollower,
  type TraceSource,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import {
  childReader,
  isRollout,
  MAIN,
  type Meta,
  metaOf,
  RolloutReader,
  rolloutFiles,
  type TextListener,
} from "./trace.ts";

/**
 * Running sessions of Codex, and following their rollouts.
 *
 * Codex holds a lock on `~/.codex/thread-writer-locks/<thread id>.lock` while a
 * thread is open (seen in 0.166 and 0.180; undocumented). The file is empty, is
 * removed on exit and stays, unlocked, after a crash. A subagent has a lock of
 * its own. The rollout appears with the first prompt; before it nothing says
 * which directory the thread belongs to, so such a session is not listed.
 *
 * What Codex keeps to itself: that it waits for the user to allow a command or
 * to answer. Its log has only the open call, so such a session reads as busy.
 */

const LOCK_FILE = /^([\w-]+)\.lock$/;
/** Without locks: a log written this recently belongs to a running session. */
const RECENT_LOG_MS = 2 * 60_000;
/** Where a lock cannot be tested, its file may be left from a crash: the log decides, more patiently. */
const RECENT_LOCKED_LOG_MS = 30 * 60_000;
/** Polls a subagent rollout waits for its first line or for its parent. */
const PLACE_POLLS = 20;
const DAY_MS = 24 * 60 * 60_000;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const sessionsDir = (repo: RepoRef) => join(homeDirOf(repo), ".codex", "sessions");

// ---------- which threads are open ----------

/** Whether a program holds the lock file; `undefined`: this system does not tell. */
async function isHeld(file: string, locks: string | undefined): Promise<boolean | undefined> {
  if (process.platform === "win32") {
    // A held lock refuses reads there. Reading takes no lock, so Codex is not disturbed.
    const handle = await open(file, "r").catch(() => undefined);
    if (!handle) return false; // removed just now
    try {
      await handle.read(Buffer.alloc(1), 0, 1, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EBUSY";
    } finally {
      await handle.close();
    }
  }
  if (locks === undefined) return undefined;
  const info = await stat(file).catch(() => null);
  // `1: FLOCK  ADVISORY  WRITE 119 00:69:1199648 0 EOF`: device and inode of the file.
  return info !== null && new RegExp(`:${info.ino} \\d+ \\S+$`, "m").test(locks);
}

interface OpenThread {
  id: string;
  openedAt: Date;
  /** The lock is held; else its file exists and nothing more is known. */
  sure: boolean;
}

/** Threads with a lock; `undefined` when this Codex keeps none. */
async function openThreads(repo: RepoRef): Promise<OpenThread[] | undefined> {
  const dir = join(homeDirOf(repo), ".codex", "thread-writer-locks");
  const names = await readdir(dir).catch(() => undefined);
  if (!names) return undefined;
  const locks =
    process.platform === "linux"
      ? await readFile("/proc/locks", "utf8").catch(() => undefined)
      : undefined;
  const out: OpenThread[] = [];
  for (const name of names) {
    const id = LOCK_FILE.exec(name)?.[1];
    if (!id) continue;
    const held = await isHeld(join(dir, name), locks);
    const info = held === false ? null : await stat(join(dir, name)).catch(() => null);
    if (info) out.push({ id, openedAt: info.mtime, sure: held === true });
  }
  return out;
}

// ---------- their rollouts ----------

const dayDir = (sessions: string, at: Date) =>
  join(
    sessions,
    String(at.getFullYear()),
    String(at.getMonth() + 1).padStart(2, "0"),
    String(at.getDate()).padStart(2, "0"),
  );

/** Rollouts directly in the given directories, those that exist. */
async function rolloutsIn(dirs: readonly string[]): Promise<string[]> {
  const lists = await Promise.all(
    dirs.map(async (dir) =>
      (await readdir(dir).catch(() => [])).filter(isRollout).map((name) => join(dir, name)),
    ),
  );
  return lists.flat();
}

const around = (sessions: string, at: number, days: readonly number[]) =>
  days.map((d) => dayDir(sessions, new Date(at + d * DAY_MS)));

/** When a thread was made: its id is a UUID of version 7, which begins with the time. */
function madeAt(id: string): number | undefined {
  const hex = /^([0-9a-f]{8})-([0-9a-f]{4})-7/i.exec(id);
  return hex ? Number.parseInt(`${hex[1]}${hex[2]}`, 16) : undefined;
}

/** Found once, a rollout stays where it is; asked for every second. */
const found = new Map<string, string>();

/** The rollout of a thread. It lies under the day the thread was made, also when resumed later. */
async function rolloutOf(sessions: string, id: string): Promise<string | undefined> {
  const key = join(sessions, id);
  const known = found.get(key);
  if (known && (await stat(known).catch(() => null))) return known;
  const at = madeAt(id);
  // The neighbours: the day is that of the clock of the machine, which may have moved.
  const files =
    at === undefined
      ? await rolloutFiles(sessions)
      : await rolloutsIn(around(sessions, at, [-1, 0, 1]));
  const file = files.find((f) => f.endsWith(`-${id}.jsonl`));
  if (file) found.set(key, file);
  return file;
}

const TAIL_BYTES = 256 * 1024;
const TURN_EVENT = /"type":\s*"(?:task|turn)_/;

/**
 * Whether a turn is open, from the end of the rollout. Hardly anything is
 * written after a turn ends, so an end without any mark is that of a long turn.
 */
async function statusOf(file: string): Promise<LiveSession["status"]> {
  const handle = await open(file, "r").catch(() => undefined);
  if (!handle) return "unknown";
  try {
    const { size } = await handle.stat();
    const from = Math.max(0, size - TAIL_BYTES);
    const { buffer, bytesRead } = await handle.read(
      Buffer.alloc(size - from),
      0,
      size - from,
      from,
    );
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n");
    // The last one is empty or still being written; the first one may be cut.
    for (const line of lines.slice(from > 0 ? 1 : 0, -1).reverse()) {
      if (!TURN_EVENT.test(line)) continue;
      let entry: JsonObject | undefined;
      try {
        entry = asObject(JSON.parse(line));
      } catch {
        continue;
      }
      if (entry?.type !== "event_msg") continue;
      const type = asObject(entry.payload)?.type;
      if (type === "task_started" || type === "turn_started") return "busy";
      if (type === "task_complete" || type === "turn_complete" || type === "turn_aborted")
        return "idle";
    }
    return from > 0 ? "busy" : "unknown";
  } catch {
    return "unknown";
  } finally {
    await handle.close();
  }
}

/** The session a rollout belongs to; none for subagents and for other directories. */
async function sessionOf(
  repo: RepoRef,
  file: string,
  rest: Pick<LiveSession, "status" | "via"> & { openedAt?: Date },
): Promise<LiveSession | undefined> {
  const first = await firstJsonLine(file, (e) => e.type === "session_meta", 1);
  const meta = metaOf(first);
  if (!meta.id || !meta.cwd || meta.parent || !isPathUnder(meta.cwd, repo.root)) return undefined;
  const payload = asObject(first?.payload);
  const startedAt = rest.openedAt?.toISOString() ?? text(payload?.timestamp);
  const version = text(payload?.cli_version);
  // Its terminal window logs itself as `vscode` too; only the originator tells them apart.
  const originator = text(payload?.originator);
  const entrypoint = originator === "codex-tui" ? originator : text(payload?.source);
  return {
    sessionId: meta.id,
    cwd: meta.cwd,
    status: rest.status,
    ...(startedAt ? { startedAt } : {}),
    ...(version ? { vendorVersion: version } : {}),
    ...(entrypoint ? { entrypoint } : {}),
    via: rest.via,
    source: { path: file, sessionId: meta.id, files: [file] },
  };
}

const age = async (file: string) =>
  Date.now() - ((await stat(file).catch(() => null))?.mtimeMs ?? 0);

/** Running sessions of the repository, newest first. */
export async function liveSessions(repo: RepoRef): Promise<LiveSession[]> {
  const sessions = sessionsDir(repo);
  const threads = await openThreads(repo);
  const out: (LiveSession | undefined)[] = [];
  if (threads) {
    for (const { id, openedAt, sure } of threads) {
      const file = await rolloutOf(sessions, id);
      if (!file || (!sure && (await age(file)) > RECENT_LOCKED_LOG_MS)) continue;
      const status = await statusOf(file);
      out.push(await sessionOf(repo, file, { status, via: sure ? "registry" : "log", openedAt }));
    }
  } else {
    // Builds without locks. A session resumed from an earlier day is not found: that
    // would take a look at every rollout there is, each second.
    for (const file of await rolloutsIn(around(sessions, Date.now(), [-1, 0]))) {
      if ((await age(file)) > RECENT_LOG_MS || file.endsWith(".zst")) continue;
      out.push(await sessionOf(repo, file, { status: await statusOf(file), via: "log" }));
    }
  }
  return out
    .filter((s) => s !== undefined)
    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
}

// ---------- following ----------

interface FollowedLog {
  tail: JsonlTail;
  reader: RolloutReader;
  path: string[];
  /** Events of the reader already sent. */
  sent: number;
}

/** A rollout that may be of a subagent of this session. */
interface Candidate {
  file: string;
  /** How many more polls it is worth waiting for. */
  polls: number;
}

class Rewritten extends Error {}

class SessionFollower {
  /** By thread id; the root first. */
  private readonly logs = new Map<string, FollowedLog>();
  private start: ReturnType<RolloutReader["start"]>;
  private startChanged = false;
  private candidates: Candidate[];
  private readonly files = new Set<string>();
  private readonly seqs = new Map<TraceEvent, number>();
  /** Texts of calls; empty unless they are asked for. */
  private readonly texts = new Map<TraceEvent, string>();
  private readonly names = new Map<TraceEvent, RunName>();
  private readonly listener: TextListener;
  /** The directory of the days, when the rollout lies in one. */
  private readonly sessions: string | undefined;
  private lookedBack = false;

  constructor(
    private readonly source: TraceSource,
    private readonly sessionId: string,
    private readonly options: FollowOptions,
  ) {
    this.listener = {
      run: (event, name) => this.names.set(event, name),
      ...(options.texts ? { call: (event, text) => this.texts.set(event, text) } : {}),
    };
    const day = dirname(source.path);
    if (/[/\\]\d{4}[/\\]\d\d[/\\]\d\d$/.test(day)) this.sessions = dirname(dirname(dirname(day)));
    const path = [MAIN];
    this.logs.set(sessionId, {
      tail: new JsonlTail(source.path),
      reader: new RolloutReader({ file: source.path, sessionId, path }, this.listener),
      path,
      sent: 0,
    });
    this.files.add(source.path);
    this.candidates = [];
    // Those the caller names are of this session for sure.
    this.consider(source.files, Number.POSITIVE_INFINITY);
  }

  private consider(files: readonly string[], polls = PLACE_POLLS): void {
    for (const file of files) {
      if (this.files.has(file)) continue;
      this.files.add(file);
      this.candidates.push({ file, polls });
    }
  }

  private async take(log: FollowedLog): Promise<void> {
    const { file } = log.tail;
    if (file.endsWith(".zst")) {
      // Compressed once it is finished: read in one go, never followed.
      if (log.reader.start()) return;
      log.reader.read(await readJsonLines(file));
      return;
    }
    const { lines, rewritten } = await log.tail.read();
    if (rewritten) throw new Rewritten();
    log.reader.read(lines);
  }

  async poll(): Promise<FollowBatch["events"]> {
    for (const log of this.logs.values()) await this.take(log);
    await this.placeSubagents();

    // Nothing below fails: an error above leaves what was read for the next poll.
    const out = new Map<number, TraceEvent>();
    const send = (event: TraceEvent) => {
      let seq = this.seqs.get(event);
      if (seq === undefined) {
        seq = this.seqs.size;
        this.seqs.set(event, seq);
      }
      out.set(seq, event);
    };
    this.open();
    if (this.start && this.startChanged) send(this.start);
    this.startChanged = false;
    for (const log of this.logs.values()) {
      for (const event of log.reader.events.slice(log.sent)) send(event);
      log.sent = log.reader.events.length;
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

  /** The start event; its model comes a few lines after the first one. */
  private open(): void {
    const now = this.logs.get(this.sessionId)?.reader.start();
    // The rest of it is in the first line.
    if (!now || (this.start && this.start.model === now.model)) return;
    if (this.start) this.start.model = now.model;
    else this.start = now;
    this.startChanged = true;
  }

  /** Rollouts that may be of subagents: made on the day of the session or later. */
  private async lookAround(): Promise<void> {
    if (!this.sessions || this.options.ended) return;
    if (!this.lookedBack) {
      this.lookedBack = true;
      const from = dirname(this.source.path);
      const days = new Set((await rolloutFiles(this.sessions)).map((file) => dirname(file)));
      this.consider(await rolloutsIn([...days].filter((day) => day >= from)));
    }
    this.consider(await rolloutsIn(around(this.sessions, Date.now(), [-1, 0])));
  }

  private async placeSubagents(): Promise<void> {
    await this.lookAround();
    const waiting: (Candidate & { startedAt: string; meta: Meta })[] = [];
    for (const item of this.candidates) {
      const first = await firstJsonLine(item.file, (e) => e.type === "session_meta", 1);
      const meta = metaOf(first);
      if (first && meta.id && !meta.parent) continue; // a session of its own
      waiting.push({ ...item, meta, startedAt: text(first?.timestamp) ?? "" });
    }
    // A nested agent can be placed once its parent is.
    for (let progress = true; progress; ) {
      progress = false;
      for (const item of [...waiting]) {
        const { meta, file } = item;
        const parent = meta.parent ? this.logs.get(meta.parent) : undefined;
        if (!meta.id || !parent) continue;
        waiting.splice(waiting.indexOf(item), 1);
        progress = true;
        if (this.logs.has(meta.id)) continue;
        const { reader, path } = childReader(
          file,
          { ...meta, id: meta.id },
          item.startedAt,
          parent,
          this.sessionId,
          this.listener,
        );
        const log: FollowedLog = { tail: new JsonlTail(file), reader, path, sent: 0 };
        this.logs.set(meta.id, log);
        await this.take(log);
      }
    }
    // The first line may still be coming, and so may the parent.
    this.candidates = waiting.flatMap(({ file, polls }) =>
      polls > 1 ? [{ file, polls: polls - 1 }] : [],
    );
  }
}

/** Follows the rollout of a session and those of its subagents. */
export function followTrace(source: TraceSource, options: FollowOptions = {}): TraceFollower {
  const sessionId =
    source.sessionId ?? /([0-9a-f]{8}(?:-[0-9a-f]+){4})\.jsonl/.exec(basename(source.path))?.[1];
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
