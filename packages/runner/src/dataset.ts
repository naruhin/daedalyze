import { stat } from "node:fs/promises";
import { isAbsolute, join, posix } from "node:path";
import { readText, walk } from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import picomatch from "picomatch";
import { LineCounter, type Node, parseDocument } from "yaml";
import { badPatterns, MOCK_NAME, MOCKS_DIR, MockServer, normalizeMock } from "./mocks.ts";
import {
  bindRuleChecks,
  normalizeRuleCheck,
  RULE_CHECK_NAME,
  RULES_DIR,
  type RuleCheck,
  RuleCheckFile,
  ruleNodes,
} from "./rules.ts";
import {
  GRADER_TYPES,
  type Grader,
  normalizeScenario,
  Scenario,
  type ToolRef,
} from "./scenario.ts";

/** Repo-relative directory of the scenario files. */
export const SCENARIOS_DIR = ".daedalyze/scenarios";

/** Scenarios directly in `SCENARIOS_DIR` belong to this dataset. */
export const DEFAULT_DATASET = "default";

export interface Diagnostic {
  level: "error" | "warn";
  /** Repo-relative POSIX path of the scenario file. */
  file: string;
  /** 1-based line in the file, when known. */
  line?: number;
  /** Field path in the file, e.g. `expect.2.skill_invoked`. */
  path?: string;
  message: string;
}

export interface LoadedScenario {
  /** Repo-relative POSIX path. */
  file: string;
  /** Name of the dataset: the subdirectory of `SCENARIOS_DIR`, or `default`. */
  dataset: string;
  scenario: Scenario;
  /** The file's data as parsed, before normalisation. */
  raw: unknown;
  /** 1-based line of a field path in the file; for diagnostics of later checks. */
  lineOf(path: readonly (string | number)[]): number | undefined;
}

export interface Dataset {
  scenarios: LoadedScenario[];
  /** MCP mocks of the repository (`.daedalyze/mocks/`) by server name. */
  mocks: Map<string, MockServer>;
  /** Repo-relative file of each mock. */
  mockFiles: Map<string, string>;
  /** Rule checks of the repository (`.daedalyze/rules/`) by name. */
  rules: Map<string, LoadedRuleCheck>;
  /** Files that did not parse, and every other problem found while loading. */
  diagnostics: Diagnostic[];
}

const isScenarioFile = (name: string) => /\.ya?ml$/i.test(name);

function datasetOf(file: string): string {
  const rest = file.slice(SCENARIOS_DIR.length + 1).split("/");
  return rest.length > 1 ? rest.slice(0, -1).join("/") : DEFAULT_DATASET;
}

/**
 * Field path of the canonical form → field path in the file as written.
 * `graders` may be `expect` in the file, and a short-form entry keeps its
 * options under its type key (`expect.0.tool_used.min`).
 */
function sourcePath(data: unknown, path: readonly PropertyKey[]): (string | number)[] {
  const out: (string | number)[] = [];
  let node: unknown = data;
  for (let i = 0; i < path.length; i++) {
    const key = path[i];
    if (key === undefined || typeof key === "symbol") break;
    if (i === 0 && node && typeof node === "object" && !(key in node)) {
      // Names of the spec's first draft, see `normalizeScenario`.
      const root = node as Record<string, unknown>;
      const limits = root.limits && typeof root.limits === "object" ? root.limits : {};
      const alias: Record<string, (string | number)[]> = {
        graders: ["expect"],
        allowed_tools: ["allow_tools"],
        disallowed_tools: ["deny_tools"],
        timeout_seconds: ["limits", "timeout_s"],
        max_turns: ["limits", "max_turns"],
        max_cost_usd: ["limits", "max_cost_usd"],
      };
      const to = alias[key as string];
      const present =
        to?.length === 1 ? (to[0] as string) in root : to ? (to[1] as string) in limits : false;
      if (to && present) {
        out.push(...to);
        node =
          to.length === 1
            ? root[to[0] as string]
            : (limits as Record<string, unknown>)[to[1] as string];
        continue;
      }
    }
    if (
      node &&
      typeof node === "object" &&
      !Array.isArray(node) &&
      !(key in node) &&
      !("type" in node)
    ) {
      // A short-form grader: `{ skill_invoked: x }` or `{ tool_used: {...} }`.
      const keys = Object.keys(node).filter((k) => k !== "weight" && k !== "name");
      const short = keys[0];
      if (keys.length === 1 && short !== undefined) {
        out.push(short);
        node = (node as Record<string, unknown>)[short];
        if (key === "type") break;
        if (short === "not" && key === "grader") continue;
        if (!node || typeof node !== "object") break;
      }
    }
    out.push(key as string | number);
    node =
      node && typeof node === "object"
        ? (node as Record<string | number, unknown>)[key]
        : undefined;
  }
  return out;
}

function lineFinder(
  doc: ReturnType<typeof parseDocument>,
  counter: LineCounter,
): (path: readonly (string | number)[]) => number | undefined {
  return (path) => {
    // The deepest node that exists: a missing field points at its parent.
    for (let n = path.length; n >= 0; n--) {
      const node = (n === 0 ? doc.contents : doc.getIn(path.slice(0, n), true)) as Node | null;
      const offset = node?.range?.[0];
      if (offset !== undefined) return counter.linePos(offset).line;
    }
    return undefined;
  };
}

/** Parses one scenario file. */
export function parseScenario(
  file: string,
  text: string,
): { scenario?: LoadedScenario; diagnostics: Diagnostic[] } {
  const counter = new LineCounter();
  const doc = parseDocument(text, { lineCounter: counter, prettyErrors: false });
  if (doc.errors.length > 0) {
    return {
      diagnostics: doc.errors.map((error) => ({
        level: "error",
        file,
        line: counter.linePos(error.pos[0]).line,
        message: `invalid YAML: ${error.message.split("\n")[0]}`,
      })),
    };
  }
  const data: unknown = doc.toJS() ?? {};
  const fallback = posix.basename(file).replace(/\.ya?ml$/i, "");
  const lineOf = lineFinder(doc, counter);
  const normalized = normalizeScenario(data, fallback);
  const result = Scenario.safeParse(normalized);
  if (!result.success) {
    return {
      diagnostics: result.error.issues.map((issue) => {
        const path = sourcePath(data, issue.path);
        const line = lineOf(path);
        return {
          level: "error",
          file,
          ...(line !== undefined ? { line } : {}),
          ...(path.length > 0 ? { path: path.join(".") } : {}),
          message: issueMessage(issue, normalized),
        };
      }),
    };
  }
  return {
    scenario: {
      file,
      dataset: datasetOf(file),
      scenario: result.data,
      raw: data,
      lineOf: (path) => lineOf(sourcePath(data, path)),
    },
    diagnostics: [],
  };
}

function issueMessage(
  issue: { code: string; message: string; keys?: string[]; path: PropertyKey[] },
  data: unknown,
): string {
  if (issue.code === "unrecognized_keys" && issue.keys) {
    return `unknown field${issue.keys.length > 1 ? "s" : ""} ${issue.keys.join(", ")}`;
  }
  if (issue.code === "invalid_union" && issue.path.at(-1) === "type") {
    const type = valueAt(data, issue.path);
    if (type === "script") return "script graders are not supported yet";
    return `${type === undefined ? "missing grader type" : `unknown grader type ${String(type)}`}; known: ${GRADER_TYPES.join(", ")} (judge is llm)`;
  }
  return issue.message;
}

function valueAt(data: unknown, path: readonly PropertyKey[]): unknown {
  let node = data;
  for (const key of path) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<PropertyKey, unknown>)[key];
  }
  return node;
}

/** Reads every scenario file under `.daedalyze/scenarios/` of a repository. */
export async function loadDataset(root: string): Promise<Dataset> {
  const files = await walk(root, SCENARIOS_DIR, (_path, name) => isScenarioFile(name));
  const scenarios: LoadedScenario[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const file of files) {
    const text = await readText(root, file);
    if (text === null) continue;
    const parsed = parseScenario(file, text);
    if (parsed.scenario) scenarios.push(parsed.scenario);
    diagnostics.push(...parsed.diagnostics);
  }
  const seen = new Map<string, LoadedScenario>();
  for (const loaded of scenarios) {
    const key = `${loaded.dataset}\0${loaded.scenario.name}`;
    const first = seen.get(key);
    if (first) {
      diagnostics.push({
        level: "error",
        file: loaded.file,
        ...lineField(loaded, ["name"]),
        path: "name",
        message: `scenario name ${loaded.scenario.name} is already used by ${first.file}`,
      });
    } else {
      seen.set(key, loaded);
    }
  }
  const mocks = await loadMocks(root);
  diagnostics.push(...mocks.diagnostics);
  const rules = await loadRuleChecks(root);
  diagnostics.push(...rules.diagnostics);
  return {
    scenarios,
    diagnostics,
    mocks: mocks.mocks,
    mockFiles: mocks.files,
    rules: rules.checks,
  };
}

/** A rule check as loaded, with what later checks need to point at its lines. */
export interface LoadedRuleCheck extends RuleCheck {
  raw: Record<string, unknown>;
  /** 1-based line of a field path as written in the file. */
  lineAt(path: readonly (string | number)[]): number | undefined;
}

/** Reads the rule checks under `.daedalyze/rules/`: one file per check, named after it. */
export async function loadRuleChecks(root: string): Promise<{
  checks: Map<string, LoadedRuleCheck>;
  diagnostics: Diagnostic[];
}> {
  const checks = new Map<string, LoadedRuleCheck>();
  const diagnostics: Diagnostic[] = [];
  for (const file of await walk(root, RULES_DIR, (_path, name) => isScenarioFile(name))) {
    const name = posix.basename(file).replace(/\.ya?ml$/i, "");
    const error = (message: string, extra: { line?: number; path?: string } = {}) =>
      diagnostics.push({ level: "error", file, ...extra, message });
    if (posix.dirname(file) !== RULES_DIR) {
      error("rule checks belong directly in .daedalyze/rules/");
      continue;
    }
    if (!RULE_CHECK_NAME.test(name)) {
      error(`${name} is not a usable check name: letters, digits, '.', '_' and '-'`);
      continue;
    }
    if (checks.has(name)) {
      error(`the check ${name} is already defined in ${checks.get(name)?.file}`);
      continue;
    }
    const text = await readText(root, file);
    if (text === null) continue;
    const counter = new LineCounter();
    const doc = parseDocument(text, { lineCounter: counter, prettyErrors: false });
    if (doc.errors.length > 0) {
      for (const e of doc.errors)
        error(`invalid YAML: ${e.message.split("\n")[0]}`, {
          line: counter.linePos(e.pos[0]).line,
        });
      continue;
    }
    const lineAt = lineFinder(doc, counter);
    const data = doc.toJS() ?? {};
    const raw = (data && typeof data === "object" && !Array.isArray(data) ? data : {}) as Record<
      string,
      unknown
    >;
    const normalized = normalizeRuleCheck(data);
    const result = RuleCheckFile.safeParse(normalized);
    if (!result.success) {
      for (const issue of result.error.issues) {
        const path = sourcePath(data, issue.path);
        const line = lineAt(path);
        error(issueMessage(issue, normalized), {
          ...(line !== undefined ? { line } : {}),
          ...(path.length > 0 ? { path: path.join(".") } : {}),
        });
      }
      continue;
    }
    const c = result.data;
    checks.set(name, {
      name,
      file,
      rule: c.rule,
      check: c.check,
      ...(c.description !== undefined ? { description: c.description } : {}),
      ...(c.vendors ? { vendors: c.vendors } : {}),
      ...(c.applies ? { applies: c.applies } : {}),
      raw,
      lineAt,
    });
  }
  return { checks, diagnostics };
}

const isMockFile = (name: string) => /\.(ya?ml|json)$/i.test(name);

/** Reads the MCP mocks under `.daedalyze/mocks/`: one file per server, named after it. */
export async function loadMocks(root: string): Promise<{
  mocks: Map<string, MockServer>;
  files: Map<string, string>;
  diagnostics: Diagnostic[];
}> {
  const mocks = new Map<string, MockServer>();
  const files = new Map<string, string>();
  const diagnostics: Diagnostic[] = [];
  for (const file of await walk(root, MOCKS_DIR, (_path, name) => isMockFile(name))) {
    const name = posix.basename(file).replace(/\.(ya?ml|json)$/i, "");
    const error = (message: string, extra: { line?: number; path?: string } = {}) =>
      diagnostics.push({ level: "error", file, ...extra, message });
    if (posix.dirname(file) !== MOCKS_DIR) {
      error("mock files belong directly in .daedalyze/mocks/, named after the MCP server");
      continue;
    }
    if (!MOCK_NAME.test(name)) {
      error(`${name} is not a usable MCP server name`);
      continue;
    }
    const earlier = files.get(name);
    if (earlier) {
      error(`the mock of ${name} is already defined in ${earlier}`);
      continue;
    }
    const text = await readText(root, file);
    if (text === null) continue;
    const counter = new LineCounter();
    const doc = parseDocument(text, { lineCounter: counter, prettyErrors: false });
    if (doc.errors.length > 0) {
      for (const e of doc.errors)
        error(`invalid YAML: ${e.message.split("\n")[0]}`, {
          line: counter.linePos(e.pos[0]).line,
        });
      continue;
    }
    const lineOf = lineFinder(doc, counter);
    const located = (path: (string | number)[]) => {
      const line = lineOf(path);
      return {
        ...(line !== undefined ? { line } : {}),
        ...(path.length > 0 ? { path: path.join(".") } : {}),
      };
    };
    const result = MockServer.safeParse(normalizeMock(doc.toJS() ?? {}));
    if (!result.success) {
      for (const issue of result.error.issues)
        error(
          issue.message,
          located(issue.path.map((p) => (typeof p === "number" ? p : String(p)))),
        );
      continue;
    }
    const bad = badPatterns(result.data);
    for (const b of bad)
      error(b.message, located(b.path.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p))));
    if (bad.length > 0) continue;
    mocks.set(name, result.data);
    files.set(name, file);
  }
  return { mocks, files, diagnostics };
}

/** Names of the MCP servers a vendor would start from the repository (not the user layer). */
export function mcpServersOf(ir: HarnessIR, vendor: string): string[] {
  return [
    ...new Set(
      ir.nodes
        .filter(
          (n) =>
            n.kind === "mcpServer" &&
            n.vendor === vendor &&
            n.layer !== "user" &&
            n.load !== "never",
        )
        .map((n) => n.name),
    ),
  ].sort();
}

function lineField(loaded: LoadedScenario, path: (string | number)[]): { line?: number } {
  const line = loaded.lineOf(path);
  return line === undefined ? {} : { line };
}

// ---------- checks against the repository and its harness ----------

export interface CheckContext {
  /** Repository root. */
  root: string;
  /** The harness of the repository; without it, names are not checked. */
  ir?: HarnessIR;
  /** Rule checks of the repository, for the `rule` grader. */
  ruleChecks?: ReadonlyMap<string, RuleCheck>;
}

function compiles(pattern: string, flags = ""): string | null {
  try {
    new RegExp(pattern, flags);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

/** `security-checklist` matches `security-checklist` and `plugin:security-checklist`. */
function sameName(nodeName: string, wanted: string): boolean {
  return nodeName === wanted || nodeName.endsWith(`:${wanted}`) || wanted.endsWith(`:${nodeName}`);
}

const insideRepo = (rel: string) =>
  !isAbsolute(rel) &&
  !/^[\\/]/.test(rel) &&
  !posix.normalize(rel.replace(/\\/g, "/")).startsWith("..");

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Checks of a loaded scenario that the schema cannot do: regexes compile,
 * the fixture exists inside the repository, vendors are configured, and the
 * components named by graders exist in the harness. Unknown names are
 * warnings, not errors: a component may come from a layer that was not read
 * (user, plugin) or be built into the vendor.
 */
export async function checkScenario(
  loaded: LoadedScenario,
  context: CheckContext,
): Promise<Diagnostic[]> {
  const out: Diagnostic[] = [];
  const { scenario } = loaded;
  const at = (
    level: Diagnostic["level"],
    path: (string | number)[],
    message: string,
  ): Diagnostic => {
    const line = loaded.lineOf(path);
    const shown = sourcePath(loaded.raw, path).join(".");
    return {
      level,
      file: loaded.file,
      ...(line !== undefined ? { line } : {}),
      ...(shown ? { path: shown } : {}),
      message,
    };
  };

  if (scenario.fixture !== undefined) {
    if (!insideRepo(scenario.fixture)) {
      out.push(at("error", ["fixture"], "fixture must be a path inside the repository"));
    } else if (!(await isDir(join(context.root, scenario.fixture)))) {
      out.push(at("error", ["fixture"], `fixture directory ${scenario.fixture} does not exist`));
    }
  }

  for (const [server, mock] of Object.entries(scenario.mocks)) {
    for (const b of badPatterns(mock)) {
      const path = b.path.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p));
      out.push(at("error", ["mocks", server, ...path], b.message));
    }
    if (context.ir && !context.ir.nodes.some((n) => n.kind === "mcpServer" && n.name === server)) {
      out.push(
        at(
          "warn",
          ["mocks", server],
          `no MCP server named ${server} in the harness; the mock is not used`,
        ),
      );
    }
  }

  const ir = context.ir;
  if (ir && scenario.vendors) {
    scenario.vendors.forEach((vendor, i) => {
      if (!ir.vendors.includes(vendor)) {
        out.push(
          at(
            "error",
            ["vendors", i],
            `vendor ${vendor} has no harness in this repository (found: ${ir.vendors.join(", ") || "none"})`,
          ),
        );
      }
    });
  }

  const allowed = new Set(scenario.allowed_tools);
  scenario.disallowed_tools.forEach((tool, i) => {
    if (allowed.has(tool)) {
      out.push(at("warn", ["disallowed_tools", i], `${tool} is both allowed and disallowed`));
    }
  });

  const vendors = scenario.vendors ?? ir?.vendors;
  const nodes = (ir?.nodes ?? []).filter((n) => !vendors || vendors.includes(n.vendor));

  const checkRef = (ref: ToolRef, path: (string | number)[]) => {
    if (typeof ref !== "string" && ref.input_match !== undefined) {
      const error = compiles(ref.input_match);
      if (error) out.push(at("error", [...path, "input_match"], `invalid regex: ${error}`));
    }
  };

  const missing = (kind: string, name: string, found: (n: IRNode) => boolean) =>
    ir !== undefined && !nodes.some(found)
      ? `no ${kind} ${name} in the harness${vendors ? ` of ${vendors.join(", ")}` : ""}`
      : null;

  function checkGrader(g: Grader, path: (string | number)[]): void {
    switch (g.type) {
      case "regex": {
        const error = compiles(g.pattern, g.flags);
        if (error) out.push(at("error", [...path, "pattern"], `invalid regex: ${error}`));
        if (typeof g.target === "object" && !insideRepo(g.target.path)) {
          out.push(at("error", [...path, "target", "path"], "path must be inside the repository"));
        }
        break;
      }
      case "tool_used": {
        if (g.input_match !== undefined) {
          const error = compiles(g.input_match);
          if (error) out.push(at("error", [...path, "input_match"], `invalid regex: ${error}`));
        }
        if (g.max !== undefined && g.max < g.min) {
          out.push(at("error", [...path, "max"], `max ${g.max} is below min ${g.min}`));
        }
        if (scenario.disallowed_tools.includes(g.tool) && g.min > 0) {
          out.push(at("warn", [...path, "tool"], `${g.tool} is disallowed, so this cannot pass`));
        }
        break;
      }
      case "tool_order":
        checkRef(g.before, [...path, "before"]);
        checkRef(g.after, [...path, "after"]);
        break;
      case "file_exists":
        if (!insideRepo(g.path)) {
          out.push(at("error", [...path, "path"], "path must be inside the repository"));
        }
        break;
      case "skill_invoked": {
        const message = missing(
          "skill",
          g.skill,
          (n) => (n.kind === "skill" || n.kind === "command") && sameName(n.name, g.skill),
        );
        if (message) out.push(at("warn", [...path, "skill"], message));
        break;
      }
      case "agent_spawned": {
        const message = missing(
          "agent",
          g.agent,
          (n) => n.kind === "agent" && sameName(n.name, g.agent),
        );
        if (message) {
          out.push(at("warn", [...path, "agent"], `${message} (fine for a built-in agent)`));
        }
        break;
      }
      case "hook_fired": {
        const [event, matcher] = g.hook.split(":", 2);
        const message = missing(
          "hook",
          g.hook,
          (n) =>
            n.kind === "hook" &&
            (n.name === g.hook ||
              n.id === g.hook ||
              (n.rawEvent === event && (matcher === undefined || n.matcher === matcher))),
        );
        if (message) out.push(at("warn", [...path, "hook"], message));
        break;
      }
      case "instruction_loaded": {
        const match = picomatch(g.file, { dot: true });
        const message = missing(
          "instruction file",
          g.file,
          (n) =>
            (n.kind === "instruction" || n.kind === "rule" || n.kind === "document") &&
            match(n.source.file),
        );
        if (message) out.push(at("warn", [...path, "file"], message));
        break;
      }
      case "rule": {
        if (context.ruleChecks?.has(g.rule)) break;
        const node = ir?.nodes.find((n) => n.kind === "rule" && n.id === g.rule);
        if (ir && !node) {
          out.push(
            at(
              "warn",
              [...path, "rule"],
              `no rule check ${g.rule} in ${RULES_DIR}/ and no rule with this id`,
            ),
          );
        } else if (ir && context.ruleChecks) {
          const bound = bindRuleChecks(ir, context.ruleChecks).get(g.rule);
          if (!bound) {
            out.push(
              at(
                "warn",
                [...path, "rule"],
                `rule ${g.rule} has no check in ${RULES_DIR}/, so this stays unknown`,
              ),
            );
          }
        }
        break;
      }
      case "budget":
        if (g.max_turns !== undefined && g.max_turns >= scenario.max_turns) {
          out.push(
            at(
              "warn",
              [...path, "max_turns"],
              `max_turns ${g.max_turns} is not below the run limit ${scenario.max_turns}, so it never fails`,
            ),
          );
        }
        break;
      case "not":
        checkGrader(g.grader, [...path, "grader"]);
        break;
      case "llm":
        break;
    }
  }

  scenario.graders.forEach((g, i) => {
    checkGrader(g, ["graders", i]);
  });
  return out;
}

/**
 * The grader checks of `checkScenario` for a rule check: its `check` and
 * `applies` go through them as a scenario's graders, and the diagnostics
 * are pointed back at the rule file. Also warns when a check binds no rule.
 */
export async function checkRuleCheck(
  c: LoadedRuleCheck,
  context: CheckContext,
): Promise<Diagnostic[]> {
  const raw = { expect: [c.raw.check, ...(c.applies ? [c.raw.applies] : [])] };
  const field = (p: (string | number)[]): (string | number)[] =>
    p[0] === "expect" ? [p[1] === 0 ? "check" : "applies", ...p.slice(2)] : p;
  const scenario = Scenario.parse({
    name: c.name,
    prompt: "rule check",
    max_turns: 200,
    ...(c.vendors ? { vendors: c.vendors } : {}),
    graders: [c.check, ...(c.applies ? [c.applies] : [])],
  });
  const pseudo: LoadedScenario = {
    file: c.file,
    dataset: "",
    scenario,
    raw,
    lineOf: (path) => c.lineAt(field(sourcePath(raw, path))),
  };
  const out = (await checkScenario(pseudo, context)).map((d) => ({
    ...d,
    ...(d.path
      ? { path: d.path.replace(/^expect\.0/, "check").replace(/^expect\.1/, "applies") }
      : {}),
  }));
  const ir = context.ir;
  if (ir) {
    const rules = ruleNodes(ir).filter((n) => !c.vendors || c.vendors.includes(n.vendor));
    const bound = [...bindRuleChecks(ir, new Map([[c.name, c]])).keys()];
    const line = c.lineAt(["rule"]);
    if (bound.length === 0) {
      out.push({
        level: "warn",
        file: c.file,
        ...(line !== undefined ? { line } : {}),
        path: "rule",
        message: `matches none of the ${rules.length} rules of the harness${c.vendors ? ` of ${c.vendors.join(", ")}` : ""}`,
      });
    }
  }
  return out;
}

/** Loads the dataset of a repository and runs every check on it. */
export async function validateDataset(context: CheckContext): Promise<Dataset> {
  const dataset = await loadDataset(context.root);
  const withRules = { ...context, ruleChecks: context.ruleChecks ?? dataset.rules };
  for (const loaded of dataset.scenarios) {
    dataset.diagnostics.push(...(await checkScenario(loaded, withRules)));
  }
  for (const check of dataset.rules.values()) {
    dataset.diagnostics.push(...(await checkRuleCheck(check, withRules)));
  }
  const ir = context.ir;
  if (ir) {
    for (const name of dataset.mocks.keys()) {
      if (ir.nodes.some((n) => n.kind === "mcpServer" && n.name === name)) continue;
      dataset.diagnostics.push({
        level: "warn",
        file: dataset.mockFiles.get(name) ?? MOCKS_DIR,
        message: `no MCP server named ${name} in the harness; the mock is not used`,
      });
    }
  }
  dataset.diagnostics.sort(
    (a, b) => a.file.localeCompare(b.file, "en") || (a.line ?? 0) - (b.line ?? 0),
  );
  return dataset;
}
