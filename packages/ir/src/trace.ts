import { z } from "zod";

/**
 * Common trace event schema. Vendor session logs and scenario runs are both
 * normalised into these events. Attribute names follow the OpenTelemetry GenAI
 * semantic conventions where one exists; OTLP export lives in the engine.
 *
 * Bodies of prompts and tool results are deliberately absent: events carry
 * sizes and digests only.
 */
const base = {
  /** ISO 8601 timestamp. */
  ts: z.string().min(1),
  sessionId: z.string().min(1),
  turn: z.number().int().nonnegative().optional(),
  /** Path from the root agent to the agent that emitted the event. */
  agentPath: z.array(z.string()),
  vendor: z.string().min(1),
  origin: z.enum(["observed", "computed"]),
  /** Ids of IR nodes this event refers to. Unresolved events keep an empty list. */
  refs: z.array(z.string()),
  /** Where the event came from in the vendor log. Raw logs are referenced, never copied. */
  source: z.object({ file: z.string(), line: z.number().int().positive() }).optional(),
};

/** Id that pairs a tool call with its result and with the events it caused. */
const callId = z.string().optional();

const tokens = z.number().int().nonnegative();

export const TraceEvent = z.discriminatedUnion("type", [
  z.object({
    ...base,
    type: z.literal("session.start"),
    vendorVersion: z.string().optional(),
    model: z.string().optional(),
    cwd: z.string().optional(),
    gitBranch: z.string().optional(),
    from: z.enum(["log", "run"]),
  }),
  z.object({ ...base, type: z.literal("session.end") }),
  z.object({
    ...base,
    type: z.literal("instruction.loaded"),
    reason: z.enum(["session-start", "lazy-path", "other"]),
    /** Path of the loaded file as the vendor logged it. */
    file: z.string().optional(),
    tokens: tokens.optional(),
  }),
  z.object({
    ...base,
    type: z.literal("prompt.submitted"),
    tokens: tokens.optional(),
    /** UTF-8 size of the prompt; the text itself is not kept. */
    bytes: z.number().int().nonnegative().optional(),
    scenario: z.string().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("model.call"),
    model: z.string(),
    inputTokens: tokens,
    outputTokens: tokens,
    /** Input tokens read from the prompt cache. */
    cachedTokens: tokens.optional(),
    /** Input tokens written to the prompt cache. */
    cacheWriteTokens: tokens.optional(),
    durationMs: z.number().nonnegative().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("tool.call"),
    callId: z.string(),
    tool: z.string(),
    /** SHA-256 of the tool input; the input itself is not kept. */
    inputDigest: z.string().optional(),
    /** Files the call reads or writes, as logged. */
    paths: z.array(z.string()).optional(),
  }),
  z.object({
    ...base,
    type: z.literal("tool.result"),
    callId: z.string(),
    tool: z.string(),
    status: z.enum(["ok", "error", "denied"]),
    resultTokens: tokens.optional(),
    /** UTF-8 size of the result; the result itself is not kept. */
    resultBytes: z.number().int().nonnegative().optional(),
    durationMs: z.number().nonnegative().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("skill.invoked"),
    skill: z.string(),
    /** The model called the skill tool, or the user typed a command. */
    by: z.enum(["model", "user"]).optional(),
    callId,
  }),
  z.object({
    ...base,
    type: z.literal("agent.spawned"),
    agent: z.string(),
    /** Vendor id of this subagent run; its own events carry it in `agentPath`. */
    agentId: z.string().optional(),
    callId,
  }),
  z.object({
    ...base,
    type: z.literal("agent.returned"),
    agent: z.string(),
    agentId: z.string().optional(),
    callId,
    returnedTokens: tokens.optional(),
    /** Tokens the subagent spent, when the vendor reports them. */
    totalTokens: tokens.optional(),
    durationMs: z.number().nonnegative().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("hook.fired"),
    rawEvent: z.string(),
    /** Vendor name of the hook run, e.g. `PreToolUse:Bash`. */
    hookName: z.string().optional(),
    /** Handler command, as configured; used to bind the event to a hook node. */
    command: z.string().optional(),
    decision: z.enum(["allow", "block", "modify", "none"]),
    exitCode: z.number().int().optional(),
    durationMs: z.number().nonnegative().optional(),
    callId,
  }),
  z.object({
    ...base,
    type: z.literal("mcp.call"),
    server: z.string(),
    tool: z.string(),
    resultTokens: tokens.optional(),
    callId,
  }),
  z.object({
    ...base,
    type: z.literal("context.compacted"),
    tokensBefore: tokens,
    tokensAfter: tokens.optional(),
    trigger: z.enum(["auto", "manual"]).optional(),
  }),
  z.object({
    ...base,
    type: z.literal("permission.requested"),
    tool: z.string(),
    decision: z.enum(["allow", "deny", "ask"]),
  }),
  z.object({
    ...base,
    type: z.literal("error"),
    errorType: z.string(),
    message: z.string(),
  }),
]);
export type TraceEvent = z.infer<typeof TraceEvent>;
export type TraceEventType = TraceEvent["type"];
