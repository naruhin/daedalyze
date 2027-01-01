import { ConfigError, type IRPatchOp } from "@daedalyze/adapter-kit";
import { MAX_SESSION_NAME } from "@daedalyze/store";
import { z } from "zod";
import { BLUEPRINT_NAMES } from "./blueprints.ts";
import { UsageError } from "./host.ts";
import { LayoutKey, Place } from "./layout.ts";
import { MAX_WAIT_MS } from "./live.ts";
import {
  ErrorCodes,
  MAX_WEEKS,
  type Method,
  NEW_FILE_KINDS,
  type Notifications,
} from "./protocol.ts";
import { type HarnessService, MAX_MARKS, RpcError } from "./service.ts";

export interface CallContext {
  signal: AbortSignal;
  notify<N extends keyof Notifications>(method: N, params: Notifications[N]): void;
}

const none = z.object({}).strict().optional();
const vendor = z.string().min(1).max(100);
const sessionRef = { vendor, sessionId: z.string().min(1).max(500) };
const count = (max: number) => z.number().int().nonnegative().max(max);
const time = z
  .string()
  .max(40)
  .refine((t) => !Number.isNaN(Date.parse(t)), "not an ISO 8601 time");
const EVENT_TYPES = [
  "session.start",
  "session.end",
  "instruction.loaded",
  "prompt.submitted",
  "model.call",
  "tool.call",
  "tool.result",
  "skill.invoked",
  "agent.spawned",
  "agent.returned",
  "hook.fired",
  "mcp.call",
  "context.compacted",
  "permission.requested",
  "error",
] as const;

const editValue = z.union([z.string().max(100_000), z.array(z.string().max(1000)).max(1000)]);
const editText = z.string().max(500_000);
const nodeId = z.string().min(1).max(1000);
const editField = z.enum(["description", "tools", "model", "paths"]);
/** One line: it goes into a list of names. */
const referenceName = z
  .string()
  .max(1000)
  .regex(/^\S(?:[^\r\n]*\S)?$/);
/** What the settings of a hook or a server hold; the kit checks what it may be. */
const runText = z.string().min(1).max(10_000);
/** Directories of a harness of one's own. */
const harnessDirs = z.array(z.string().min(1).max(1000)).min(1).max(50);
const editOps = z
  .array(
    z.discriminatedUnion("op", [
      z.strictObject({ op: z.literal("remove"), id: nodeId }),
      z.strictObject({ op: z.literal("setText"), id: nodeId, text: editText }),
      z.strictObject({
        op: z.literal("setField"),
        id: nodeId,
        field: editField,
        value: editValue.nullable(),
      }),
      z.strictObject({
        op: z.literal("relink"),
        id: nodeId,
        field: z.string().min(1).max(500),
        from: referenceName,
        to: referenceName,
      }),
      // The entry itself is worked out by the server.
      z.strictObject({
        op: z.literal("describe"),
        dirs: harnessDirs,
        kinds: z.record(z.string().max(2000), z.string().max(50)).optional(),
      }),
      z.discriminatedUnion("kind", [
        z.strictObject({
          op: z.literal("create"),
          vendor,
          kind: z.literal("rule"),
          in: nodeId,
          text: editText,
        }),
        z.strictObject({
          op: z.literal("create"),
          vendor,
          kind: z.enum(["instruction", "skill", "agent", "command"]),
          layer: z.enum(["project", "local"]),
          name: z.string().min(1).max(1000),
          fields: z.partialRecord(editField, editValue).optional(),
          text: editText,
          copies: z
            .array(
              z.strictObject({
                path: z.string().min(1).max(1000),
                from: z.string().min(1).max(1000),
              }),
            )
            .max(1000)
            .optional(),
        }),
        z.strictObject({
          op: z.literal("create"),
          vendor,
          kind: z.literal("hook"),
          layer: z.enum(["project", "local"]),
          event: runText,
          matcher: runText.optional(),
          command: runText,
        }),
        z.strictObject({
          op: z.literal("create"),
          vendor,
          kind: z.literal("mcpServer"),
          layer: z.enum(["project", "local"]),
          name: runText,
          server: z.union([
            z.strictObject({
              command: runText,
              args: z.array(z.string().max(10_000)).max(1000).optional(),
              env: z.record(z.string().max(1000), z.string().max(10_000)).optional(),
              envVars: z.array(z.string().max(1000)).max(1000).optional(),
            }),
            z.strictObject({ url: runText, bearerVar: z.string().max(1000).optional() }),
          ]),
        }),
      ]),
    ]),
  )
  .min(1)
  .max(100);

const newFor = {
  vendors: z.array(vendor).max(100).optional(),
  local: z.boolean().optional(),
};
const initParams = z.strictObject({
  blueprint: z.enum(BLUEPRINT_NAMES),
  vendors: z.array(vendor).max(100).optional(),
});
const runParams = {
  scenarios: z.array(z.string().min(1).max(1000)).min(1).max(1000),
  vendors: z.array(vendor).min(1).max(100).optional(),
  runs: z.number().int().min(1).max(50).optional(),
  maxCostUsd: z.number().positive().max(10_000),
};
const previewId = z.string().regex(/^[0-9a-f]{64}$/);
const tokenLimit = z.number().int().min(1).max(100_000_000).optional();
const limitParams = z.strictObject({
  agent: z.string().min(1).max(1000).nullable(),
  warn: tokenLimit,
  fail: tokenLimit,
});

/** A patch as `edit/preview` takes it, e.g. from a file; throws a `UsageError`. */
export function parsePatch(value: unknown): { ops: IRPatchOp[] } {
  const parsed = z.strictObject({ ops: editOps }).safeParse(value);
  if (!parsed.success) throw new UsageError(z.prettifyError(parsed.error));
  return parsed.data as { ops: IRPatchOp[] };
}

/** Parameters of each method. Unknown fields are refused, so a typo is an error, not a no-op. */
const PARAMS: Record<Method, z.ZodType> = {
  initialize: none,
  "workspace/reload": none,
  "workspace/layers": z.strictObject({ user: z.boolean() }),
  "workspace/ir": z.object({ rules: z.boolean().optional() }).strict().optional(),
  "workspace/overview": none,
  "findings/list": none,
  "context/list": none,
  "context/get": z
    .object({ vendor, agent: z.string().min(1).max(500).nullable().optional() })
    .strict(),
  "coverage/get": z
    .object({ minSessions: z.number().int().positive().max(1_000_000).optional() })
    .strict()
    .optional(),
  "drift/get": none,
  "sessions/list": z
    .object({
      vendor: vendor.optional(),
      outcome: z.enum(["all", "issues", "compacted"]).optional(),
      sort: z.enum(["newest", "peak"]).optional(),
      pinnedFirst: z.boolean().optional(),
      from: time.optional(),
      to: time.optional(),
      limit: count(Number.MAX_SAFE_INTEGER).optional(),
      offset: count(Number.MAX_SAFE_INTEGER).optional(),
    })
    .strict()
    .optional(),
  "sessions/get": z.object(sessionRef).strict(),
  "sessions/label": z
    .strictObject({
      ...sessionRef,
      name: z.string().max(MAX_SESSION_NAME).nullable().optional(),
      pinned: z.boolean().optional(),
    })
    .refine((p) => p.name !== undefined || p.pinned !== undefined, "neither name nor pinned"),
  "sessions/events": z
    .object({
      ...sessionRef,
      offset: count(Number.MAX_SAFE_INTEGER).optional(),
      limit: count(Number.MAX_SAFE_INTEGER).optional(),
      agentPath: z.array(z.string().max(500)).max(100).optional(),
      types: z.array(z.enum(EVENT_TYPES)).max(EVENT_TYPES.length).optional(),
      text: z.string().max(500).optional(),
    })
    .strict(),
  "sessions/marks": z.object({ ...sessionRef, limit: count(MAX_MARKS).optional() }).strict(),
  "sessions/hints": z.object(sessionRef).strict(),
  "component/get": z.object({ nodeId: z.string().min(1).max(1000) }).strict(),
  "usage/map": z.object({ vendor: vendor.optional() }).strict().optional(),
  "structure/get": z.object({ vendor: vendor.optional() }).strict().optional(),
  "structure/layout": z.strictObject({
    nodes: z
      .record(LayoutKey, Place.nullable())
      .refine((nodes) => Object.keys(nodes).length <= 10_000, "too many nodes"),
  }),
  "trends/get": z
    .strictObject({
      vendor: vendor.optional(),
      weeks: z.number().int().min(1).max(MAX_WEEKS).optional(),
    })
    .optional(),
  // An id only: a name could be read by git as an option or a range.
  "trends/compare": z.strictObject({ vendor, commit: z.string().regex(/^[0-9a-f]{7,64}$/) }),
  "trace/import": z.object({ vendor: vendor.optional() }).strict().optional(),
  "live/list": z
    .strictObject({
      cursor: z.string().optional(),
      waitMs: z.number().int().min(0).max(MAX_WAIT_MS).optional(),
    })
    .optional(),
  "live/crews": none,
  "live/limits": z.strictObject({ vendor: z.string() }),
  "live/events": z
    .object({
      ...sessionRef,
      cursor: z.string().max(100).optional(),
      waitMs: count(MAX_WAIT_MS).optional(),
      texts: z.boolean().optional(),
      past: z.boolean().optional(),
    })
    .strict(),
  "tests/get": z
    .object({ batches: z.number().int().positive().max(1000).optional() })
    .strict()
    .optional(),
  "rules/get": z
    .object({
      batches: z.number().int().positive().max(1000).optional(),
      threshold: z.number().min(0).max(1).optional(),
    })
    .strict()
    .optional(),
  "runs/plan": z.strictObject(runParams),
  "runs/start": z.strictObject({ ...runParams, id: previewId }),
  "runs/state": none,
  "runs/cancel": z.strictObject({ batchId: z.string().min(1).max(100) }),
  "create/plan": z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.enum(NEW_FILE_KINDS),
      name: z.string().min(1).max(1000),
      fields: z.partialRecord(editField, editValue).optional(),
      text: editText.optional(),
      ...newFor,
    }),
    z.strictObject({
      kind: z.literal("hook"),
      event: runText,
      matcher: runText.optional(),
      command: runText,
      ...newFor,
    }),
    z.strictObject({
      kind: z.literal("mcpServer"),
      name: runText,
      server: z.strictObject({
        command: runText.optional(),
        variables: z.array(z.string().max(10_000)).max(1000).optional(),
        url: runText.optional(),
        bearer: z.string().max(1000).optional(),
      }),
      ...newFor,
    }),
  ]),
  "workspace/used": none,
  "describe/directories": none,
  "describe/plan": z.strictObject({ dirs: harnessDirs }),
  "transfer/plan": z.strictObject({
    id: nodeId,
    to: vendor,
    description: z.string().max(100_000).optional(),
  }),
  "handoff/plan": z.strictObject({
    from: nodeId,
    to: z.string().max(1000),
    vendors: z.array(vendor).max(100).optional(),
    task: z.string().max(10_000).optional(),
    before: z.string().max(1000).nullable().optional(),
    remove: z.literal(true).optional(),
  }),
  "init/plan": initParams,
  "edit/preview": z.union([
    z.strictObject({ ops: editOps }),
    z.strictObject({ init: initParams }),
    z.strictObject({ limit: limitParams }),
  ]),
  "edit/apply": z.union([
    z.strictObject({ ops: editOps, id: previewId, insist: z.boolean().optional() }),
    z.strictObject({ init: initParams, id: previewId, insist: z.boolean().optional() }),
    z.strictObject({ limit: limitParams, id: previewId, insist: z.boolean().optional() }),
  ]),
};

type Handler = (service: HarnessService, params: never, context: CallContext) => Promise<unknown>;

const HANDLERS: Record<Method, Handler> = {
  initialize: (s) => s.initialize(),
  "workspace/reload": (s) => s.reload(),
  "workspace/layers": (s, p) => s.layers(p),
  "workspace/ir": (s, p) => s.ir(p),
  "workspace/overview": (s) => s.overview(),
  "findings/list": (s) => s.findings(),
  "context/list": (s) => s.contextList(),
  "context/get": (s, p) => s.context(p),
  "coverage/get": (s, p) => s.coverage(p),
  "drift/get": (s) => s.drift(),
  "sessions/list": (s, p) => s.sessionList(p),
  "sessions/get": (s, p) => s.session(p),
  "sessions/label": (s, p) => s.label(p),
  "sessions/events": (s, p) => s.events(p),
  "sessions/marks": (s, p) => s.marks(p),
  "sessions/hints": (s, p) => s.hints(p),
  "component/get": (s, p) => s.component(p),
  "usage/map": (s, p) => s.usageMap(p),
  "structure/get": (s, p) => s.structure(p),
  "structure/layout": (s, p) => s.saveLayout(p),
  "trends/get": (s, p) => s.trends(p),
  "trends/compare": (s, p) => s.trendsCompare(p),
  "live/list": (s, p, c) => s.liveList(p, c.signal),
  "live/crews": (s) => s.liveCrews(),
  "live/limits": (s, p) => s.liveLimits(p),
  "live/events": (s, p, c) => s.liveEvents(p, c.signal),
  "tests/get": (s, p) => s.tests(p),
  "rules/get": (s, p) => s.rules(p),
  "runs/plan": (s, p) => s.runPlan(p),
  "runs/start": (s, p) => s.runStart(p),
  "runs/state": (s) => s.runState(),
  "runs/cancel": (s, p) => s.runCancel(p),
  "create/plan": (s, p) => s.createPlan(p),
  "workspace/used": (s) => s.usedVendors(),
  "describe/directories": (s) => s.harnessDirectories(),
  "describe/plan": (s, p) => s.describePlan(p),
  "transfer/plan": (s, p) => s.transferPlan(p),
  "handoff/plan": (s, p) => s.handOffPlan(p),
  "init/plan": (s, p) => s.initPlan(p),
  "edit/preview": (s, p) => s.editPreview(p),
  "edit/apply": (s, p) => s.editApply(p),
  "trace/import": (s, p, c) =>
    s.importTraces(p, {
      signal: c.signal,
      progress: (progress) => c.notify("trace/progress", progress),
    }),
};

export const METHODS = Object.keys(HANDLERS) as Method[];

const isMethod = (method: string): method is Method => Object.hasOwn(HANDLERS, method);

/** Maps any error of a call to a JSON-RPC error. Messages of unexpected errors are kept: the client is local. */
export function toRpcError(error: unknown): RpcError {
  if (error instanceof RpcError) return error;
  if (error instanceof UsageError || error instanceof ConfigError)
    return new RpcError(ErrorCodes.ConfigError, error.message);
  if (error instanceof z.ZodError)
    return new RpcError(ErrorCodes.InvalidParams, "invalid params", z.treeifyError(error));
  if (error instanceof Error && error.name === "AbortError")
    return new RpcError(ErrorCodes.Cancelled, "request cancelled");
  return new RpcError(
    ErrorCodes.InternalError,
    error instanceof Error ? error.message : "internal error",
  );
}

/** Validates the params and calls the method. Throws `RpcError`. */
export async function dispatch(
  service: HarnessService,
  method: string,
  params: unknown,
  context: CallContext,
): Promise<unknown> {
  if (!isMethod(method)) throw new RpcError(ErrorCodes.MethodNotFound, `no method ${method}`);
  try {
    const parsed = PARAMS[method].parse(params ?? undefined);
    return await HANDLERS[method](service, parsed as never, context);
  } catch (error) {
    throw toRpcError(error);
  }
}

// ---------- JSON-RPC 2.0 messages, for HTTP and WebSocket ----------

export type Id = string | number | null;

interface Response {
  jsonrpc: "2.0";
  id: Id;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const MAX_BATCH = 50;

const failure = (id: Id, error: RpcError): Response => ({
  jsonrpc: "2.0",
  id,
  error: {
    code: error.code,
    message: error.message,
    ...(error.data !== undefined ? { data: error.data } : {}),
  },
});

const validId = (id: unknown): id is Id =>
  id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id));

/** One client connection: makes the context of each call and cancels calls by id. */
export interface RpcPeer {
  context(id: Id): CallContext;
  /** `$/cancelRequest` (LSP): abort the call with this id. */
  cancel?(id: Id): void;
}

async function handleOne(
  service: HarnessService,
  message: unknown,
  peer: RpcPeer,
): Promise<Response | null> {
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return failure(null, new RpcError(ErrorCodes.InvalidRequest, "invalid request"));
  }
  const m = message as Record<string, unknown>;
  const hasId = "id" in m;
  const id = hasId && validId(m.id) ? m.id : null;
  if (
    m.jsonrpc !== "2.0" ||
    typeof m.method !== "string" ||
    (hasId && !validId(m.id)) ||
    (m.params !== undefined && (typeof m.params !== "object" || m.params === null))
  ) {
    return failure(id, new RpcError(ErrorCodes.InvalidRequest, "invalid request"));
  }
  if (m.method === "$/cancelRequest" && !hasId) {
    const target = (m.params as { id?: unknown } | undefined)?.id;
    if (validId(target)) peer.cancel?.(target);
    return null;
  }
  // Positional params are not used by any method.
  if (Array.isArray(m.params)) {
    return hasId
      ? failure(id, new RpcError(ErrorCodes.InvalidParams, "params must be an object"))
      : null;
  }
  try {
    const result = await dispatch(service, m.method, m.params, peer.context(id));
    return hasId ? { jsonrpc: "2.0", id, result: result ?? null } : null;
  } catch (error) {
    return hasId ? failure(id, toRpcError(error)) : null;
  }
}

/**
 * Handles one JSON-RPC payload (a request, a notification or a batch) and
 * returns the response payload, or `null` when nothing is to be sent back.
 */
export async function handlePayload(
  service: HarnessService,
  text: string,
  peer: RpcPeer,
): Promise<Response | Response[] | null> {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return failure(null, new RpcError(ErrorCodes.ParseError, "parse error"));
  }
  if (!Array.isArray(payload)) return handleOne(service, payload, peer);
  if (payload.length === 0)
    return failure(null, new RpcError(ErrorCodes.InvalidRequest, "empty batch"));
  if (payload.length > MAX_BATCH)
    return failure(null, new RpcError(ErrorCodes.InvalidRequest, `batch over ${MAX_BATCH}`));
  const responses = (
    await Promise.all(payload.map((message) => handleOne(service, message, peer)))
  ).filter((r): r is Response => r !== null);
  return responses.length > 0 ? responses : null;
}
