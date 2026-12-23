/**
 * The state of a followed session, folded from its events: the agents, the
 * tools and components they called, what each of them put into the context,
 * and the feed. A node is a component, an agent or a tool, not one call; a
 * call joins an agent to its target. Pure; no DOM.
 *
 * Tokens. A model reply logs the exact size of its request. A result logs only
 * its bytes, so at first its tokens are an estimate; the next reply of the
 * same agent tells how much the context grew, and the growth less the reply
 * before is what the results in between really took. Several results share it
 * by their bytes; an image, which has no size in the log, takes the rest. A
 * prompt or a loaded file in between hides it: the estimate stays.
 */
import type {
  CompactionLimit,
  LiveEventsResult,
  LiveSessionInfo,
  StructureItem,
  StructureResult,
} from "@daedalyze/server/protocol";
import { nodeDisplayName } from "../../labels.ts";
import { Hints } from "./hints.ts";

export type FeedEvent = LiveEventsResult["events"][number];
export type LiveEvent = FeedEvent["event"];
type EventOf<T extends LiveEvent["type"]> = Extract<LiveEvent, { type: T }>;

/** `a:<agent key>`, `n:<IR node id>`, or `t:<tool>` for what the config does not have. */
export type NodeKey = `a:${string}` | `n:${string}` | `t:${string}`;

export type CallStatus = "ok" | "error" | "denied" | "lost";

export interface Call {
  id: string;
  /** Key of the run that made it. */
  run: string;
  agent: NodeKey;
  target: NodeKey;
  tool: string;
  path?: string;
  /** Tells whether two calls had the same input. */
  digest?: string;
  /** Its command, pattern or URL; only when the reader asked to see them. */
  text?: string;
  ts: string;
  /** Absent while it runs; `lost`: the session went on without a result. */
  status?: CallStatus;
  endTs?: string;
  bytes?: number;
  /** What the result added to the context. */
  tokens?: number;
  /** Output tokens of the reply that made it; only on the first call of a reply. */
  wrote?: number;
  /** `tokens` comes from the growth of the context, not from the bytes. */
  measured?: boolean;
}

export interface LiveNode {
  key: NodeKey;
  /** Kind of the IR node, or `tool`. */
  kind: string;
  label: string;
  /** IR node, for its page. */
  nodeId?: string;
  main?: true;
  /** Agents that worked: their number among them, from 0, which gives them a colour. */
  tint?: number;
  /** In context from the start of the session (instructions). */
  loaded?: true;
  uses: number;
  errors: number;
  denied: number;
  /** What it added to contexts: results, or its text for a loaded instruction. */
  tokens: number;
  /** Part of `tokens` that is an estimate. */
  estimated: number;
  /** Those tokens summed over every request that sent them. */
  sent: number;
  /** Agents: tokens the model wrote. */
  output: number;
  /** Agents: largest context of one request. */
  peak: number;
  lastAt?: string;
}

export interface Edge {
  from: NodeKey;
  to: NodeKey;
  uses: number;
  errors: number;
  denied: number;
  tokens: number;
}

/** One run of an agent: the main agent, or one start of a subagent. */
export interface Run {
  key: string;
  agent: NodeKey;
  /** What the session calls it: `Fix the login`. */
  name?: string;
  parent?: string;
  /** Tokens of its last request; `undefined` before the first one and after a compaction. */
  context: number | undefined;
  /** Context of its first request since the start or the last compaction. */
  base: number | undefined;
  /** Model of its last request. */
  model?: string;
  /** By how much its last requests grew, newest last. */
  growth: number[];
  /** What the replies since `base` wrote. */
  replies: number;
  /** What results put into the context since `base`, by node. */
  held: Map<NodeKey, number>;
  pending: Set<string>;
  returned: boolean;
  /** Line of its last reply, until a call follows it. */
  reply?: Row;
  lastAt: string;
}

export type RowKind =
  | "start"
  | "end"
  | "prompt"
  | "reply"
  | "call"
  | "loaded"
  | "hook"
  | "compacted"
  | "denied"
  | "error"
  | "skill";

/** A line of the feed. */
export interface Row {
  id: string;
  kind: RowKind;
  ts: string;
  agent: NodeKey;
  /** The run it belongs to, by key. */
  run?: string;
  node?: NodeKey;
  call?: Call;
  /** What the line says besides its nodes. */
  text?: string;
  /** Exact tokens from the log: a reply's request and output, a compaction's before and after. */
  tokens?: { context?: number; output?: number; before?: number; after?: number };
  tone?: "error" | "warn";
  /** A reply that made calls: the first of them shows its tokens. */
  absorbed?: true;
}

/** Something that has just happened, for the canvas to show. */
export type Effect =
  | { type: "call"; call: Call }
  | { type: "result"; call: Call }
  | { type: "reply"; agent: NodeKey; tokens: number }
  | { type: "prompt"; agent: NodeKey }
  | { type: "loaded"; agent: NodeKey; node: NodeKey }
  | { type: "hook"; agent: NodeKey; node: NodeKey; blocked: boolean }
  | { type: "compacted"; agent: NodeKey; before: number; after?: number }
  | { type: "error"; agent: NodeKey };

/** Bytes of a result per token until the session has shown its own ratio (median of real logs). */
const BYTES_PER_TOKEN = 2.3;
/** Measured bytes before the session's own ratio is trusted. */
const RATIO_AFTER = 4000;
/** A subagent without a logged end counts as running this long after its last event. */
const QUIET_MS = 45_000;
/** Requests that tell how fast a context grows. */
const PACE = 10;
/** Rows kept for the feed. */
const ROWS = 3000;

/** Kinds shown before their first use; the rest (documents, rules) appear when used. */
const SHOWN_KINDS = new Set(["instruction", "skill", "command", "hook", "mcpServer"]);

const MAIN = "main";

const requestOf = (e: EventOf<"model.call">): number =>
  e.inputTokens + (e.cachedTokens ?? 0) + (e.cacheWriteTokens ?? 0);

export class LiveModel {
  readonly nodes = new Map<NodeKey, LiveNode>();
  readonly edges = new Map<string, Edge>();
  readonly runs = new Map<string, Run>();
  readonly calls = new Map<string, Call>();
  /** Oldest first. */
  readonly rows: Row[] = [];
  readonly totals = { calls: 0, errors: 0, denied: 0, output: 0, replies: 0, compactions: 0 };
  model: string | undefined;
  startedAt: string | undefined;
  lastAt: string | undefined;
  /** Contexts the vendor compacted by itself, oldest first. */
  readonly compactions: { model: string; tokens: number }[] = [];
  /** What is worth a second look so far. */
  readonly hints = new Hints();
  /** Rows dropped from the front of the feed. */
  dropped = 0;

  readonly mainKey: NodeKey;
  private readonly items = new Map<string, StructureItem>();
  /** What the session calls its subagent runs, by the vendor's id of the run. */
  private readonly names = new Map<string, NonNullable<FeedEvent["run"]>>();
  private tints = 0;
  private readonly agentByNode = new Map<string, { key: NodeKey; label: string }>();
  /** Results since the last reply of a run, and whether something else came in between. */
  private readonly since = new Map<string, { calls: Call[]; other: boolean; output: number }>();
  private readonly measured = { bytes: 0, tokens: 0 };

  constructor(
    structure: StructureResult,
    readonly vendor: string,
  ) {
    this.mainKey = `a:${vendor}:main`;
    this.put(this.mainKey, "agent", "Main agent", { main: true });
    for (const a of structure.agents) {
      if (a.vendor !== vendor || a.agent === null || a.ghost) continue;
      const key: NodeKey = `a:${a.key}`;
      this.put(key, "agent", a.agent, a.nodeId ? { nodeId: a.nodeId } : {});
      if (a.nodeId) this.agentByNode.set(a.nodeId, { key, label: a.agent });
    }
    // What the main agent holds from the start.
    const atStart = new Set<string>();
    for (const l of structure.links) {
      if (l.type !== "loads" || !("agent" in l.from) || l.from.agent !== `${vendor}:main`) continue;
      if ("node" in l.to) atStart.add(l.to.node);
    }
    for (const i of structure.items) {
      this.items.set(i.nodeId, i);
      if (i.vendor !== vendor || !SHOWN_KINDS.has(i.kind)) continue;
      const node = this.item(i);
      if (i.kind === "instruction" && atStart.has(i.nodeId)) {
        node.loaded = true;
        node.tokens = node.estimated = i.tokens ?? 0;
      }
    }
  }

  // ---------- folding ----------

  /** Takes the events in, in their order; returns what the canvas should show of them. */
  fold(events: readonly FeedEvent[]): Effect[] {
    const effects: Effect[] = [];
    const sorted = [...events].sort(
      (a, b) => a.event.ts.localeCompare(b.event.ts) || a.seq - b.seq,
    );
    for (const { event, run } of sorted)
      if (run && event.type === "agent.spawned" && event.agentId)
        this.names.set(event.agentId, run);
    for (const item of sorted) this.take(item, effects);
    // A call shows after its whole batch: the log names its skill or server right behind it.
    return effects;
  }

  private take({ seq, event: e, text }: FeedEvent, effects: Effect[]): void {
    const run = this.run(e);
    const { agent } = run;
    this.startedAt ??= e.ts;
    if (!this.lastAt || e.ts > this.lastAt) this.lastAt = e.ts;
    run.lastAt = e.ts;
    const row = (kind: RowKind, rest: Partial<Row> = {}) =>
      this.row({ id: `${seq}`, kind, ts: e.ts, agent, run: run.key, ...rest });
    switch (e.type) {
      case "session.start":
        this.model ??= e.model;
        row("start", e.vendorVersion ? { text: `version ${e.vendorVersion}` } : {});
        break;
      case "session.end":
        row("end");
        break;
      case "prompt.submitted":
        // The user went on: whatever was still open got no result.
        for (const id of run.pending) this.close(run, id, "lost", e.ts);
        this.between(run).other = true;
        row("prompt");
        effects.push({ type: "prompt", agent });
        break;
      case "instruction.loaded": {
        this.between(run).other = true;
        const node = this.refNode(e.refs);
        if (node) {
          this.use(node, e.ts);
          this.edge(agent, node.key).uses += 1;
          effects.push({ type: "loaded", agent, node: node.key });
        }
        row("loaded", { ...(node ? { node: node.key } : {}), ...(e.file ? { text: e.file } : {}) });
        break;
      }
      case "model.call":
        this.reply(run, e);
        run.reply = row("reply", {
          tokens: { context: requestOf(e), output: e.outputTokens },
          text: e.model,
        });
        effects.push({ type: "reply", agent, tokens: e.outputTokens });
        break;
      case "tool.call": {
        const call = this.open(run, e);
        if (text) call.text = text;
        row("call", { call, node: call.target });
        effects.push({ type: "call", call });
        break;
      }
      case "tool.result": {
        const call = this.calls.get(e.callId);
        if (!call) break;
        // The owner of the call, not of the result: they are the same run in every known log.
        const owner = this.runs.get(call.run) ?? run;
        this.close(owner, e.callId, e.status, e.ts, e.resultBytes, e.resultTokens);
        effects.push({ type: "result", call });
        break;
      }
      case "skill.invoked": {
        const call = e.callId ? this.calls.get(e.callId) : undefined;
        const node = this.refNode(e.refs) ?? this.put(`t:skill:${e.skill}`, "skill", e.skill);
        if (call) this.aim(call, node);
        else {
          this.use(node, e.ts);
          this.edge(agent, node.key).uses += 1;
          row("skill", { node: node.key, text: e.by === "user" ? "typed by the user" : "" });
          effects.push({ type: "loaded", agent, node: node.key });
        }
        break;
      }
      case "agent.spawned": {
        const call = e.callId ? this.calls.get(e.callId) : undefined;
        const target = this.runNode(e.agent, e.agentId, e.refs);
        if (call) this.aim(call, target);
        else {
          this.use(target, e.ts);
          this.edge(agent, target.key).uses += 1;
        }
        break;
      }
      case "agent.returned": {
        const child = e.agentId
          ? [...this.runs.values()].find((r) => r.key.endsWith(`#${e.agentId}`))
          : undefined;
        if (child) {
          child.returned = true;
          for (const id of child.pending) this.close(child, id, "lost", e.ts);
        }
        break;
      }
      case "mcp.call": {
        const call = e.callId ? this.calls.get(e.callId) : undefined;
        const node = this.refNode(e.refs) ?? this.put(`t:mcp:${e.server}`, "mcpServer", e.server);
        if (call) this.aim(call, node);
        break;
      }
      case "hook.fired": {
        const node =
          this.refNode(e.refs) ??
          this.put(`t:hook:${e.hookName ?? e.rawEvent}`, "hook", e.hookName ?? e.rawEvent);
        const blocked = e.decision === "block";
        this.hints.hook(node.key, agent, run.key, blocked, e.ts);
        this.use(node, e.ts);
        const edge = this.edge(agent, node.key);
        edge.uses += 1;
        if (blocked) {
          node.denied += 1;
          edge.denied += 1;
        }
        const text = [e.hookName, e.decision === "none" ? undefined : HOOK_TEXT[e.decision]];
        row("hook", {
          node: node.key,
          text: text.filter(Boolean).join(" · "),
          ...(blocked ? { tone: "warn" as const } : {}),
        });
        effects.push({ type: "hook", agent, node: node.key, blocked });
        break;
      }
      case "context.compacted":
        this.hints.compacted(run.key, agent, e.ts);
        if (run.model && e.trigger !== "manual" && e.tokensBefore > 0)
          this.compactions.push({ model: run.model, tokens: e.tokensBefore });
        run.context = e.tokensAfter;
        run.base = undefined;
        run.replies = 0;
        run.held.clear();
        this.since.delete(run.key);
        this.totals.compactions += 1;
        row("compacted", {
          tokens: {
            before: e.tokensBefore,
            ...(e.tokensAfter !== undefined ? { after: e.tokensAfter } : {}),
          },
          ...(e.trigger ? { text: e.trigger } : {}),
        });
        effects.push({
          type: "compacted",
          agent,
          before: e.tokensBefore,
          ...(e.tokensAfter !== undefined ? { after: e.tokensAfter } : {}),
        });
        break;
      case "permission.requested":
        // A denied call also has a result, which counts it.
        if (e.decision === "deny") row("denied", { text: e.tool, tone: "warn" });
        break;
      case "error":
        this.totals.errors += 1;
        this.node(agent).errors += 1;
        row("error", { text: e.errorType, tone: "error" });
        effects.push({ type: "error", agent });
        break;
    }
  }

  private between(run: Run) {
    let s = this.since.get(run.key);
    if (!s) {
      s = { calls: [], other: false, output: 0 };
      this.since.set(run.key, s);
    }
    return s;
  }

  private open(run: Run, e: EventOf<"tool.call">): Call {
    const known = this.calls.get(e.callId);
    if (known) return known;
    // A file tool on a component's file goes to the component.
    const target = this.refNode(e.refs) ?? this.put(`t:${e.tool}`, "tool", e.tool);
    const path = e.paths?.[0];
    const call: Call = {
      id: e.callId,
      run: run.key,
      agent: run.agent,
      target: target.key,
      tool: e.tool,
      ts: e.ts,
      ...(path ? { path } : {}),
      ...(e.inputDigest ? { digest: e.inputDigest } : {}),
    };
    if (run.reply) {
      run.reply.absorbed = true;
      if (run.reply.tokens?.output !== undefined) call.wrote = run.reply.tokens.output;
      run.reply = undefined;
    }
    this.calls.set(call.id, call);
    run.pending.add(call.id);
    this.totals.calls += 1;
    this.use(target, e.ts);
    this.edge(run.agent, target.key).uses += 1;
    return call;
  }

  /** The log names what a call really goes to right after the call: a skill, a server, an agent. */
  private aim(call: Call, node: LiveNode): void {
    if (call.target === node.key) return;
    const before = this.nodes.get(call.target);
    const edge = this.edges.get(edgeKey(call.agent, call.target));
    if (before) {
      before.uses -= 1;
      // A tool that only ever stood in for another node leaves.
      if (before.uses === 0 && before.key.startsWith("t:")) this.nodes.delete(before.key);
    }
    if (edge) {
      edge.uses -= 1;
      if (edge.uses === 0) this.edges.delete(edgeKey(call.agent, call.target));
    }
    call.target = node.key;
    this.use(node, call.ts);
    this.edge(call.agent, node.key).uses += 1;
    for (let i = this.rows.length - 1; i >= 0; i--) {
      const row = this.rows[i] as Row;
      if (row.call !== call) continue;
      row.node = node.key;
      break;
    }
  }

  private close(
    run: Run,
    id: string,
    status: CallStatus,
    ts: string,
    bytes?: number,
    logged?: number,
  ): void {
    const call = this.calls.get(id);
    if (!call) return;
    run.pending.delete(id);
    // A late result replaces `lost`; a second one changes nothing.
    if (call.status && call.status !== "lost") return;
    call.status = status;
    call.endTs = ts;
    if (status === "lost") return;
    const node = this.node(call.target);
    const edge = this.edge(call.agent, call.target);
    if (status === "error") {
      node.errors += 1;
      edge.errors += 1;
      this.totals.errors += 1;
    } else if (status === "denied") {
      node.denied += 1;
      edge.denied += 1;
      this.totals.denied += 1;
    }
    if (bytes !== undefined) call.bytes = bytes;
    // No bytes: an image or nothing at all; the next reply tells.
    const tokens = logged ?? (bytes ? Math.round(bytes / this.ratio) : undefined);
    if (tokens !== undefined) this.price(call, tokens, logged !== undefined);
    this.between(run).calls.push(call);
    this.hints.closed(call, ts);
  }

  private get ratio(): number {
    const { bytes, tokens } = this.measured;
    return bytes >= RATIO_AFTER && tokens > 0
      ? Math.min(Math.max(bytes / tokens, 1), 6)
      : BYTES_PER_TOKEN;
  }

  /** Sets the tokens of a call, on the call, its node and its edge. */
  private price(call: Call, tokens: number, measured: boolean): void {
    const before = call.tokens ?? 0;
    const node = this.node(call.target);
    node.tokens += tokens - before;
    node.estimated += (measured ? 0 : tokens) - (call.measured ? 0 : before);
    this.edge(call.agent, call.target).tokens += tokens - before;
    call.tokens = tokens;
    if (measured) call.measured = true;
  }

  private reply(run: Run, e: EventOf<"model.call">): void {
    const context = requestOf(e);
    const node = this.node(run.agent);
    const between = this.between(run);
    const growth =
      run.context === undefined || run.base === undefined
        ? undefined
        : context - run.context - between.output;
    if (growth !== undefined && growth > 0 && !between.other && between.calls.length > 0) {
      const sized = between.calls.filter((c) => c.bytes);
      const blank = between.calls.filter((c) => !c.bytes);
      const bytes = sized.reduce((sum, c) => sum + (c.bytes ?? 0), 0);
      // An image has no size in the log: it gets what the texts next to it leave over.
      const texts = blank.length === 0 ? growth : Math.min(Math.round(bytes / this.ratio), growth);
      for (const c of sized) this.price(c, Math.round((texts * (c.bytes ?? 0)) / bytes), true);
      for (const c of blank) this.price(c, Math.round((growth - texts) / blank.length), true);
      if (blank.length === 0) {
        this.measured.bytes += bytes;
        this.measured.tokens += growth;
      }
    }
    this.hints.replied(run.key, run.agent, between.calls, context, e.ts);
    if (run.base === undefined || context < run.base) {
      // The first request, or one with less in it than the first had: a rewind.
      run.base = context;
      run.replies = 0;
      run.held.clear();
    } else {
      run.replies += between.output;
      for (const c of between.calls) {
        if (c.tokens) run.held.set(c.target, (run.held.get(c.target) ?? 0) + c.tokens);
      }
    }
    for (const [key, tokens] of run.held) this.node(key).sent += tokens;
    if (run.context !== undefined && run.base !== context && context > run.context) {
      run.growth.push(context - run.context);
      if (run.growth.length > PACE) run.growth.shift();
    }
    run.model = e.model;
    run.context = context;
    this.since.set(run.key, { calls: [], other: false, output: e.outputTokens });
    node.output += e.outputTokens;
    node.peak = Math.max(node.peak, context);
    node.lastAt = e.ts;
    this.totals.output += e.outputTokens;
    this.totals.replies += 1;
    if (run.key === MAIN) this.model = e.model;
  }

  // ---------- nodes ----------

  private run(e: LiveEvent): Run {
    const path = e.agentPath.length > 0 ? e.agentPath : [MAIN];
    const key = path.join("/");
    let run = this.runs.get(key);
    if (!run) {
      const last = path.at(-1) as string;
      const name = last.split("#")[0] as string;
      const id = last.includes("#") ? last.slice(last.lastIndexOf("#") + 1) : undefined;
      const agent = path.length === 1 ? this.mainKey : this.runNode(name, id, []).key;
      const called = id ? this.names.get(id)?.name : undefined;
      run = {
        key,
        agent,
        ...(called ? { name: called } : {}),
        ...(path.length > 1 ? { parent: path.slice(0, -1).join("/") } : {}),
        context: undefined,
        growth: [],
        base: undefined,
        replies: 0,
        held: new Map(),
        pending: new Set(),
        returned: false,
        lastAt: e.ts,
      };
      this.runs.set(key, run);
    }
    return run;
  }

  private put(
    key: NodeKey,
    kind: string,
    label: string,
    rest: Pick<LiveNode, "nodeId" | "main"> = {},
  ): LiveNode {
    let node = this.nodes.get(key);
    if (!node) {
      node = {
        key,
        kind,
        label,
        ...rest,
        uses: 0,
        errors: 0,
        denied: 0,
        tokens: 0,
        estimated: 0,
        sent: 0,
        output: 0,
        peak: 0,
      };
      this.nodes.set(key, node);
    }
    return node;
  }

  /** A node an edge, a run or a call names: it exists by construction. */
  private node(key: NodeKey): LiveNode {
    return this.nodes.get(key) ?? this.put(key, "tool", key.slice(2));
  }

  private item(i: StructureItem): LiveNode {
    const label = nodeDisplayName({
      kind: i.kind,
      name: i.name,
      ...(i.event ? { rawEvent: i.event } : {}),
      ...(i.matcher ? { matcher: i.matcher } : {}),
    });
    return this.put(`n:${i.nodeId}`, i.kind, label, { nodeId: i.nodeId });
  }

  /** The first component an event refers to; agents have nodes of their own. */
  private refNode(refs: readonly string[]): LiveNode | undefined {
    for (const id of refs) {
      const item = this.items.get(id);
      if (item) return this.item(item);
    }
    return undefined;
  }

  /**
   * The node of a run: its agent of the config, else the group it was started
   * in, else its type. Working agents get their colours in the order they start.
   */
  private runNode(type: string, id: string | undefined, refs: readonly string[]): LiveNode {
    const group = id ? this.names.get(id)?.group : undefined;
    const known = refs.length > 0 || this.nodes.get(`a:${this.vendor}:agent:${type}`)?.nodeId;
    const node =
      group && !known
        ? this.put(`a:${this.vendor}:group:${group.id}`, "agent", group.name)
        : this.agentNode(type, refs);
    if (!node.main) node.tint ??= this.tints++;
    return node;
  }

  private agentNode(name: string, refs: readonly string[]): LiveNode {
    for (const id of refs) {
      const agent = this.agentByNode.get(id);
      if (agent) return this.put(agent.key, "agent", agent.label);
    }
    return this.put(`a:${this.vendor}:agent:${name}`, "agent", name);
  }

  private use(node: LiveNode, ts: string): void {
    node.uses += 1;
    node.lastAt = ts;
  }

  private edge(from: NodeKey, to: NodeKey): Edge {
    const key = edgeKey(from, to);
    let edge = this.edges.get(key);
    if (!edge) {
      edge = { from, to, uses: 0, errors: 0, denied: 0, tokens: 0 };
      this.edges.set(key, edge);
    }
    return edge;
  }

  private row(row: Row): Row {
    let at = this.rows.length;
    while (at > 0 && (this.rows[at - 1] as Row).ts > row.ts) at--;
    this.rows.splice(at, 0, row);
    if (this.rows.length > ROWS) this.dropped += this.rows.splice(0, 500).length;
    return row;
  }
}

const HOOK_TEXT = { allow: "allowed", block: "blocked", modify: "changed the call" } as const;

export const edgeKey = (from: NodeKey, to: NodeKey): string => `${from}>${to}`;

// ---------- what the screen asks ----------

/**
 * `thinking`: works on a reply; `calling`: waits for a tool; `asking`: stopped until
 * the user answers; `idle`: waits for the next prompt.
 */
export type AgentState = "thinking" | "asking" | "calling" | "idle" | "off";

/** Whether a run still goes on. */
export function isActive(run: Run, session: LiveSessionInfo | undefined, now: number): boolean {
  if (!session?.running) return false;
  if (run.parent === undefined) return true;
  if (run.returned) return false;
  return run.pending.size > 0 || now - Date.parse(run.lastAt) < QUIET_MS;
}

/** Runs of one agent that are all shown; of more only those that go on. */
const RUNS = 40;

/** The runs to show around an agent, each on a place it keeps; none for a lone run without a name. */
export function runsAround(
  model: LiveModel,
  key: NodeKey,
  session: LiveSessionInfo | undefined,
  now: number,
): Run[] {
  if (key === model.mainKey) return [];
  const all = [...model.runs.values()].filter((r) => r.agent === key);
  if (all.length < 2 && !all[0]?.name) return [];
  return all.length > RUNS ? all.filter((r) => isActive(r, session, now)) : all;
}

const restOf = (session: LiveSessionInfo | undefined): AgentState =>
  session?.status === "waiting" ? "asking" : "idle";

/** What an agent does now, over all its runs. */
export function agentState(
  model: LiveModel,
  key: NodeKey,
  session: LiveSessionInfo | undefined,
  now: number,
): { state: AgentState; runs: number } {
  let state: AgentState = "off";
  let runs = 0;
  for (const run of model.runs.values()) {
    if (run.agent !== key || !isActive(run, session, now)) continue;
    runs += 1;
    // The status is the main agent's; a background subagent works on while it is idle.
    const own: AgentState =
      run.parent === undefined && session?.status !== "busy"
        ? restOf(session)
        : run.pending.size > 0
          ? "calling"
          : "thinking";
    if (own === "thinking" || (own === "calling" && state !== "thinking") || state === "off")
      state = own;
  }
  // Attached before its first event.
  if (runs === 0 && key === model.mainKey && session?.running) {
    return { state: session.status === "busy" ? "thinking" : restOf(session), runs: 1 };
  }
  return { state, runs };
}

/** The run whose context an agent's node shows: the fullest that goes on, else the last. */
export function shownRun(
  model: LiveModel,
  key: NodeKey,
  session: LiveSessionInfo | undefined,
  now: number,
): Run | undefined {
  const runs = [...model.runs.values()].filter((r) => r.agent === key);
  const active = runs.filter((r) => isActive(r, session, now));
  return active.length > 0
    ? active.reduce((a, b) => ((b.context ?? 0) > (a.context ?? 0) ? b : a))
    : runs.at(-1);
}

/** Calls without a result yet, of the runs that go on. */
export function openCalls(
  model: LiveModel,
  session: LiveSessionInfo | undefined,
  now: number,
): Call[] {
  const out: Call[] = [];
  for (const run of model.runs.values()) {
    if (run.pending.size === 0 || !isActive(run, session, now)) continue;
    if (run.parent === undefined && session?.status === "idle") continue;
    for (const id of run.pending) {
      const call = model.calls.get(id);
      if (call) out.push(call);
    }
  }
  return out;
}

export interface ContextPart {
  key: "start" | "results" | "replies" | "other";
  label: string;
  tokens: number;
  /** From the log, or worked out from it. */
  exact: boolean;
}

/** Room of a context until it is compacted, as far as earlier compactions tell. */
export interface Headroom {
  /** Where contexts of its model were compacted. */
  limit: number;
  /** Compactions that say so, and whether they are of this session. */
  compactions: number;
  own: boolean;
  /** Not below 0. */
  left: number;
  /** Requests it is enough for at the pace of the last ones. */
  requests?: number;
}

/** Steps that make a pace. */
const PACE_AFTER = 5;

/** `undefined` when no compaction of the model is known: the log does not have the limit. */
export function headroomOf(
  model: LiveModel,
  run: Run | undefined,
  limits: readonly CompactionLimit[],
): Headroom | undefined {
  if (run?.context === undefined || !run.model) return undefined;
  const seen = model.compactions
    .filter((c) => c.model === run.model)
    .map((c) => c.tokens)
    .sort((a, b) => a - b);
  const past = limits.find((l) => l.model === run.model);
  // Two of its own say more than those of other sessions, which may have had other settings.
  const own = seen.length >= 2 || (!past && seen.length > 0);
  const limit = own ? seen[Math.floor((seen.length - 1) / 2)] : past?.tokens;
  if (!limit) return undefined;
  const left = Math.max(limit - run.context, 0);
  const pace = run.growth.reduce((sum, g) => sum + g, 0) / Math.max(run.growth.length, 1);
  return {
    limit,
    own,
    compactions: own ? seen.length : (past?.compactions ?? 0),
    left,
    ...(run.growth.length >= PACE_AFTER && pace > 0 ? { requests: Math.floor(left / pace) } : {}),
  };
}

/** What the context of a run is made of. The parts add up to `run.context`. */
export function contextParts(run: Run | undefined): ContextPart[] {
  if (run?.context === undefined || run.base === undefined) return [];
  const grown = run.context - run.base;
  const replies = Math.min(run.replies, Math.max(grown, 0));
  const held = [...run.held.values()].reduce((a, b) => a + b, 0);
  const results = Math.min(held, Math.max(grown - replies, 0));
  const other = Math.max(grown - replies - results, 0);
  const parts: ContextPart[] = [
    { key: "start", label: "First request", tokens: run.base, exact: true },
    { key: "results", label: "Call results", tokens: results, exact: false },
    { key: "replies", label: "Replies", tokens: replies, exact: true },
    { key: "other", label: "Prompts and the rest", tokens: other, exact: false },
  ];
  return parts.filter((p) => p.tokens > 0);
}

/** Never used and not in context. */
export const isQuiet = (n: LiveNode): boolean => n.uses === 0 && !n.loaded && !n.main;

/** Unused components shown per kind; the rest are only counted. */
const QUIET_PER_KIND = 10;

/** The nodes to draw: everything that worked, and the unused ones up to a limit per kind. */
export function shownNodes(
  model: LiveModel,
  quiet: boolean,
): { nodes: LiveNode[]; hidden: number } {
  const seen = new Map<string, number>();
  let hidden = 0;
  const nodes = [...model.nodes.values()].filter((n) => {
    if (!isQuiet(n)) return true;
    const count = (seen.get(n.kind) ?? 0) + 1;
    seen.set(n.kind, count);
    if (quiet && count <= QUIET_PER_KIND) return true;
    hidden += 1;
    return false;
  });
  return { nodes, hidden };
}
