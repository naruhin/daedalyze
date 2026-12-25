import type { HarnessIR, IRNode, TraceEvent } from "@daedalyze/ir";
import picomatch from "picomatch";
import { unifiedDiff } from "./diff.ts";
import { type Grader, graderLabel, judgeKey, type Target, type ToolRef } from "./scenario.ts";

/**
 * Deterministic graders over the evidence of one run. The semantics of
 * `regex`, `tool_used`, `tool_order` and `file_exists` follow the native
 * plugin evals of Claude Code.
 *
 * A grader returns `unknown` when the evidence it needs is absent instead of
 * guessing: imported session logs keep no tool inputs, no reply text and no
 * workspace, so `input_match`, `regex` and `file_exists` usually cannot be
 * decided on them. An `unknown` grader does not count toward the score.
 */

/**
 * Shell tools whose reads are logged as paths. Claude Code applies path-scoped
 * instructions when a file tool opens a file, not when a command prints it.
 */
const SHELL: ReadonlySet<string> = new Set(["Bash", "PowerShell"]);

export type Verdict = "pass" | "fail" | "unknown";

export interface GraderResult {
  label: string;
  type: Grader["type"];
  weight: number;
  verdict: Verdict;
  /** Why, in a few words: counts, the first matching event, the missing evidence. */
  detail: string;
  /** The verdict follows from vendor load rules, not from an observed event. */
  computed?: boolean;
  /**
   * Set when the grader only asks whether a component was used (a skill, agent,
   * hook, instruction file or MCP server): its ids, and whether it was. Without the component the answer is known
   * beforehand, so a comparison leaves the grader out.
   */
  use?: { ids: string[]; used: boolean };
}

export interface RunEvidence {
  /** Events of the run, with `refs` bound to the IR where possible; subagents included. */
  events: readonly TraceEvent[];
  /** Harness of the run; used for instructions loaded without a log event. */
  ir?: HarnessIR;
  /** Repository root; logged absolute paths under it are compared repo-relative. */
  root?: string;
  /** Tool inputs by call id. Only own runs have them, and they are never stored. */
  toolInputs?: ReadonlyMap<string, unknown>;
  /** Final reply text of the main agent. */
  lastMessage?: string;
  /** The session as JSON, one message per line, as the native `trace` target. */
  transcript?: string;
  /** Repo-relative paths of files created during the run. */
  createdFiles?: readonly string[];
  /** Files created or changed during the run, with their text after it; for `changed_files`. */
  changedFiles?: readonly ChangedFile[];
  /** Contents of a repo-relative file in the workspace after the run, or null. */
  readFile?: (path: string) => string | null;
  /** Cost of the run in USD, when the driver reports it. */
  costUsd?: number;
  /** The check bound to a rule, from `.daedalyze/rules/`; by check name or rule id. */
  ruleCheck?: (rule: string) => BoundCheck | undefined;
  /** Verdicts of the judge on `llm` graders, by `judgeKey`; see `judgeRun`. */
  judgements?: ReadonlyMap<string, GraderOutcome>;
  /** Node ids taken out of the run's copy of the repository, for ablation. */
  removed?: ReadonlySet<string>;
}

export interface ChangedFile {
  path: string;
  text: string;
  /** The text before the run; absent for a new file, and where it is not known. */
  before?: string;
}

/** A rule check: `check` counts only in runs where `applies` (if given) passes. */
export interface BoundCheck {
  check: Grader;
  applies?: Grader;
}

// ---------- tools ----------

/**
 * A tool reference: a name, a name with an argument pattern (`Bash(npm test *)`,
 * `*` is any text; a trailing ` *` also takes the bare command), or `{ tool, input_match }`. An argument pattern is matched
 * against the `command` field of the input, or the whole JSON input.
 */
interface ToolMatcher {
  tool: string;
  /** Null: every call to the tool matches. */
  input: ((input: unknown) => boolean) | null;
}

const escapeRegex = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

export function toolMatcher(ref: ToolRef): ToolMatcher {
  if (typeof ref !== "string") {
    if (ref.input_match === undefined) return { tool: ref.tool, input: null };
    const re = new RegExp(ref.input_match);
    return { tool: ref.tool, input: (input) => re.test(JSON.stringify(input) ?? "") };
  }
  const m = /^([^()\s]+)\((.*)\)$/s.exec(ref);
  if (!m) return { tool: ref, input: null };
  const [, tool, pattern] = m as unknown as [string, string, string];
  if (pattern === "*" || pattern === "") return { tool, input: null };
  // A trailing ` *` also matches the bare command: `npm test *` takes `npm test`.
  const bare = pattern.endsWith(" *") ? pattern.slice(0, -2) : undefined;
  const body = (bare ?? pattern).split("*").map(escapeRegex).join(".*");
  const re = new RegExp(`^${body}${bare !== undefined ? "(?: .*)?" : ""}$`, "s");
  return {
    tool,
    input: (input) => {
      const command =
        input && typeof input === "object" && "command" in input
          ? (input as { command: unknown }).command
          : undefined;
      return re.test(typeof command === "string" ? command : (JSON.stringify(input) ?? ""));
    },
  };
}

type ToolCall = Extract<TraceEvent, { type: "tool.call" }>;

/** `yes`: matches; `no`: does not; `maybe`: right tool, input not known. */
function callMatches(
  call: ToolCall,
  m: ToolMatcher,
  inputs: RunEvidence["toolInputs"],
): "yes" | "no" | "maybe" {
  if (call.tool !== m.tool) return "no";
  if (!m.input) return "yes";
  if (!inputs?.has(call.callId)) return "maybe";
  return m.input(inputs.get(call.callId)) ? "yes" : "no";
}

/** Events in time order; subagent logs are read after the main log. */
function timeline(events: readonly TraceEvent[]): TraceEvent[] {
  return events
    .map((event, i) => ({ event, i }))
    .sort((a, b) => a.event.ts.localeCompare(b.event.ts) || a.i - b.i)
    .map(({ event }) => event);
}

const plural = (n: number, word: string) =>
  `${n} ${word}${n === 1 ? "" : /(s|x|ch|sh)$/.test(word) ? "es" : "s"}`;

// ---------- components ----------

/** Names match exactly or as the last part of a qualified name (`dir:name`). */
export const sameName = (a: string, b: string): boolean =>
  a === b || a.endsWith(`:${b}`) || b.endsWith(`:${a}`);

const slashes = (path: string) => path.replace(/\\/g, "/");

function repoRelative(path: string, root: string | undefined): string {
  const file = slashes(path);
  if (!root) return file;
  const base = slashes(root).replace(/\/+$/, "");
  const caseless = /^[a-z]:\//i.test(base);
  const under = caseless
    ? file.toLowerCase().startsWith(`${base.toLowerCase()}/`)
    : file.startsWith(`${base}/`);
  return under ? file.slice(base.length + 1) : file;
}

function nodesById(ir: HarnessIR | undefined): Map<string, IRNode> {
  return new Map((ir?.nodes ?? []).map((n) => [n.id, n]));
}

// ---------- graders ----------

/** A verdict before the grader's label and weight are added. */
export type GraderOutcome = Omit<GraderResult, "label" | "type" | "weight">;
type Outcome = GraderOutcome;

function countVerdict(low: number, high: number, min: number, max: number | undefined): Verdict {
  const ok = (n: number) => n >= min && (max === undefined || n <= max);
  if (ok(low) && ok(high)) return "pass";
  // Counts are contiguous: no value in [low, high] passes when both ends miss on the same side.
  if (high < min || (max !== undefined && low > max)) return "fail";
  return "unknown";
}

function toolUsed(g: Extract<Grader, { type: "tool_used" }>, ev: RunEvidence): Outcome {
  const m = toolMatcher(g.input_match ? { tool: g.tool, input_match: g.input_match } : g.tool);
  let yes = 0;
  let maybe = 0;
  for (const e of ev.events) {
    if (e.type !== "tool.call") continue;
    const r = callMatches(e, m, ev.toolInputs);
    if (r === "yes") yes += 1;
    else if (r === "maybe") maybe += 1;
  }
  const range = `${g.min}..${g.max ?? "∞"}`;
  const verdict = countVerdict(yes, yes + maybe, g.min, g.max);
  const detail =
    maybe > 0
      ? `${plural(yes + maybe, "call")} of ${m.tool}, ${maybe} with unknown input; wanted ${range}`
      : `${plural(yes, "matching call")}; wanted ${range}`;
  return { verdict, detail };
}

function toolOrder(g: Extract<Grader, { type: "tool_order" }>, ev: RunEvidence): Outcome {
  const before = toolMatcher(g.before);
  const after = toolMatcher(g.after);
  const calls = timeline(ev.events).filter((e): e is ToolCall => e.type === "tool.call");
  const first = (m: ToolMatcher) => {
    let possible = -1;
    let definite = -1;
    calls.forEach((c, i) => {
      const r = callMatches(c, m, ev.toolInputs);
      if (r !== "no" && possible < 0) possible = i;
      if (r === "yes" && definite < 0) definite = i;
    });
    return { possible, definite };
  };
  const b = first(before);
  const a = first(after);
  const name = (ref: ToolRef) => (typeof ref === "string" ? ref : ref.tool);
  if (b.possible < 0) return { verdict: "fail", detail: `${name(g.before)} was not called` };
  if (a.possible < 0) return { verdict: "fail", detail: `${name(g.after)} was not called` };
  // The first matching call lies between the first possible and the first definite one.
  if (b.definite >= 0 && a.definite >= 0 && b.definite < a.possible) {
    return { verdict: "pass", detail: `call ${b.definite + 1} precedes call ${a.definite + 1}` };
  }
  if (b.definite >= 0 && a.definite >= 0 && a.definite < b.possible) {
    return {
      verdict: "fail",
      detail: `${name(g.after)} (call ${a.definite + 1}) came before ${name(g.before)}`,
    };
  }
  return { verdict: "unknown", detail: "tool inputs are not known" };
}

/** Unchanged lines around a change that a judge gets to see. */
const DIFF_CONTEXT = 8;
/** A diff up to this long is shown even where the text itself is shorter. */
const DIFF_CHARS = 8000;

/**
 * A changed file as a judge sees it: a new one in full, an edited one as a
 * diff. The whole of three edited files is mostly text that nobody touched.
 */
function fileForJudge({ path, text, before }: ChangedFile): string {
  if (before === undefined) return `=== ${path} ===\n${text}`;
  const diff = unifiedDiff(path, before, text, DIFF_CONTEXT);
  return diff.length <= Math.max(DIFF_CHARS, text.length)
    ? `=== ${path} (edited; a diff, "-" is before and "+" after the run) ===\n${diff}`
    : `=== ${path} (edited; the text after the run) ===\n${text}`;
}

/**
 * The text a `regex` or `llm` grader looks at, or why there is none. In a
 * `result` a judge gets edited files as diffs, a `regex` their whole text.
 */
export function textOf(
  target: Target,
  ev: RunEvidence,
  forJudge = false,
): { text?: string; missing: string } {
  if (target === "last_message") return { text: ev.lastMessage, missing: "no reply text" };
  if (target === "trace") return { text: ev.transcript, missing: "no transcript" };
  if (target === "files") {
    return { text: ev.createdFiles?.join("\n"), missing: "no list of created files" };
  }
  if (target === "changed_files") {
    return {
      text: ev.changedFiles?.map((f) => `=== ${f.path} ===\n${f.text}`).join("\n"),
      missing: "no workspace of the run",
    };
  }
  if (target === "result") {
    // Half of it would let a judge miss the other half: then it is not decided.
    if (ev.lastMessage === undefined) return { missing: "no reply text" };
    if (!ev.changedFiles) return { missing: "no workspace of the run" };
    const files = ev.changedFiles.map((f) =>
      forJudge ? fileForJudge(f) : `=== ${f.path} ===\n${f.text}`,
    );
    return {
      text: [
        `=== final reply ===\n${ev.lastMessage}`,
        ...(files.length > 0 ? files : ["=== no file was created or changed ==="]),
      ].join("\n\n"),
      missing: "",
    };
  }
  if (!ev.readFile) return { missing: "no workspace" };
  return { text: ev.readFile(target.path) ?? undefined, missing: `${target.path} does not exist` };
}

function regex(g: Extract<Grader, { type: "regex" }>, ev: RunEvidence): Outcome {
  const { text, missing } = textOf(g.target, ev);
  if (text === undefined) {
    // A file absent from a known workspace is evidence; anything else is not.
    const decided = typeof g.target === "object" && ev.readFile !== undefined;
    return decided
      ? { verdict: g.match === "not_contains" ? "pass" : "fail", detail: missing }
      : { verdict: "unknown", detail: missing };
  }
  const count =
    text.match(new RegExp(g.pattern, `${(g.flags ?? "").replace("g", "")}g`))?.length ?? 0;
  if (g.match === "contains") {
    return { verdict: count > 0 ? "pass" : "fail", detail: `${plural(count, "match")}` };
  }
  if (g.match === "not_contains") {
    return { verdict: count === 0 ? "pass" : "fail", detail: `${plural(count, "match")}` };
  }
  const wanted = Number(g.match.slice("count:".length));
  return {
    verdict: count === wanted ? "pass" : "fail",
    detail: `${plural(count, "match")}, wanted ${wanted}`,
  };
}

function fileExists(g: Extract<Grader, { type: "file_exists" }>, ev: RunEvidence): Outcome {
  if (!ev.createdFiles) return { verdict: "unknown", detail: "no list of created files" };
  const match = picomatch(g.path, { dot: true });
  const found = ev.createdFiles.filter((f) => match(f));
  const verdict = found.length > 0 === g.exists ? "pass" : "fail";
  return {
    verdict,
    detail: found.length > 0 ? `created ${found.slice(0, 3).join(", ")}` : "no such file created",
  };
}

function component(ev: RunEvidence, kind: "skill" | "agent", wanted: string): Outcome {
  const nodes = nodesById(ev.ir);
  const type = kind === "skill" ? "skill.invoked" : "agent.spawned";
  const hits = ev.events.filter((e) => {
    if (e.type !== type) return false;
    const name = e.type === "skill.invoked" ? e.skill : e.type === "agent.spawned" ? e.agent : "";
    return (
      sameName(name, wanted) ||
      e.refs.some((id) => {
        const n = nodes.get(id);
        return n !== undefined && sameName(n.name, wanted);
      })
    );
  });
  const verb = kind === "skill" ? "invoked" : "spawned";
  return hits.length > 0
    ? { verdict: "pass", detail: `${verb} ${plural(hits.length, "time")}` }
    : { verdict: "fail", detail: `not ${verb}` };
}

function hookFired(g: Extract<Grader, { type: "hook_fired" }>, ev: RunEvidence): Outcome {
  const nodes = nodesById(ev.ir);
  const [event, matcher] = g.hook.split(":", 2) as [string, string | undefined];
  const hits = ev.events.filter(
    (e) =>
      e.type === "hook.fired" &&
      (e.hookName === g.hook ||
        (matcher === undefined && e.rawEvent === event) ||
        e.refs.some((id) => {
          const n = nodes.get(id);
          return (
            n?.kind === "hook" &&
            (n.id === g.hook ||
              n.name === g.hook ||
              (n.rawEvent === event && (matcher === undefined || n.matcher === matcher)))
          );
        })),
  );
  return hits.length > 0
    ? { verdict: "pass", detail: `fired ${plural(hits.length, "time")}` }
    : { verdict: "fail", detail: "did not fire" };
}

function instructionLoaded(
  g: Extract<Grader, { type: "instruction_loaded" }>,
  ev: RunEvidence,
): Outcome {
  const match = picomatch(g.file, { dot: true });
  const nodes = nodesById(ev.ir);
  const fileMatches = (n: IRNode | undefined) => n !== undefined && match(n.source.file);
  const logged = ev.events.find(
    (e) =>
      e.type === "instruction.loaded" &&
      ((e.file !== undefined && match(repoRelative(e.file, ev.root))) ||
        e.refs.some((id) => fileMatches(nodes.get(id)))),
  );
  if (logged) return { verdict: "pass", detail: "loaded, as logged" };
  // A file read by a tool: how `instructed` files enter the context.
  const read = ev.events.find(
    (e) =>
      e.type === "tool.call" &&
      ((e.paths ?? []).some((p) => match(repoRelative(p, ev.root))) ||
        e.refs.some((id) => fileMatches(nodes.get(id)))),
  );
  if (read && read.type === "tool.call") {
    return { verdict: "pass", detail: `read with ${read.tool}` };
  }
  // Vendors do not log what they load at session start: follow their load rules.
  const vendors = new Set(ev.events.map((e) => e.vendor));
  const candidates = (ev.ir?.nodes ?? []).filter(
    (n) =>
      (n.kind === "instruction" || n.kind === "rule" || n.kind === "document") &&
      vendors.has(n.vendor) &&
      match(n.source.file),
  );
  if (candidates.some((n) => n.load === "always")) {
    return { verdict: "pass", detail: "loaded at session start", computed: true };
  }
  const touched = ev.events.flatMap((e) =>
    e.type === "tool.call" && !SHELL.has(e.tool)
      ? (e.paths ?? []).map((p) => repoRelative(p, ev.root))
      : [],
  );
  const conditional = candidates.find(
    (n) =>
      n.load === "conditional" &&
      n.scope?.paths.some((glob) => {
        const inScope = picomatch(glob, { dot: true });
        return touched.some((p) => inScope(p));
      }),
  );
  if (conditional) {
    return {
      verdict: "pass",
      detail: `in scope of a touched file (${conditional.source.file})`,
      computed: true,
    };
  }
  return { verdict: "fail", detail: "not loaded" };
}

/**
 * Whether one instruction, rule or document node was in the context of a
 * run: logged as loaded, read by a tool, or by the vendor's load rules
 * (`always`; `conditional` once a file in its scope was touched). The last
 * two are computed, not observed.
 */
export function nodeLoaded(
  n: IRNode,
  ev: RunEvidence,
): { loaded: boolean; detail: string; computed?: boolean } {
  if (ev.removed?.has(n.id)) return { loaded: false, detail: "removed for ablation" };
  const file = n.source.file;
  const logged = ev.events.some(
    (e) =>
      e.type === "instruction.loaded" &&
      (e.refs.includes(n.id) || (e.file !== undefined && repoRelative(e.file, ev.root) === file)),
  );
  if (logged) return { loaded: true, detail: "loaded, as logged" };
  const read = ev.events.find(
    (e) =>
      e.type === "tool.call" &&
      (e.refs.includes(n.id) || (e.paths ?? []).some((p) => repoRelative(p, ev.root) === file)),
  );
  if (read?.type === "tool.call") return { loaded: true, detail: `read with ${read.tool}` };
  if (!ev.events.some((e) => e.vendor === n.vendor)) {
    return { loaded: false, detail: `not a ${n.vendor} run` };
  }
  if (n.load === "always") {
    return { loaded: true, detail: "loaded at session start", computed: true };
  }
  if (n.load === "conditional" && n.scope) {
    const touched = ev.events.flatMap((e) =>
      e.type === "tool.call" && !SHELL.has(e.tool)
        ? (e.paths ?? []).map((p) => repoRelative(p, ev.root))
        : [],
    );
    const hit = n.scope.paths.find((glob) => {
      const inScope = picomatch(glob, { dot: true });
      return touched.some((p) => inScope(p));
    });
    if (hit) return { loaded: true, detail: `a file in ${hit} was touched`, computed: true };
    return { loaded: false, detail: `no file in ${n.scope.paths.join(", ")} was touched` };
  }
  return { loaded: false, detail: "not loaded" };
}

function budget(g: Extract<Grader, { type: "budget" }>, ev: RunEvidence): Outcome {
  const main = ev.events.filter((e) => e.type === "model.call" && e.agentPath.length <= 1);
  const checks: { name: string; value: number | undefined; max: number | undefined }[] = [
    {
      name: "peak context",
      value: main.length
        ? Math.max(
            ...main.map((e) =>
              e.type === "model.call"
                ? e.inputTokens + (e.cachedTokens ?? 0) + (e.cacheWriteTokens ?? 0)
                : 0,
            ),
          )
        : undefined,
      max: g.max_peak_context,
    },
    { name: "cost", value: ev.costUsd, max: g.max_cost_usd },
    { name: "turns", value: main.length || undefined, max: g.max_turns },
    {
      name: "tool calls",
      value: ev.events.filter((e) => e.type === "tool.call").length,
      max: g.max_tool_calls,
    },
  ].filter((c) => c.max !== undefined);
  const over = checks.filter((c) => c.value !== undefined && c.value > (c.max as number));
  const unknown = checks.filter((c) => c.value === undefined);
  const show = (c: (typeof checks)[number]) =>
    `${c.name} ${c.value === undefined ? "?" : c.name === "cost" ? `$${c.value.toFixed(2)}` : c.value}/${c.name === "cost" ? `$${c.max}` : c.max}`;
  const detail = checks.map(show).join(", ");
  if (over.length > 0) return { verdict: "fail", detail };
  return { verdict: unknown.length > 0 ? "unknown" : "pass", detail };
}

function outcome(g: Grader, ev: RunEvidence, depth: number): Outcome {
  switch (g.type) {
    case "tool_used":
      return toolUsed(g, ev);
    case "tool_order":
      return toolOrder(g, ev);
    case "regex":
      return regex(g, ev);
    case "file_exists":
      return fileExists(g, ev);
    case "skill_invoked":
      return component(ev, "skill", g.skill);
    case "agent_spawned":
      return component(ev, "agent", g.agent);
    case "hook_fired":
      return hookFired(g, ev);
    case "instruction_loaded":
      return instructionLoaded(g, ev);
    case "budget":
      return budget(g, ev);
    case "not": {
      const inner = outcome(g.grader, ev, depth + 1);
      const verdict: Verdict =
        inner.verdict === "pass" ? "fail" : inner.verdict === "fail" ? "pass" : "unknown";
      return { ...inner, verdict };
    }
    case "rule": {
      const bound = depth < 4 ? ev.ruleCheck?.(g.rule) : undefined;
      if (!bound) return { verdict: "unknown", detail: `no check for rule ${g.rule}` };
      if (bound.applies) {
        const applies = outcome(bound.applies, ev, depth + 1);
        if (applies.verdict !== "pass") {
          return {
            verdict: "unknown",
            detail: `does not apply (${graderLabel(bound.applies)}: ${applies.detail})`,
          };
        }
      }
      const inner = outcome(bound.check, ev, depth + 1);
      return { ...inner, detail: `${graderLabel(bound.check)}: ${inner.detail}` };
    }
    case "llm": {
      const judged = ev.judgements?.get(judgeKey(g));
      if (judged) return judged;
      const { text, missing } = textOf(g.focus, ev);
      return { verdict: "unknown", detail: text === undefined ? missing : "not judged" };
    }
  }
}

/** Whether a grader names the node. */
export function expects(g: Grader, n: IRNode): boolean {
  switch (g.type) {
    case "skill_invoked":
      return (n.kind === "skill" || n.kind === "command") && sameName(n.name, g.skill);
    case "agent_spawned":
      return n.kind === "agent" && sameName(n.name, g.agent);
    case "hook_fired": {
      if (n.kind !== "hook") return false;
      const [event, matcher] = g.hook.split(":", 2) as [string, string | undefined];
      return (
        n.id === g.hook ||
        n.name === g.hook ||
        (n.rawEvent === event && (matcher === undefined || n.matcher === matcher))
      );
    }
    case "instruction_loaded":
      return (
        (n.kind === "instruction" || n.kind === "document") &&
        picomatch(g.file, { dot: true })(n.source.file)
      );
    case "tool_used": {
      if (n.kind !== "mcpServer") return false;
      const name = g.tool.replace(/\(.*$/s, "");
      // `mcp__server__tool` (Claude Code), `server.tool` or `server__tool` (Codex).
      return (
        name.startsWith(`mcp__${n.name}__`) ||
        name.startsWith(`${n.name}.`) ||
        name.startsWith(`${n.name}__`)
      );
    }
    default:
      return false;
  }
}

/**
 * The component whose use is all the grader asks about, also through `not` or
 * a rule's check. A grader that several components of a vendor can satisfy
 * is not decided by taking one of them away, except for skills and agents of
 * one name: the vendor sees those as one.
 */
function useOf(g: Grader, ev: RunEvidence, depth = 0): GraderResult["use"] {
  if (depth > 4) return undefined;
  if (g.type === "not") return useOf(g.grader, ev, depth + 1);
  if (g.type === "rule") {
    const bound = ev.ruleCheck?.(g.rule);
    return bound && useOf(bound.check, ev, depth + 1);
  }
  if (g.type === "hook_fired" || g.type === "instruction_loaded" || g.type === "tool_used") {
    const named = (ev.ir?.nodes ?? []).filter((n) => expects(g, n));
    const perVendor = new Set(named.map((n) => n.vendor));
    if (named.length === 0 || perVendor.size < named.length) return undefined;
    // Used at all: how often and with what input is for the grader itself.
    const any: Grader =
      g.type === "tool_used"
        ? { type: g.type, weight: g.weight, tool: g.tool.replace(/\(.*$/s, ""), min: 1 }
        : g;
    return { ids: named.map((n) => n.id), used: outcome(any, ev, depth).verdict === "pass" };
  }
  if (g.type !== "skill_invoked" && g.type !== "agent_spawned") return undefined;
  const [kind, name] =
    g.type === "skill_invoked" ? (["skill", g.skill] as const) : (["agent", g.agent] as const);
  const ids = (ev.ir?.nodes ?? [])
    // A command is called like a skill, and logged as one.
    .filter(
      (n) =>
        (n.kind === kind || (kind === "skill" && n.kind === "command")) && sameName(n.name, name),
    )
    .map((n) => n.id);
  if (ids.length === 0) return undefined;
  return { ids, used: component(ev, kind, name).verdict === "pass" };
}

/** Grades one grader against the evidence of one run. */
export function grade(g: Grader, ev: RunEvidence): GraderResult {
  let result: Outcome;
  try {
    result = outcome(g, ev, 0);
  } catch (error) {
    // An invalid regex is caught by `dataset validate`; here it only makes the grader unknown.
    result = { verdict: "unknown", detail: (error as Error).message };
  }
  const use = useOf(g, ev);
  return {
    label: graderLabel(g),
    type: g.type,
    weight: g.weight,
    ...result,
    ...(use ? { use } : {}),
  };
}

export interface RunScore {
  /** Weighted share of the decided graders that passed; null when none was decided. */
  score: number | null;
  passed: number;
  failed: number;
  unknown: number;
  results: GraderResult[];
}

/**
 * Grades every grader of a scenario. Like the native evals, the score is the
 * weighted fraction of graders that passed, but over the decided ones only;
 * the share of `unknown` weight is reported beside it.
 */
export function gradeRun(graders: readonly Grader[], ev: RunEvidence): RunScore {
  const results = graders.map((g) => grade(g, ev));
  const sum = (v: Verdict) =>
    results.filter((r) => r.verdict === v).reduce((n, r) => n + r.weight, 0);
  const passed = sum("pass");
  const failed = sum("fail");
  return {
    score: passed + failed > 0 ? passed / (passed + failed) : null,
    passed,
    failed,
    unknown: sum("unknown"),
    results,
  };
}

/**
 * Events of one turn of a session: from the main agent's prompt with that
 * turn number to its next prompt. Subagent events fall in by time, because
 * vendors do not always number their turns.
 */
export function turnEvents(events: readonly TraceEvent[], turn: number): TraceEvent[] {
  const ordered = timeline(events);
  const prompts = ordered.filter((e) => e.type === "prompt.submitted" && e.agentPath.length <= 1);
  const start = prompts.find((e) => e.turn === turn);
  if (!start) return [];
  const next = prompts[prompts.indexOf(start) + 1];
  const from = ordered.indexOf(start);
  const to = next ? ordered.indexOf(next) : ordered.length;
  // Session facts (start, vendor version) belong to every turn.
  const head = ordered.slice(0, from).filter((e) => e.type === "session.start");
  return [...head, ...ordered.slice(from, to)];
}

/** Turn numbers of the main agent's prompts, in order. */
export function promptTurns(events: readonly TraceEvent[]): number[] {
  return events
    .filter((e) => e.type === "prompt.submitted" && e.agentPath.length <= 1 && e.turn !== undefined)
    .map((e) => e.turn as number);
}
