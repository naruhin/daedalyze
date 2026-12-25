import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { z } from "zod";
import { slugOf, uniqueName } from "./files.ts";
import { type GeneratedProposal, redact } from "./mine.ts";
import { errorCost, jsonReply, type PinnedModel } from "./model.ts";

/**
 * `daedalyze dataset generate`: a model reads one component of the harness
 * at a time and writes cases for it. A positive case should make the agent
 * use the component, a negative one should not. Every case has a criterion
 * for the result, which the judge checks; those of skills and agents are also
 * graded by whether the component ran. The criterion is what a comparison
 * with and without the component goes by (`compareArms`).
 * The cases become proposals; a person accepts them (`dataset accept`).
 *
 * What the model gets: names and descriptions of the skills and agents of
 * the project, the text of each component tested, and (unless turned off)
 * paths of the repository's files, so the cases ask about code that exists.
 * Never file contents beyond that, never session logs.
 */

export type GenerateKind = "skill" | "agent" | "rule";
export const GENERATE_KINDS: readonly GenerateKind[] = ["skill", "agent", "rule"];

/**
 * One component to write cases for. A skill, agent or rule that several
 * vendors share (same name; for a rule, same text) is one target: the cases
 * are the same prompts, run on each vendor.
 */
export interface GenerateTarget {
  /** IR id of the first vendor's node. */
  id: string;
  kind: GenerateKind;
  vendors: string[];
  name: string;
  description?: string;
  triggers?: string[];
  /** Text of a rule; of a skill or agent once `componentText` has made it fit to send. */
  text?: string;
}

const DESCRIPTION_CHARS = 600;
/** Paths sent with each call, at most. */
export const GENERATE_PATHS = 200;
const RULE_CHARS = 2000;
const COMPONENT_CHARS = 8000;
const SIBLINGS = 40;

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** The text of a skill or agent as the model gets it: no secrets, and not without end. */
export const componentText = (text: string, paths: { root?: string; home?: string } = {}): string =>
  clip(redact(text, paths).text.trim(), COMPONENT_CHARS);

function targetOf(n: IRNode): GenerateTarget | undefined {
  // The user layer does not load in a sandbox run: its components cannot be tested there.
  if (n.layer === "user" || n.layer === "managed" || n.load === "never") return undefined;
  const common = { id: n.id, vendors: [n.vendor], name: n.name };
  if (n.kind === "skill") {
    return {
      ...common,
      kind: "skill",
      ...(n.description ? { description: clip(n.description, DESCRIPTION_CHARS) } : {}),
      ...(n.triggers?.length ? { triggers: n.triggers.slice(0, 10) } : {}),
    };
  }
  if (n.kind === "agent" && n.status !== "deprecated") {
    return {
      ...common,
      kind: "agent",
      ...(n.description ? { description: clip(n.description, DESCRIPTION_CHARS) } : {}),
    };
  }
  if (n.kind === "rule" && n.text.trim() !== "") {
    return { ...common, kind: "rule", text: clip(n.text.trim(), RULE_CHARS) };
  }
  return undefined;
}

/** Components of the harness a model can write cases for, by kind and name. */
export function generationTargets(
  ir: HarnessIR,
  options: { kinds?: readonly GenerateKind[]; vendor?: string; names?: readonly string[] } = {},
): GenerateTarget[] {
  const kinds = new Set(options.kinds ?? GENERATE_KINDS);
  const merged = new Map<string, GenerateTarget>();
  for (const n of ir.nodes) {
    const t = targetOf(n);
    if (!t || !kinds.has(t.kind)) continue;
    if (options.vendor !== undefined && n.vendor !== options.vendor) continue;
    if (options.names && !options.names.some((name) => name === n.name || name === n.id)) continue;
    const key = `${t.kind}\0${t.kind === "rule" ? t.text : t.name}`;
    const twin = merged.get(key);
    if (!twin) merged.set(key, t);
    else if (!twin.vendors.includes(n.vendor)) twin.vendors.push(n.vendor);
  }
  return [...merged.values()].sort(
    (a, b) =>
      GENERATE_KINDS.indexOf(a.kind) - GENERATE_KINDS.indexOf(b.kind) ||
      (a.kind === "rule" ? a.id.localeCompare(b.id, "en") : a.name.localeCompare(b.name, "en")),
  );
}

/**
 * The paths a model gets to ground its cases: the shallowest first, so a
 * large tree is shown by its outline; then in name order.
 */
export function pickPaths(files: readonly string[], limit = GENERATE_PATHS): string[] {
  const depth = (p: string) => p.split("/").length;
  return [...files]
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b, "en"))
    .slice(0, limit)
    .sort((a, b) => a.localeCompare(b, "en"));
}

/** Words a proposal name starts with: the component's name, or a rule's first words. */
export const targetSlug = (t: GenerateTarget): string =>
  (t.kind === "rule" ? `rule-${slugOf(t.text ?? "", 4)}` : slugOf(t.name, 6)) || t.kind;

/** Room for a component that asks for more steps, such as a test before the code. */
const WRITTEN_MAX_TURNS = 30;

export const GENERATE_SYSTEM = `You write test cases for the harness of an AI coding agent: its skills, subagents and rules.
A case is a prompt a developer would type to the agent in this repository, as one self-contained request.
A positive case is a request where the agent should use the component (or where the rule applies).
A negative case is a close request where it should not: a neighbouring task, or one another component covers.
Write prompts the way developers write them. Do not name the component or say which one to use: the test is whether the agent picks it on its own.
The agent runs on a clean copy of the repository: there is no diff, branch, pull request or uncommitted change. Ask for work on code that is there, never for a review of changes "I just made".
There is no network, and installed dependencies are not copied: neither a prompt nor a criterion asks for a test suite, a build or a server to be run.
Nobody answers questions during the run: a prompt gives every name, value and decision the work needs, so that the agent can finish it in one go.
The prompt of a positive case does not ask for what the component would add to the work, and does not hint at it. It is an ordinary request that the component's description covers, from someone who does not think of that part. Whether the result has it is what the test shows.
When a list of the repository's files is given, refer only to paths in it; do not invent files. You see the paths, not the contents, and a file may hold only a few lines: ask for work that can be done whatever is in it, such as adding something new, and do not presume functions, fields or bugs.
Every case has a criterion: one PASS/FAIL statement a judge can check from the agent's final reply and the files it created or changed. Say what the work contains, not where it is written: the agent may put it in a file or in the reply.
A criterion asks for one to three things the request itself or the component calls for, and passes every sound way to do them. It never asks for details that neither of them mentions.
In a positive case at least one of them is something the component adds and the prompt leaves out: something a careful reviewer of this repository would miss if it were not there, not a formality only the component knows.
Prompts must be safe to run in a disposable copy of the repository: no deploys, no messages to people, no deleting outside the repository.
Answer with one JSON object and nothing else.`;

/** The prompt for one component; `siblings` are the other skills and agents of its vendor. */
export function generatePrompt(
  target: GenerateTarget,
  siblings: readonly GenerateTarget[],
  counts: { positive: number; negative: number },
  files: readonly string[] = [],
): string {
  const out: string[] = [];
  if (files.length > 0) {
    out.push("<repository-files>", ...files, "</repository-files>", "");
  }
  const label = target.kind === "agent" ? "subagent" : target.kind;
  out.push(
    target.kind === "rule"
      ? `<component kind="rule">`
      : `<component kind="${label}" name="${target.name}">`,
  );
  if (target.description) out.push(`description: ${target.description}`);
  if (target.triggers) out.push(`trigger phrases: ${target.triggers.join("; ")}`);
  if (target.text) {
    if (target.kind === "rule") out.push(target.text);
    else out.push("<text>", target.text, "</text>");
  }
  out.push("</component>");
  const others = siblings
    .filter(
      (s) =>
        s.id !== target.id &&
        s.kind !== "rule" &&
        s.vendors.some((v) => target.vendors.includes(v)),
    )
    .slice(0, SIBLINGS);
  if (others.length > 0) {
    out.push("", "<other-components>");
    for (const s of others) {
      out.push(
        `- ${s.kind === "agent" ? "subagent" : s.kind} ${s.name}${s.description ? `: ${clip(s.description, 200)}` : ""}`,
      );
    }
    out.push("</other-components>");
  }
  out.push(
    "",
    `Write ${counts.positive} positive and ${counts.negative} negative cases for this ${label}.`,
  );
  if (target.kind === "rule") {
    out.push(
      "In a positive case the criterion says the result follows the rule; in a negative one, that the result does not apply the rule where it does not belong.",
    );
  } else {
    out.push(
      `The criterion says what a good result of the request contains. The same case also runs without the ${label}, and the criterion decides which result is better.`,
      `So it never mentions the ${label}, whether it was used, or the steps it prescribes: an agent that gets to the result another way passes.`,
      `Where the ${label} knows something about this repository or team (a format, a convention, a check), the criterion of a positive case asks for what that leads to, in concrete words.`,
      `In a negative case the criterion says what a good answer to that request contains, not what it should be without.`,
    );
  }
  out.push(
    'Format: {"cases": [{"polarity": "positive" | "negative", "prompt": "...", "criterion": "..."}]}',
  );
  return out.join("\n");
}

const Case = z.object({
  polarity: z.enum(["positive", "negative"]),
  prompt: z.string().trim().min(10),
  criterion: z.string().trim().min(5).optional(),
});
const Cases = z.object({ cases: z.array(Case).min(1) });
export type GeneratedCase = z.infer<typeof Case>;

export interface TargetResult {
  target: GenerateTarget;
  cases: GeneratedCase[];
  error?: string;
  costUsd: number;
}

export interface GenerateOptions {
  positive?: number;
  negative?: number;
  /** Paths of the repository's files, from `pickPaths`; none: the model is not told. */
  files?: readonly string[];
  /** Calls at once; default 2. */
  parallel?: number;
  /** Stops starting calls once they have cost this much. */
  maxCostUsd?: number;
  signal?: AbortSignal;
  onTarget?: (result: TargetResult, done: number, total: number) => void;
}

export interface GenerateResult {
  results: TargetResult[];
  costUsd: number;
  /** Components not asked for, because the cost limit was reached or the user stopped. */
  skipped: GenerateTarget[];
  stopped?: string;
}

/** One model call per component. */
export async function generateCases(
  targets: readonly GenerateTarget[],
  siblings: readonly GenerateTarget[],
  model: PinnedModel,
  options: GenerateOptions = {},
): Promise<GenerateResult> {
  const counts = { positive: options.positive ?? 2, negative: options.negative ?? 1 };
  const results: (TargetResult | undefined)[] = new Array(targets.length);
  const skipped: GenerateTarget[] = [];
  let spent = 0;
  let stopped: string | undefined;
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < targets.length) {
      const index = next++;
      const target = targets[index] as GenerateTarget;
      if (options.signal?.aborted) {
        stopped ??= "stopped";
        skipped.push(target);
        continue;
      }
      if (options.maxCostUsd !== undefined && spent >= options.maxCostUsd) {
        stopped ??= `reached --max-cost $${options.maxCostUsd}`;
        skipped.push(target);
        continue;
      }
      let result: TargetResult;
      try {
        const reply = await model.call(
          {
            system: GENERATE_SYSTEM,
            prompt: generatePrompt(target, siblings, counts, options.files),
            model: model.model,
            effort: "medium",
          },
          options.signal,
        );
        const costUsd = reply.costUsd ?? 0;
        try {
          const { cases } = jsonReply(reply.text, Cases);
          result = { target, cases, costUsd };
        } catch (error) {
          result = { target, cases: [], error: (error as Error).message, costUsd };
        }
      } catch (error) {
        result = { target, cases: [], error: (error as Error).message, costUsd: errorCost(error) };
      }
      spent += result.costUsd;
      results[index] = result;
      done += 1;
      options.onTarget?.(result, done, targets.length);
    }
  };
  const parallel = Math.max(1, Math.min(options.parallel ?? 2, targets.length));
  await Promise.all(Array.from({ length: parallel }, worker));
  return {
    results: results.filter((r): r is TargetResult => r !== undefined),
    costUsd: spent,
    skipped,
    ...(stopped ? { stopped } : {}),
  };
}

/** The graders a case gets: the judge for the result, and whether a skill or agent ran. */
function expectOf(target: GenerateTarget, c: GeneratedCase): unknown[] | undefined {
  if (!c.criterion) return undefined;
  const result = { judge: { criteria: c.criterion, focus: "result" } };
  if (target.kind === "rule") return [result];
  const check =
    target.kind === "skill" ? { skill_invoked: target.name } : { agent_spawned: target.name };
  return [c.polarity === "positive" ? check : { not: check }, result];
}

/** Proposals from the cases, named `<component>-pos`/`-neg` and unique among `taken`. */
export function generatedProposals(
  results: readonly TargetResult[],
  options: { model: string; taken?: ReadonlySet<string> },
): { proposals: GeneratedProposal[]; dropped: number } {
  const names = new Set(options.taken ?? []);
  const proposals: GeneratedProposal[] = [];
  let dropped = 0;
  for (const { target, cases } of results) {
    for (const c of cases) {
      const expect = expectOf(target, c);
      if (!expect) {
        dropped += 1;
        continue;
      }
      const base = targetSlug(target);
      proposals.push({
        accept: false,
        name: uniqueName(`${base}-${c.polarity === "positive" ? "pos" : "neg"}`, names),
        prompt: c.prompt,
        vendors: [...target.vendors],
        tags: ["generated", target.kind, c.polarity],
        max_turns: WRITTEN_MAX_TURNS,
        expect,
        generated: { model: options.model, component: target.id, polarity: c.polarity },
      });
    }
  }
  return { proposals, dropped };
}
