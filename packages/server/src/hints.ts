/**
 * What in a session is worth a second look while it runs: work done twice,
 * an agent that is stuck, a result that fills the context. The model tells it
 * what happens, so the hints belong to the moment shown, also in a replay.
 * Everything comes from counts, sizes and digests; no text is needed. Pure.
 */
import type { Call, NodeKey } from "./live-model.ts";

export type HintKind =
  /** The same part of an unchanged file, read again into the same context. */
  | "reread"
  /** The same call failed again and again. */
  | "same-failure"
  /** Reply after reply, nothing an agent called worked. */
  | "stuck"
  /** One result took a large part of the context. */
  | "heavy"
  /** Calls of one tool are denied again and again. */
  | "denied"
  /** A hook blocks most of what it sees. */
  | "hook-blocks"
  /** The context was full again soon after a compaction. */
  | "refilled";

export interface Hint {
  id: string;
  kind: HintKind;
  /** When it was first worth saying. */
  ts: string;
  /** When it grew last. */
  lastAt: string;
  agent: NodeKey;
  run: string;
  /** What it is about, else the agent itself. */
  node?: NodeKey;
  path?: string;
  /** The last call it is about. */
  call?: Call;
  /** Times it happened; `refilled`: replies between the two compactions. */
  count: number;
  /** Of how many, where that matters. */
  of?: number;
  /** Tokens spent on it. */
  tokens?: number;
  /** `heavy`: part of the context, 0..1. */
  share?: number;
}

/** From how many times on a hint is given; `false`: never. */
export type Limit = number | false;

/** `hints` of `.daedalyze/config.yaml`, with the defaults filled in. */
export interface HintLimits {
  reread: Limit;
  sameFailure: Limit;
  stuck: Limit;
  /** Both have to be reached; `share` of the context, 0..1. */
  heavy: { tokens: number; share: number } | false;
  denied: Limit;
  /** Both have to be reached; `share` of the runs of the hook, 0..1. */
  hookBlocks: { count: number; share: number } | false;
  /** At most so many replies between two compactions. */
  refilled: Limit;
}

/** Set by the sessions of a large repository: a hint has to stay rare. */
export const DEFAULT_HINTS = {
  reread: 3,
  sameFailure: 3,
  stuck: 3,
  heavy: { tokens: 20_000, share: 0.2 },
  denied: 3,
  hookBlocks: { count: 3, share: 0.5 },
  refilled: 15,
} satisfies HintLimits;

const reached = (count: number, limit: Limit): boolean => limit !== false && count >= limit;

interface Reads {
  tool: string;
  /** Size of the result: with another one the file has changed, by a command for example. */
  bytes: number;
  count: number;
  tokens: number;
}
interface RunState {
  /** Reads by file, then by the digest of the call. */
  reads: Map<string, Map<string, Reads>>;
  failures: Map<string, number>;
  /** Replies in a row without a call that worked. */
  stuck: number;
  stuckSince: string;
  /** Replies since the last compaction; `undefined` before the first. */
  replies: number | undefined;
}

export class Hints {
  /** In the order in which they were first worth saying. */
  readonly list: Hint[] = [];
  private readonly byId = new Map<string, Hint>();
  private readonly runs = new Map<string, RunState>();
  private readonly denials = new Map<NodeKey, number>();
  private readonly hooks = new Map<NodeKey, { fired: number; blocked: number }>();

  constructor(private readonly limits: HintLimits = DEFAULT_HINTS) {}

  /** A call has its result. */
  closed(call: Call, ts: string): void {
    const run = this.run(call.run);
    const { digest, path } = call;
    const about = { agent: call.agent, run: call.run, node: call.target, call };
    if (call.status === "denied") {
      const count = (this.denials.get(call.target) ?? 0) + 1;
      this.denials.set(call.target, count);
      if (reached(count, this.limits.denied))
        this.put(`denied:${call.target}`, "denied", ts, { ...about, count });
      return;
    }
    if (call.status === "error") {
      if (!digest) return;
      const count = (run.failures.get(digest) ?? 0) + 1;
      run.failures.set(digest, count);
      if (reached(count, this.limits.sameFailure))
        this.put(`same-failure:${call.run}:${digest}`, "same-failure", ts, { ...about, count });
      return;
    }
    if (digest) run.failures.delete(digest);
    if (!path) return;
    // Another tool on the file may have changed it, for every agent.
    for (const other of this.runs.values()) {
      const reads = other.reads.get(path);
      if (reads && [...reads.values()].some((r) => r.tool !== call.tool)) other.reads.delete(path);
    }
    // An image has no size in the log: nothing tells whether it is still the same.
    if (!digest || !call.bytes) return;
    const reads = run.reads.get(path) ?? new Map<string, Reads>();
    run.reads.set(path, reads);
    const before = reads.get(digest);
    const known =
      before?.bytes === call.bytes
        ? before
        : { tool: call.tool, bytes: call.bytes, count: 0, tokens: 0 };
    known.count += 1;
    if (known.count > 1) known.tokens += call.tokens ?? 0;
    reads.set(digest, known);
    if (reached(known.count, this.limits.reread))
      this.put(`reread:${call.run}:${path}`, "reread", ts, {
        ...about,
        path,
        count: known.count,
        tokens: known.tokens,
      });
  }

  /** A reply came: the results before it are in its context, `context` tokens. */
  replied(run: string, agent: NodeKey, calls: readonly Call[], context: number, ts: string): void {
    const state = this.run(run);
    if (state.replies !== undefined) state.replies += 1;
    if (calls.length === 0) return;
    if (calls.every((c) => c.status === "error")) {
      if (state.stuck === 0) state.stuckSince = ts;
      state.stuck += 1;
      if (reached(state.stuck, this.limits.stuck))
        this.put(`stuck:${run}:${state.stuckSince}`, "stuck", ts, {
          agent,
          run,
          call: calls.at(-1) as Call,
          count: state.stuck,
        });
    } else state.stuck = 0;
    const { heavy } = this.limits;
    if (!heavy) return;
    for (const call of calls) {
      const tokens = call.tokens ?? 0;
      const share = tokens / Math.max(context, 1);
      if (tokens < heavy.tokens || share < heavy.share) continue;
      this.put(`heavy:${call.id}`, "heavy", ts, {
        agent,
        run,
        node: call.target,
        call,
        count: 1,
        tokens,
        share: Math.min(share, 1),
        ...(call.path ? { path: call.path } : {}),
      });
    }
  }

  hook(node: NodeKey, agent: NodeKey, run: string, blocked: boolean, ts: string): void {
    const stat = this.hooks.get(node) ?? { fired: 0, blocked: 0 };
    this.hooks.set(node, stat);
    stat.fired += 1;
    if (!blocked) return;
    stat.blocked += 1;
    const { hookBlocks: limit } = this.limits;
    if (!limit || stat.blocked < limit.count || stat.blocked / stat.fired < limit.share) return;
    this.put(`hook-blocks:${node}`, "hook-blocks", ts, {
      agent,
      run,
      node,
      count: stat.blocked,
      of: stat.fired,
    });
  }

  compacted(run: string, agent: NodeKey, ts: string): void {
    const state = this.run(run);
    const { refilled } = this.limits;
    if (refilled !== false && state.replies !== undefined && state.replies <= refilled)
      this.put(`refilled:${run}:${ts}`, "refilled", ts, { agent, run, count: state.replies });
    state.replies = 0;
    // What was read before is no longer there: reading it again is no waste.
    state.reads.clear();
  }

  private run(key: string): RunState {
    let state = this.runs.get(key);
    if (!state) {
      state = {
        reads: new Map(),
        failures: new Map(),
        stuck: 0,
        stuckSince: "",
        replies: undefined,
      };
      this.runs.set(key, state);
    }
    return state;
  }

  private put(
    id: string,
    kind: HintKind,
    ts: string,
    rest: Omit<Hint, "id" | "kind" | "ts" | "lastAt">,
  ): void {
    const known = this.byId.get(id);
    if (known) {
      Object.assign(known, rest, { lastAt: ts });
      return;
    }
    const hint: Hint = { id, kind, ts, lastAt: ts, ...rest };
    this.byId.set(id, hint);
    this.list.push(hint);
  }
}
