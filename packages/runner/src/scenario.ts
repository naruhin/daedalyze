import { z } from "zod";
import { MOCK_NAME, MockServer, normalizeMock } from "./mocks.ts";

/**
 * Scenario format. Grader types and their options follow the native evals of
 * Claude Code plugins (`regex`, `tool_used`, `tool_order`, `file_exists`,
 * `llm`), so cases convert both ways; the other types read Daedalyze's own
 * trace events. A scenario file may use the short forms of the spec
 * (`skill_invoked: security-checklist`), normalised by `normalizeScenario`.
 */

/**
 * What a `regex` or `llm` grader looks at: the values of the native evals
 * (`files` is the list of paths of created files), `changed_files`, the
 * contents of the files the run created or changed, and `result`, the final
 * reply together with those files.
 */
export const Target = z.union([
  z.enum(["last_message", "trace", "files", "changed_files", "result"]),
  z.strictObject({ source: z.literal("file"), path: z.string().min(1) }),
]);
export type Target = z.infer<typeof Target>;

/** A tool, optionally with a regex over its JSON-encoded input. */
export const ToolRef = z.union([
  z.string().min(1),
  z.strictObject({ tool: z.string().min(1), input_match: z.string().min(1).optional() }),
]);
export type ToolRef = z.infer<typeof ToolRef>;

const common = {
  /** Shown in reports; defaults to the type and its main option. */
  name: z.string().min(1).optional(),
  /** Relative weight in the score of a run. */
  weight: z.number().positive().default(1),
};

const RegexGrader = z.strictObject({
  ...common,
  type: z.literal("regex"),
  pattern: z.string().min(1),
  flags: z
    .string()
    .regex(/^[imsu]*$/, "flags may only contain i, m, s, u")
    .optional(),
  match: z
    .union([z.enum(["contains", "not_contains"]), z.string().regex(/^count:\d+$/)])
    .default("contains"),
  target: Target.default("last_message"),
});

const ToolUsedGrader = z.strictObject({
  ...common,
  type: z.literal("tool_used"),
  tool: z.string().min(1),
  input_match: z.string().min(1).optional(),
  min: z.number().int().nonnegative().default(1),
  max: z.number().int().nonnegative().optional(),
});

const ToolOrderGrader = z.strictObject({
  ...common,
  type: z.literal("tool_order"),
  before: ToolRef,
  after: ToolRef,
});

const FileExistsGrader = z.strictObject({
  ...common,
  type: z.literal("file_exists"),
  path: z.string().min(1),
  exists: z.boolean().default(true),
});

const LlmGrader = z.strictObject({
  ...common,
  type: z.literal("llm"),
  criteria: z.string().min(1),
  focus: Target.default("last_message"),
});

const SkillGrader = z.strictObject({
  ...common,
  type: z.literal("skill_invoked"),
  skill: z.string().min(1),
});

const AgentGrader = z.strictObject({
  ...common,
  type: z.literal("agent_spawned"),
  agent: z.string().min(1),
});

const HookGrader = z.strictObject({
  ...common,
  type: z.literal("hook_fired"),
  /** Event (`PreToolUse`), hook name, or `Event:matcher`. */
  hook: z.string().min(1),
});

const InstructionGrader = z.strictObject({
  ...common,
  type: z.literal("instruction_loaded"),
  /** Glob over the path of the loaded file, relative to the repository. */
  file: z.string().min(1),
});

const BudgetGrader = z
  .strictObject({
    ...common,
    type: z.literal("budget"),
    max_peak_context: z.number().int().positive().optional(),
    max_cost_usd: z.number().positive().optional(),
    max_turns: z.number().int().positive().optional(),
    max_tool_calls: z.number().int().nonnegative().optional(),
  })
  .refine(
    (g) =>
      g.max_peak_context !== undefined ||
      g.max_cost_usd !== undefined ||
      g.max_turns !== undefined ||
      g.max_tool_calls !== undefined,
    "budget needs at least one of max_peak_context, max_cost_usd, max_turns, max_tool_calls",
  );

const RuleGrader = z.strictObject({
  ...common,
  type: z.literal("rule"),
  /** Id or name of a rule of the harness; its check lives in `.daedalyze/rules/`. */
  rule: z.string().min(1),
});

export type Grader =
  | z.infer<typeof RegexGrader>
  | z.infer<typeof ToolUsedGrader>
  | z.infer<typeof ToolOrderGrader>
  | z.infer<typeof FileExistsGrader>
  | z.infer<typeof LlmGrader>
  | z.infer<typeof SkillGrader>
  | z.infer<typeof AgentGrader>
  | z.infer<typeof HookGrader>
  | z.infer<typeof InstructionGrader>
  | z.infer<typeof BudgetGrader>
  | z.infer<typeof RuleGrader>
  | { type: "not"; name?: string; weight: number; grader: Grader };

export const Grader: z.ZodType<Grader> = z.lazy(() =>
  z.discriminatedUnion("type", [
    RegexGrader,
    ToolUsedGrader,
    ToolOrderGrader,
    FileExistsGrader,
    LlmGrader,
    SkillGrader,
    AgentGrader,
    HookGrader,
    InstructionGrader,
    BudgetGrader,
    RuleGrader,
    z.strictObject({ ...common, type: z.literal("not"), grader: Grader }),
  ]),
) as z.ZodType<Grader>;

export const GRADER_TYPES = [
  "regex",
  "tool_used",
  "tool_order",
  "file_exists",
  "llm",
  "skill_invoked",
  "agent_spawned",
  "hook_fired",
  "instruction_loaded",
  "budget",
  "rule",
  "not",
] as const;

/** Identifies what an `llm` grader asks, to judge it once per run however often it appears. */
export const judgeKey = (g: { criteria: string; focus: Target }): string =>
  JSON.stringify([g.criteria, g.focus]);

/** Graders that call a model. */
export const MODEL_GRADERS: ReadonlySet<string> = new Set(["llm"]);

export const Scenario = z.strictObject({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]*$/i, "letters, digits, '.', '_' and '-', starting alphanumeric"),
  description: z.string().optional(),
  tags: z.array(z.string().min(1)).default([]),
  prompt: z.string().min(1),
  /** Directory copied over the repository copy before the run, relative to the repository. */
  fixture: z.string().min(1).optional(),
  /** Vendors to run on; default every vendor configured in the repository. */
  vendors: z.array(z.string().min(1)).min(1).optional(),
  runs: z.number().int().min(1).max(50).default(3),
  model: z.string().min(1).optional(),
  max_turns: z.number().int().min(1).max(200).default(10),
  timeout_seconds: z.number().int().min(1).max(3600).default(300),
  /** Stops the scenario once its runs together cost this much. */
  max_cost_usd: z.number().positive().optional(),
  allowed_tools: z.array(z.string().min(1)).default([]),
  disallowed_tools: z.array(z.string().min(1)).default([]),
  env: z
    .record(z.string(), z.string())
    .refine(
      (env) => Object.keys(env).every((key) => /^EVAL_[A-Z0-9_]*$/.test(key)),
      "env keys must match EVAL_[A-Z0-9_]*",
    )
    .default({}),
  /** MCP mocks of this scenario by server name; they replace the repository's mocks. */
  mocks: z.record(z.string().regex(MOCK_NAME, "an MCP server name"), MockServer).default({}),
  graders: z
    .array(Grader, {
      error: (issue) =>
        issue.input === undefined ? "a scenario needs at least one grader (expect)" : undefined,
    })
    .min(1, "a scenario needs at least one grader (expect)"),
});
export type Scenario = z.infer<typeof Scenario>;

// ---------- short forms ----------

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Short key → the canonical type and the option a plain string value fills. */
const SHORT: Record<string, { type: string; option: string }> = {
  tool_used: { type: "tool_used", option: "tool" },
  tool_order: { type: "tool_order", option: "" },
  regex: { type: "regex", option: "pattern" },
  file_exists: { type: "file_exists", option: "path" },
  llm: { type: "llm", option: "criteria" },
  judge: { type: "llm", option: "criteria" },
  skill_invoked: { type: "skill_invoked", option: "skill" },
  agent_spawned: { type: "agent_spawned", option: "agent" },
  hook_fired: { type: "hook_fired", option: "hook" },
  instruction_loaded: { type: "instruction_loaded", option: "file" },
  budget: { type: "budget", option: "" },
  rule: { type: "rule", option: "rule" },
};

/**
 * One `expect` entry in canonical form. Accepts the canonical object
 * (`{ type: tool_used, tool: Bash }`) and the short forms
 * (`{ skill_invoked: name }`, `{ tool_used: { tool, min } }`,
 * `{ not: <entry> }`); `weight` and `name` may sit beside a short key.
 */
export function normalizeGrader(entry: unknown): unknown {
  if (!isObj(entry) || "type" in entry) {
    if (isObj(entry) && entry.type === "not")
      return { ...entry, grader: normalizeGrader(entry.grader) };
    return entry;
  }
  const { weight, name, ...rest } = entry;
  const keys = Object.keys(rest);
  const extra = {
    ...(weight !== undefined ? { weight } : {}),
    ...(name !== undefined ? { name } : {}),
  };
  if (keys.length !== 1) return entry;
  const key = keys[0] as string;
  const value = rest[key];
  if (key === "not") return { type: "not", ...extra, grader: normalizeGrader(value) };
  const short = SHORT[key];
  // An unknown key becomes the type, so the error names it.
  if (!short) return { type: key, ...extra };
  if (isObj(value)) return { type: short.type, ...value, ...extra };
  if (short.option && value !== undefined)
    return { type: short.type, [short.option]: value, ...extra };
  return entry;
}

/**
 * A scenario file in canonical form: `expect` (the spec's name) or `graders`
 * (the native evals' name) become `graders`, each normalised; `name`
 * defaults to `fallbackName` (the file name).
 */
export function normalizeScenario(data: unknown, fallbackName: string): unknown {
  if (!isObj(data)) return data;
  const { expect, graders, limits, allow_tools, deny_tools, mocks, ...rest } = data;
  const list = graders ?? expect;
  // The spec's first draft grouped limits and named the tool lists differently.
  const fromLimits = isObj(limits)
    ? Object.fromEntries(
        Object.entries(limits).map(([k, v]) => [k === "timeout_s" ? "timeout_seconds" : k, v]),
      )
    : limits === undefined
      ? {}
      : { limits };
  return {
    name: fallbackName,
    ...fromLimits,
    ...(allow_tools !== undefined ? { allowed_tools: allow_tools } : {}),
    ...(deny_tools !== undefined ? { disallowed_tools: deny_tools } : {}),
    ...rest,
    ...(mocks !== undefined
      ? {
          mocks: isObj(mocks)
            ? Object.fromEntries(Object.entries(mocks).map(([k, v]) => [k, normalizeMock(v)]))
            : mocks,
        }
      : {}),
    ...(list !== undefined
      ? { graders: Array.isArray(list) ? list.map(normalizeGrader) : list }
      : {}),
  };
}

/** A short label of a grader for reports: `skill_invoked security-checklist`. */
export function graderLabel(g: Grader): string {
  if (g.name) return g.name;
  const ref = (r: ToolRef) => (typeof r === "string" ? r : r.tool);
  switch (g.type) {
    case "regex":
      return `regex /${g.pattern}/${g.flags ?? ""}`;
    case "tool_used":
      return `tool_used ${g.tool}${g.input_match ? ` ~ ${g.input_match}` : ""}`;
    case "tool_order":
      return `tool_order ${ref(g.before)} before ${ref(g.after)}`;
    case "file_exists":
      return `file_exists ${g.path}${g.exists ? "" : " (absent)"}`;
    case "llm":
      return `llm ${g.criteria.split("\n")[0]?.slice(0, 60) ?? ""}`;
    case "skill_invoked":
      return `skill_invoked ${g.skill}`;
    case "agent_spawned":
      return `agent_spawned ${g.agent}`;
    case "hook_fired":
      return `hook_fired ${g.hook}`;
    case "instruction_loaded":
      return `instruction_loaded ${g.file}`;
    case "budget":
      return "budget";
    case "rule":
      return `rule ${g.rule}`;
    case "not":
      return `not ${graderLabel(g.grader)}`;
  }
}
