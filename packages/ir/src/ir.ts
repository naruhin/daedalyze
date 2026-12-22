import { z } from "zod";

/**
 * Version of the IR schema. A breaking change bumps the major part and must
 * break adapter conformance tests explicitly.
 */
export const IR_SCHEMA_VERSION = "0.3.0";

export const NodeKind = z.enum([
  "instruction",
  "rule",
  "skill",
  "agent",
  "command",
  "hook",
  "mcpServer",
  "tool",
  "permission",
  "plugin",
  "document",
]);
export type NodeKind = z.infer<typeof NodeKind>;

export const Layer = z.enum(["managed", "user", "project", "local", "plugin"]);
export type Layer = z.infer<typeof Layer>;

/**
 * When a node's content enters an agent's context.
 *
 * - `always`: loaded at session start by the harness itself.
 * - `conditional`: loaded by the harness when a condition holds, e.g. a file
 *   under `scope.paths` is accessed.
 * - `on-invoke`: name and description are listed for selection; the body is
 *   loaded by the harness when the model or the user invokes the node.
 * - `instructed`: the harness never loads it. Content enters the context only
 *   if the model follows an instruction to read the file (e.g. "Always read
 *   `docs/x.md`"). Unlike `on-invoke`, nothing about the node is listed for
 *   the model and loading is a plain file read, so whether it happens depends
 *   on the model obeying the instruction. The instructing nodes point at it
 *   with `references` edges.
 * - `never`: not part of the model context (hooks, permissions).
 */
export const LoadMode = z.enum(["always", "conditional", "on-invoke", "instructed", "never"]);
export type LoadMode = z.infer<typeof LoadMode>;

/** Where a fact comes from: seen in a trace, derived from vendor rules, or not known. */
export const Origin = z.enum(["observed", "computed", "unknown"]);
export type Origin = z.infer<typeof Origin>;

export const SourceRef = z.object({
  /** Repo-relative POSIX path. */
  file: z.string().min(1),
  /** 1-based inclusive line range. */
  range: z.tuple([z.number().int().min(1), z.number().int().min(1)]),
});
export type SourceRef = z.infer<typeof SourceRef>;

export const TokenCount = z.object({
  count: z.number().int().nonnegative(),
  method: z.enum(["api", "local"]),
});
export type TokenCount = z.infer<typeof TokenCount>;

const base = {
  /** Stable id: `vendor:kind:layer:name`. */
  id: z.string().min(1),
  name: z.string().min(1),
  vendor: z.string().min(1),
  layer: Layer,
  source: SourceRef,
  tokens: TokenCount.optional(),
  load: LoadMode,
  /**
   * Repo-relative globs. With `load: "conditional"` the node enters the
   * context when a file matching one of them is accessed: a path-scoped
   * instruction, or a skill of a nested directory that the harness discovers
   * once a file there is touched.
   */
  scope: z.object({ paths: z.array(z.string()) }).optional(),
  /** Vendor fields exactly as read, never rewritten. */
  raw: z.unknown(),
  /** Typed adapter extensions that do not fit the common fields. */
  ext: z.record(z.string(), z.unknown()).optional(),
};

export const InstructionNode = z.object({
  ...base,
  kind: z.literal("instruction"),
});

export const RuleNode = z.object({
  ...base,
  kind: z.literal("rule"),
  text: z.string(),
});

export const SkillNode = z.object({
  ...base,
  kind: z.literal("skill"),
  description: z.string().optional(),
  /** Phrases that should make the model pick this skill. */
  triggers: z.array(z.string()).optional(),
});

export const AgentNode = z.object({
  ...base,
  kind: z.literal("agent"),
  description: z.string().optional(),
  tools: z.array(z.string()).optional(),
  model: z.string().optional(),
  /** Lifecycle status, when the harness declares one. */
  status: z.enum(["active", "proposed", "deprecated"]).optional(),
});

export const CommandNode = z.object({
  ...base,
  kind: z.literal("command"),
  description: z.string().optional(),
});

export const HookEvent = z.enum([
  "session-start",
  "session-end",
  "prompt-submit",
  "pre-tool-use",
  "post-tool-use",
  "subagent-start",
  "subagent-stop",
  "stop",
  "pre-compact",
  "notification",
  "other",
]);
export type HookEvent = z.infer<typeof HookEvent>;

export const HookHandler = z.discriminatedUnion("type", [
  z.object({ type: z.literal("command"), command: z.string() }),
  /** In-process code, e.g. an OpenCode plugin. Cannot be analysed statically. */
  z.object({ type: z.literal("code"), file: z.string() }),
  z.object({ type: z.literal("opaque") }),
]);
export type HookHandler = z.infer<typeof HookHandler>;

export const HookNode = z.object({
  ...base,
  kind: z.literal("hook"),
  event: HookEvent,
  rawEvent: z.string(),
  matcher: z.string().optional(),
  handler: HookHandler,
});

export const McpServerNode = z.object({
  ...base,
  kind: z.literal("mcpServer"),
  transport: z.enum(["stdio", "http", "sse", "unknown"]),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().optional(),
});

export const ToolNode = z.object({
  ...base,
  kind: z.literal("tool"),
  /** Id of the MCP server node, absent for built-in tools. */
  server: z.string().optional(),
});

export const PermissionNode = z.object({
  ...base,
  kind: z.literal("permission"),
  effect: z.enum(["allow", "deny", "ask"]),
  pattern: z.string(),
});

export const PluginNode = z.object({
  ...base,
  kind: z.literal("plugin"),
  version: z.string().optional(),
});

/** A knowledge, context or reference file that other nodes point at. */
export const DocumentNode = z.object({
  ...base,
  kind: z.literal("document"),
  /** Adapter-defined subtype, e.g. `context`, `reference`, `knowledge`. */
  docKind: z.string().min(1).optional(),
});

export const IRNode = z.discriminatedUnion("kind", [
  InstructionNode,
  RuleNode,
  SkillNode,
  AgentNode,
  CommandNode,
  HookNode,
  McpServerNode,
  ToolNode,
  PermissionNode,
  PluginNode,
  DocumentNode,
]);
export type IRNode = z.infer<typeof IRNode>;
export type InstructionNode = z.infer<typeof InstructionNode>;
export type RuleNode = z.infer<typeof RuleNode>;
export type SkillNode = z.infer<typeof SkillNode>;
export type AgentNode = z.infer<typeof AgentNode>;
export type CommandNode = z.infer<typeof CommandNode>;
export type HookNode = z.infer<typeof HookNode>;
export type McpServerNode = z.infer<typeof McpServerNode>;
export type ToolNode = z.infer<typeof ToolNode>;
export type PermissionNode = z.infer<typeof PermissionNode>;
export type PluginNode = z.infer<typeof PluginNode>;
export type DocumentNode = z.infer<typeof DocumentNode>;

export const EdgeType = z.enum([
  "contains",
  "canDelegate",
  "canUse",
  "canInvoke",
  "matches",
  "scopedTo",
  "overrides",
  /** The source node points at the file of the target node (a path or link in its text or fields). */
  "references",
]);
export type EdgeType = z.infer<typeof EdgeType>;

export const Edge = z.object({
  type: EdgeType,
  from: z.string().min(1),
  to: z.string().min(1),
});
export type Edge = z.infer<typeof Edge>;

export const HarnessIR = z.object({
  schemaVersion: z.literal(IR_SCHEMA_VERSION),
  /** Vendors present in this IR. Several vendors in one repo share one IR. */
  vendors: z.array(z.string().min(1)),
  nodes: z.array(IRNode),
  edges: z.array(Edge),
});
export type HarnessIR = z.infer<typeof HarnessIR>;
