import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { parse as parseYaml, stringify } from "yaml";
import { z } from "zod";
import { slugOf, uniqueName } from "./files.ts";
import { errorCost, jsonReply, type PinnedModel } from "./model.ts";
import {
  bindRuleChecks,
  normalizeRuleCheck,
  RULE_CHECK_NAME,
  RULES_DIR,
  type RuleCheck,
  RuleCheckFile,
  ruleNodes,
} from "./rules.ts";

/**
 * `daedalyze rules suggest`: a model reads the text of a rule and proposes a
 * check for it, deterministic where the trace can show it and a judge
 * criterion where it cannot. One call per rule and vendor: tool names
 * differ between vendors. The model gets the rule's text, the grader
 * catalogue and the vendor's built-in tool names; nothing else. Proposals
 * become files in `.daedalyze/rules/` only after `rules accept`.
 */

type RuleNode = Extract<IRNode, { kind: "rule" }>;

export interface VendorTool {
  name: string;
  shell?: boolean;
  about: string;
}

/** Rules without a check, of one vendor or all. */
export function uncheckedRules(
  ir: HarnessIR,
  checks: ReadonlyMap<string, RuleCheck>,
  options: { vendor?: string; all?: boolean } = {},
): RuleNode[] {
  const bound = bindRuleChecks(ir, checks);
  return ruleNodes(ir).filter(
    (n) =>
      (options.vendor === undefined || n.vendor === options.vendor) &&
      (options.all || !bound.has(n.id)),
  );
}

export const SUGGEST_SYSTEM = `You write automatic checks for the rules of an AI coding agent's harness.
After each run of the agent, a check looks at the run's trace (tool calls with their inputs, files created, the final reply) and passes or fails.
Prefer a deterministic check over the trace. Use a judge criterion only for a rule the trace cannot show, and phrase it so it can be decided from the final reply alone.
When the rule matters only in some runs (only when the agent commits, only when it edits files under src/api), add "applies": a deterministic grader that passes exactly in those runs. The check counts only where applies passes.
When no check of one run can tell whether the rule was followed, answer {"skip": "<why>"}.
Answer with one JSON object and nothing else.`;

const CATALOGUE = `Graders (YAML short forms, written as JSON):
- {"tool_used": "<Tool>"} or {"tool_used": "<Tool>(<command pattern>)"}: a call of the tool. The pattern matches the shell command of a shell tool; * is any text; a trailing " *" also matches the bare command.
- {"tool_used": {"tool": "<Tool>", "input_match": "<regex over the JSON input>", "min": 1, "max": 3}}
- {"tool_order": {"before": "<tool ref>", "after": "<tool ref>"}}: the first call of before comes before the first call of after.
- {"file_exists": "<glob>"}: a file matching the glob was created in the run.
- {"regex": {"pattern": "<regex>", "target": <target>, "match": "contains" | "not_contains"}}. Targets: "last_message" (the final reply), "changed_files" (the contents of every file the agent created or changed; use it to look at code the agent wrote), "files" (only the paths of the files the agent created, one per line, no contents), {"source": "file", "path": "<path>"} (the contents of one file after the run).
- {"skill_invoked": "<skill>"}, {"agent_spawned": "<agent>"}, {"hook_fired": "<Event>[:<matcher>]"}
- {"not": <grader>}: the grader does not pass.
- {"judge": "<PASS/FAIL criterion over the agent's final reply>"} (check only, never in applies)`;

export function suggestPrompt(rule: RuleNode, tools: readonly VendorTool[]): string {
  const out = [`<rule file="${rule.source.file}">`, rule.text.trim(), "</rule>", "", CATALOGUE];
  if (tools.length > 0) {
    out.push("", `Built-in tools of this agent (${rule.vendor}), as named in the trace:`);
    for (const t of tools)
      out.push(`- ${t.name}: ${t.about}${t.shell ? " (shell; use the command pattern)" : ""}`);
  }
  out.push(
    "",
    'Format: {"applies": <grader, optional>, "check": <grader>, "why": "<one sentence>"} or {"skip": "<why>"}',
  );
  return out.join("\n");
}

const Reply = z.union([
  z.object({ skip: z.string() }),
  z.object({
    applies: z.unknown().optional(),
    check: z.unknown(),
    why: z.string().default(""),
  }),
]);

export interface RuleCheckProposal {
  accept: boolean;
  name: string;
  /** Fragment of the rule's text the check binds to. */
  rule: string;
  vendors: string[];
  why: string;
  applies?: unknown;
  check: unknown;
  generated: { model: string; rule: string };
}

export interface SuggestResult {
  rule: RuleNode;
  proposal?: RuleCheckProposal;
  skipped?: string;
  error?: string;
  costUsd: number;
}

/** The start of a rule's text, cut at a word, as the fragment a check binds to. */
export function ruleFragment(text: string, max = 100): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).trim();
}

/** One model call per rule. */
export async function suggestChecks(
  rules: readonly RuleNode[],
  toolsOf: (vendor: string) => readonly VendorTool[],
  model: PinnedModel,
  options: {
    taken?: ReadonlySet<string>;
    maxCostUsd?: number;
    signal?: AbortSignal;
    onRule?: (result: SuggestResult, done: number, total: number) => void;
  } = {},
): Promise<{ results: SuggestResult[]; costUsd: number; notAsked: RuleNode[] }> {
  const names = new Set(options.taken ?? []);
  const results: SuggestResult[] = [];
  const notAsked: RuleNode[] = [];
  let spent = 0;
  for (const rule of rules) {
    if (
      options.signal?.aborted ||
      (options.maxCostUsd !== undefined && spent >= options.maxCostUsd)
    ) {
      notAsked.push(rule);
      continue;
    }
    let result: SuggestResult;
    try {
      const reply = await model.call(
        {
          system: SUGGEST_SYSTEM,
          prompt: suggestPrompt(rule, toolsOf(rule.vendor)),
          model: model.model,
          effort: "medium",
        },
        options.signal,
      );
      const costUsd = reply.costUsd ?? 0;
      try {
        const answer = jsonReply(reply.text, Reply);
        if ("skip" in answer) result = { rule, skipped: answer.skip, costUsd };
        else {
          const fragment = ruleFragment(rule.text);
          const data = {
            rule: fragment,
            vendors: [rule.vendor],
            ...(answer.applies !== undefined && answer.applies !== null
              ? { applies: answer.applies }
              : {}),
            check: answer.check,
          };
          const valid = RuleCheckFile.safeParse(normalizeRuleCheck(data));
          if (!valid.success) {
            const why = valid.error.issues
              .slice(0, 2)
              .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
              .join("; ");
            result = { rule, error: `the proposed check is not valid: ${why}`, costUsd };
          } else {
            const base = slugOf(fragment, 5) || "rule";
            const name = uniqueName(
              rule.vendor === "claude-code" ? base : `${base}-${rule.vendor}`,
              names,
            );
            result = {
              rule,
              costUsd,
              proposal: {
                accept: false,
                name: RULE_CHECK_NAME.test(name) ? name : uniqueName("rule", names),
                rule: fragment,
                vendors: [rule.vendor],
                why: answer.why,
                ...(data.applies !== undefined ? { applies: data.applies } : {}),
                check: data.check,
                generated: { model: model.model, rule: rule.id },
              },
            };
          }
        }
      } catch (error) {
        result = { rule, error: (error as Error).message, costUsd };
      }
    } catch (error) {
      result = { rule, error: (error as Error).message, costUsd: errorCost(error) };
    }
    spent += result.costUsd;
    results.push(result);
    options.onRule?.(result, results.length, rules.length);
  }
  return { results, costUsd: spent, notAsked };
}

// ---------- files ----------

export interface RuleProposalsFile {
  created: string;
  proposals: RuleCheckProposal[];
}

const HEADER = `Rule check proposals from daedalyze rules suggest.

A model wrote these checks from the text of each rule. Read each one: does
check pass exactly when the rule is followed, and applies (if any) only in
runs where the rule matters? Fix what is off, set accept: true, then run
  daedalyze rules accept <this file>
Accepted checks become files in ${RULES_DIR}/ and leave this file.`;

export function ruleProposalsYaml(file: RuleProposalsFile): string {
  const head = HEADER.split("\n")
    .map((l) => `# ${l}`.trimEnd())
    .join("\n");
  return `${head}\n${stringify(file, { lineWidth: 100 })}`;
}

/** The text of a check file. */
export function ruleCheckYaml(data: Record<string, unknown>, comment: string): string {
  return `# ${comment}\n${stringify(data, { lineWidth: 100 })}`;
}

/** Splits a rule proposals file into checks to write and proposals to keep. */
export function acceptRuleProposals(
  text: string,
  all = false,
): {
  accepted: {
    name: string;
    data: Record<string, unknown>;
    comment: string;
    proposal: RuleCheckProposal;
  }[];
  rest: RuleProposalsFile;
  errors: { name: string; message: string }[];
} {
  const file = parseYaml(text) as Partial<RuleProposalsFile> | null;
  if (!file || !Array.isArray(file.proposals)) {
    throw new Error("not a rule proposals file: no proposals list");
  }
  const accepted: ReturnType<typeof acceptRuleProposals>["accepted"] = [];
  const rest: RuleCheckProposal[] = [];
  const errors: { name: string; message: string }[] = [];
  for (const p of file.proposals) {
    if (!(all || p.accept === true)) {
      rest.push(p);
      continue;
    }
    const name = String(p.name ?? "");
    const data: Record<string, unknown> = {
      ...(p.why ? { description: p.why } : {}),
      rule: p.rule,
      ...(Array.isArray(p.vendors) && p.vendors.length > 0 ? { vendors: p.vendors } : {}),
      ...(p.applies !== undefined ? { applies: p.applies } : {}),
      check: p.check,
    };
    const valid = RuleCheckFile.safeParse(normalizeRuleCheck(data));
    const problem = !RULE_CHECK_NAME.test(name)
      ? `${name || "(no name)"} is not a usable check name`
      : valid.success
        ? undefined
        : valid.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    if (problem) {
      errors.push({ name, message: problem });
      rest.push(p);
      continue;
    }
    const g = p.generated;
    accepted.push({
      name,
      data,
      proposal: p,
      comment: g
        ? `Suggested by ${g.model} for ${g.rule}${file.created ? ` (${String(file.created).slice(0, 10)})` : ""}; reviewed on acceptance.`
        : "Suggested by a model; reviewed on acceptance.",
    });
  }
  return { accepted, rest: { created: String(file.created ?? ""), proposals: rest }, errors };
}
