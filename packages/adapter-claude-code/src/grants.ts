import {
  asStringList,
  type ForbiddenGrant,
  type ForbiddenGrants,
  type LayerSet,
  type RepoRef,
  ruleDigest,
  wildcard,
  wildcardsMeet,
} from "@daedalyze/adapter-kit";
import type { HarnessIR } from "@daedalyze/ir";
import { type Settings, settingsFiles } from "./permissions.ts";

/**
 * Which permissions of a list the agent has without being asked (documentation
 * of December 2026):
 * - A rule is `Tool` or `Tool(what)`. For a shell `*` is any text and a last
 *   ` *` or `:*` also takes the command without arguments. For files the rules
 *   are those of gitignore; `Edit` stands for every tool that edits files.
 * - Deny goes before ask, ask before allow, over all files.
 * - `allowed-tools` of a skill or command allows while that one is active.
 * - Reading is never asked for, nor are commands that only show something.
 *
 * Where two patterns may meet, they do: a hint too much is better than a
 * permission that is taken for absent. What settles one must cover all of it.
 */

const TOOLS =
  /^(?:Bash|PowerShell|Read|Edit|Write|MultiEdit|NotebookEdit|NotebookRead|Grep|Glob|LS|Agent|Task|Skill|WebFetch|WebSearch|SlashCommand|TodoWrite|KillShell|BashOutput|mcp__[\w*-]+)$/;
const SHELL = /^(?:Bash|PowerShell)$/;
const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const FILES = new Set([...EDITS, "Read", "Grep", "Glob", "LS", "NotebookRead"]);
const UNASKED = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead", "Agent", "TodoWrite"]);
const SHOWS =
  /^(?:ls|cat|echo|pwd|head|tail|grep|find|wc|which|diff|stat|du|cd|git (?:status|log|diff|show|blame|branch))(?: |$)/;

interface Rule {
  tool: string;
  /** Undefined: all the tool can do. */
  what?: string;
}

export function ruleOf(text: string): Rule | undefined {
  const [, name = "", what] = /^([\w*-]+)(?:\((.*)\))?$/s.exec(text.trim()) ?? [];
  const tool = name === "Task" ? "Agent" : name;
  if (!TOOLS.test(tool)) return undefined;
  return what === undefined || /^\s*(?:\*{1,2}|:\*)?\s*$/.test(what)
    ? { tool }
    : { tool, what: what.trim() };
}

const isAbsolute = (rule: Rule): boolean => /^(?:\/\/|~\/)/.test(rule.what ?? "");

/** Texts a pattern stands for, each with `*` for anything; `against` is the other pattern. */
function forms({ tool, what }: Rule, against?: Rule): string[] {
  if (what === undefined) return ["*"];
  if (SHELL.test(tool)) {
    const command = (tool === "PowerShell" ? what.toLowerCase() : what).replace(/:\*$/, " *");
    return command.endsWith(" *") ? [command, command.slice(0, -2)] : [command];
  }
  if (!FILES.has(tool)) return [what];
  const path = pathOf(what);
  // Without a slash it is a name in any directory; a directory is all that is in it.
  const places = path.includes("/") ? [path] : [path, `*/${path}`];
  // `//` starts at the root of the disk, and the repository is somewhere below.
  const below = against && isAbsolute(against) && !isAbsolute({ tool, what });
  const anywhere = below ? places.map((p) => `*/${p}`) : [];
  return [...places, ...anywhere].flatMap((p) => [p, `${p}/*`]);
}

const pathOf = (what: string): string =>
  what
    .replace(/^\.\//, "")
    .replace(/^\/(?!\/)/, "")
    .replace(/\*{2,}/g, "*")
    .replace(/(?<=[^/])\/$/, "");

const toolForms = (tool: string): string[] =>
  // `mcp__server` is every tool of the server.
  /^mcp__(?:(?!__).)+$/.test(tool) ? [tool, `${tool}__*`] : [tool];

/** Whether there may be a call that both rules are about. */
function meets(a: Rule, b: Rule): boolean {
  const oneTool =
    (EDITS.has(a.tool) && EDITS.has(b.tool)) ||
    toolForms(a.tool).some((x) => toolForms(b.tool).some((y) => wildcardsMeet(x, y)));
  return oneTool && forms(a, b).some((x) => forms(b, a).some((y) => wildcardsMeet(x, y)));
}

/** Whether every call that `rule` is about is one of `by`. */
function covers(by: Rule, rule: Rule): boolean {
  const sameTool =
    (by.tool === "Edit" && EDITS.has(rule.tool)) ||
    toolForms(rule.tool).every((x) => toolForms(by.tool).some((y) => wildcard(y, x)));
  if (!sameTool) return false;
  if (by.what === undefined) return true;
  if (rule.what === undefined) return false;
  if (SHELL.test(rule.tool))
    return forms(rule).every((text) => forms(by).some((pattern) => wildcard(pattern, text)));
  if (!FILES.has(rule.tool)) return by.what === rule.what;
  const [dir, path] = [pathOf(by.what), pathOf(rule.what)];
  if (dir === path) return true;
  const base = dir.replace(/\/\*$/, "");
  return base !== dir && !base.includes("*") && path.startsWith(`${base}/`);
}

/** `Bash(git add *), Read` or `Bash(git add *) Read`. */
export function toolList(value: unknown): string[] {
  const items = typeof value === "string" ? [value] : (asStringList(value) ?? []);
  return items.flatMap((item) => item.match(/[\w*-]+(?:\([^)]*\))?/g) ?? []);
}

const rulesIn = (settings: Settings, effect: string): [number, Rule, string][] => {
  const list = settings.permissions[effect];
  return Array.isArray(list)
    ? list.flatMap((text: unknown, i): [number, Rule, string][] => {
        const rule = typeof text === "string" ? ruleOf(text) : undefined;
        return rule ? [[i, rule, text as string]] : [];
      })
    : [];
};

export async function forbiddenGrants(
  ir: HarnessIR,
  repo: RepoRef,
  layers: LayerSet,
  denied: readonly string[],
  rangeOf: (text: string, path: (string | number)[]) => [number, number],
): Promise<ForbiddenGrants> {
  const files = await settingsFiles(repo, layers);
  const managedOnly = files.findLast((s) => s.managedRulesOnly !== undefined)?.managedRulesOnly;
  const ruling = managedOnly === true ? files.filter((s) => s.layer === "managed") : files;
  const isShared = (s: Settings) => s.layer === "project" || s.layer === "managed";
  const holding = (own: boolean) =>
    ruling
      .filter((s) => own || isShared(s))
      .flatMap((s) => [
        ...rulesIn(s, "deny"),
        ...rulesIn(s, "ask"),
        // `*` alone is every tool here; in allow the vendor skips it.
        ...(["deny", "ask"].some((e) => asStringList(s.permissions[e])?.includes("*"))
          ? [[0, undefined] as const]
          : []),
      ]);
  const [shared, all] = [holding(false), holding(true)];
  /** What only this machine has settles nothing for the others. */
  const settled = (rule: Rule, own: boolean) =>
    (own ? all : shared).some(([, by]) => by === undefined || covers(by, rule));

  // Without the managed layer: what an organization deploys is not up to the repository.
  const modes = files.filter(
    ({ layer, permissions: { defaultMode } }) =>
      typeof defaultMode === "string" &&
      !(defaultMode === "bypassPermissions" && (layer === "project" || layer === "local")),
  );
  const mode = modes.at(-1);

  const grants: ForbiddenGrant[] = [];
  const unread: string[] = [];
  for (const pattern of denied) {
    const rule = ruleOf(pattern);
    if (!rule) {
      unread.push(pattern);
      continue;
    }
    for (const settings of ruling) {
      if (settings.layer === "managed" || settled(rule, settings.layer !== "project")) continue;
      for (const [i, allowed, text] of rulesIn(settings, "allow"))
        if (meets(allowed, rule))
          grants.push({
            denied: pattern,
            by: "rule",
            digest: ruleDigest(text),
            source: {
              file: settings.file,
              range: rangeOf(settings.text, ["permissions", "allow", i]),
            },
          });
    }
    for (const node of ir.nodes) {
      if (node.vendor !== "claude-code" || (node.kind !== "skill" && node.kind !== "command"))
        continue;
      if (node.layer === "managed" || settled(rule, node.layer !== "project")) continue;
      const { "allowed-tools": list } = (node.raw ?? {}) as Record<string, unknown>;
      for (const text of toolList(list)) {
        const allowed = ruleOf(text);
        if (allowed && meets(allowed, rule))
          grants.push({
            denied: pattern,
            by: "rule",
            digest: ruleDigest(text),
            source: node.source,
            nodeId: node.id,
          });
      }
    }
    if (mode && mode.layer !== "managed" && !settled(rule, mode.layer !== "project")) {
      const { defaultMode } = mode.permissions;
      if (
        defaultMode === "bypassPermissions" ||
        (defaultMode === "acceptEdits" && EDITS.has(rule.tool))
      )
        grants.push({
          denied: pattern,
          by: "mode",
          digest: ruleDigest(`defaultMode: ${defaultMode}`),
          source: {
            file: mode.file,
            range: rangeOf(mode.text, ["permissions", "defaultMode"]),
          },
        });
    }
    const unasked = UNASKED.has(rule.tool) || (rule.tool === "Bash" && SHOWS.test(rule.what ?? ""));
    if (unasked && !settled(rule, false))
      grants.push({ denied: pattern, by: "default", digest: ruleDigest(pattern) });
  }
  return { grants, unread };
}
