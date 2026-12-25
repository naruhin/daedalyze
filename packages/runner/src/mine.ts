import type { TraceEvent } from "@daedalyze/ir";
import { parse as parseYaml, stringify } from "yaml";
import { slugOf, uniqueName } from "./files.ts";
import { normalizeScenario, Scenario } from "./scenario.ts";

/**
 * `daedalyze dataset mine`: scenario proposals from prompts of past sessions.
 * Prompts are filtered, stripped of secrets and personal paths, merged when
 * they repeat, and written to a proposals file. Nothing enters a dataset
 * until a person marks it accepted (`dataset accept`).
 */

export interface PromptCandidate {
  vendor: string;
  sessionId: string;
  turn: number;
  ts: string;
  text: string;
  /** Events of the prompt's turn with `refs` bound to the harness. */
  events?: readonly TraceEvent[];
}

export interface MineOptions {
  /** `first`: only the opening prompt of each session (later ones lean on the conversation). */
  turns?: "first" | "all";
  /** Shorter prompts ("ok", "go on") are not scenarios. */
  minChars?: number;
  /** At most this many proposals, newest first. */
  limit?: number;
  /** Paths to cut out of the text: the repository becomes relative, the home `~`. */
  root?: string;
  home?: string;
  /** Prompts of scenarios the repository already has. */
  existing?: readonly string[];
  /** Names already taken in the target dataset. */
  taken?: ReadonlySet<string>;
}

/** What every proposal has; `dataset accept` reads only these and the origin. */
export interface ProposalBase {
  accept: boolean;
  name: string;
  prompt: string;
  vendors: string[];
  tags?: string[];
  max_turns?: number;
  expect: unknown[];
}

/** A proposal mined from a past session. */
export interface Proposal extends ProposalBase {
  /** Graders from what the session did; a starting point, to be reviewed. */
  expect: unknown[];
  origin: { vendor: string; session: string; turn: number; ts: string };
  /** How many prompts were merged into this one. */
  seen: number;
  /** Kinds of text that were cut out. */
  redacted: string[];
}

export interface MineSummary {
  proposals: Proposal[];
  skipped: { short: number; later: number; duplicate: number; existing: number; limit: number };
}

// ---------- redaction ----------

const SECRETS: { kind: string; re: RegExp; keep?: (m: string, ...g: string[]) => string }[] = [
  {
    kind: "private-key",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  { kind: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{10,}/g },
  { kind: "openai-key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g },
  { kind: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { kind: "aws-key", re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { kind: "slack-token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "google-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  {
    kind: "bearer",
    re: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]{16,}=*/g,
    keep: (_m, scheme) => `${scheme} [REDACTED:bearer]`,
  },
  {
    kind: "url-credentials",
    re: /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]+):([^\s@/]+)@/gi,
    keep: (_m, scheme, user) => `${scheme}${user}:[REDACTED:url-credentials]@`,
  },
  {
    kind: "assignment",
    re: /\b((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|auth)[A-Za-z_]*)(\s*[:=]\s*)(["']?)(?!Bearer\b|Basic\b|\[REDACTED)([^\s"']{6,})\3/gi,
    keep: (_m, key, sep, quote) => `${key}${sep}${quote}[REDACTED:assignment]${quote}`,
  },
  { kind: "email", re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
];

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A path with either slash, case-insensitive for a Windows drive path. */
function pathPattern(path: string): RegExp {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]+/).map(escapeRe);
  // Only the whole directory: `/repo` must not match the start of `/repository`.
  return new RegExp(
    `${parts.join("[\\\\/]+")}(?:[\\\\/]+|(?![\\w.-]))`,
    /^[a-z]:/i.test(trimmed) ? "gi" : "g",
  );
}

/** Cuts secrets, e-mail addresses and the user's paths out of a prompt. */
export function redact(
  text: string,
  options: { root?: string; home?: string } = {},
): { text: string; kinds: string[] } {
  const kinds = new Set<string>();
  let out = text;
  for (const { kind, re, keep } of SECRETS) {
    out = out.replace(re, (...args: unknown[]) => {
      kinds.add(kind);
      const groups = args.slice(1, -2) as string[];
      return keep ? keep(args[0] as string, ...groups) : `[REDACTED:${kind}]`;
    });
  }
  if (options.root) {
    const re = pathPattern(options.root);
    if (re.test(out)) kinds.add("repository-path");
    out = out.replace(pathPattern(options.root), "./");
  }
  if (options.home) {
    const re = pathPattern(options.home);
    if (re.test(out)) kinds.add("home-path");
    out = out.replace(pathPattern(options.home), "~/");
  }
  return { text: out, kinds: [...kinds].sort() };
}

// ---------- duplicates ----------

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const words = (text: string) => new Set(normalize(text).split(" ").filter(Boolean));

function similar(a: Set<string>, b: Set<string>): boolean {
  if (a.size < 4 || b.size < 4) return false;
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return common / (a.size + b.size - common) >= 0.85;
}

// ---------- suggested graders ----------

/** Graders for the components that fired in the turn and belong to the harness. */
export function observedGraders(events: readonly TraceEvent[] = []): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<string>();
  const add = (key: string, value: string) => {
    if (seen.has(`${key}\0${value}`)) return;
    seen.add(`${key}\0${value}`);
    out.push({ [key]: value });
  };
  for (const e of events) {
    // Bound to a component of the config: built-ins and missing names are left out.
    if (e.refs.length === 0) continue;
    if (e.type === "skill.invoked" && e.by !== "user") add("skill_invoked", e.skill);
    else if (e.type === "agent.spawned") add("agent_spawned", e.agent.replace(/#.*$/, ""));
    else if (e.type === "hook.fired" && e.decision === "block")
      add("hook_fired", e.hookName ?? e.rawEvent);
  }
  return out;
}

// ---------- proposals ----------

export function propose(
  candidates: readonly PromptCandidate[],
  options: MineOptions = {},
): MineSummary {
  const minChars = options.minChars ?? 20;
  const skipped = { short: 0, later: 0, duplicate: 0, existing: 0, limit: 0 };
  const existing = (options.existing ?? []).map(words);
  const existingKeys = new Set((options.existing ?? []).map(normalize));
  const names = new Set(options.taken ?? []);
  const kept: { proposal: Proposal; words: Set<string>; key: string }[] = [];
  // Newest first, so the limit keeps recent work and a repeat counts toward the newest.
  const ordered = [...candidates].sort((a, b) => b.ts.localeCompare(a.ts));
  for (const c of ordered) {
    if ((options.turns ?? "first") === "first" && c.turn !== 1) {
      skipped.later++;
      continue;
    }
    const { text, kinds } = redact(c.text.trim(), options);
    if (text.trim().length < minChars) {
      skipped.short++;
      continue;
    }
    const key = normalize(text);
    const w = words(text);
    if (existingKeys.has(key) || existing.some((e) => similar(e, w))) {
      skipped.existing++;
      continue;
    }
    const twin = kept.find((k) => k.key === key || similar(k.words, w));
    if (twin) {
      twin.proposal.seen++;
      if (!twin.proposal.vendors.includes(c.vendor)) twin.proposal.vendors.push(c.vendor);
      skipped.duplicate++;
      continue;
    }
    kept.push({
      key,
      words: w,
      proposal: {
        accept: false,
        name: "",
        prompt: text,
        vendors: [c.vendor],
        expect: observedGraders(c.events),
        origin: { vendor: c.vendor, session: c.sessionId, turn: c.turn, ts: c.ts },
        seen: 1,
        redacted: kinds,
      },
    });
  }
  const limit = options.limit ?? 50;
  skipped.limit = Math.max(0, kept.length - limit);
  const proposals = kept.slice(0, limit).map((k) => k.proposal);
  for (const p of proposals) p.name = uniqueName(slugOf(p.prompt), names);
  return { proposals, skipped };
}

/** A proposal a model wrote from the harness (`dataset generate`). */
export interface GeneratedProposal extends ProposalBase {
  generated: {
    model: string;
    /** IR id of the component the case tests. */
    component: string;
    /** Positive: the case should use the component; negative: it should not. */
    polarity: "positive" | "negative";
  };
}

export type AnyProposal = Proposal | GeneratedProposal;

export interface ProposalsFile {
  /** Dataset accepted scenarios go to. */
  dataset: string;
  created: string;
  proposals: AnyProposal[];
}

const GENERATED_HEADER = `Scenario proposals from daedalyze dataset generate.

A model wrote these cases from the harness: a positive case should make the
agent use the component, a negative one should not. Models miss: read each
prompt and its expect before you keep it, and fix what is off.

Set accept: true on the proposals to keep and edit them as you like. Then run
  daedalyze dataset accept <this file>
Accepted proposals become files in .daedalyze/scenarios/<dataset>/ and leave
this file.`;

const HEADER = `Scenario proposals from daedalyze dataset mine.

This file holds prompt text from your past sessions. Secrets, e-mail addresses
and your paths were cut out where recognised; read each prompt before you
share or commit this file.

Set accept: true on the proposals to keep and edit them as you like: prompt,
expect (graders seen in the session, a starting point), vendors. Then run
  daedalyze dataset accept <this file>
Accepted proposals become files in .daedalyze/scenarios/<dataset>/ and leave
this file.`;

export function proposalsYaml(file: ProposalsFile): string {
  const generated = file.proposals.length > 0 && file.proposals.every((p) => "generated" in p);
  const head = (generated ? GENERATED_HEADER : HEADER)
    .split("\n")
    .map((l) => `# ${l}`.trimEnd())
    .join("\n");
  return `${head}\n${stringify(file, { lineWidth: 100, blockQuote: "literal" })}`;
}

export interface AcceptedScenario {
  name: string;
  /** Fields of the scenario file. */
  data: Record<string, unknown>;
  comment: string;
  /** The proposal as it was in the file, to put back if it cannot be written. */
  proposal: AnyProposal;
}

/**
 * Splits a proposals file into scenarios to write and proposals to keep.
 * An accepted proposal that is not a valid scenario stays, with the reason.
 */
export function acceptProposals(
  text: string,
  all = false,
): {
  dataset: string;
  accepted: AcceptedScenario[];
  rest: ProposalsFile;
  errors: { name: string; message: string }[];
} {
  const file = parseYaml(text) as Partial<ProposalsFile> | null;
  if (!file || !Array.isArray(file.proposals)) {
    throw new Error("not a proposals file: no proposals list");
  }
  const dataset = typeof file.dataset === "string" && file.dataset ? file.dataset : "mined";
  const accepted: AcceptedScenario[] = [];
  const rest: AnyProposal[] = [];
  const errors: { name: string; message: string }[] = [];
  for (const p of file.proposals as (ProposalBase & Partial<Proposal & GeneratedProposal>)[]) {
    if (!(all || p.accept === true)) {
      rest.push(p as AnyProposal);
      continue;
    }
    const data: Record<string, unknown> = {
      name: p.name,
      prompt: p.prompt,
      ...(Array.isArray(p.tags) && p.tags.length > 0 ? { tags: p.tags } : {}),
      ...(Array.isArray(p.vendors) && p.vendors.length > 0 ? { vendors: p.vendors } : {}),
      ...(p.max_turns !== undefined ? { max_turns: p.max_turns } : {}),
      expect: p.expect ?? [],
    };
    const result = Scenario.safeParse(normalizeScenario(data, String(p.name)));
    if (!result.success) {
      errors.push({
        name: String(p.name),
        message: result.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; "),
      });
      rest.push(p as AnyProposal);
      continue;
    }
    const o = p.origin;
    const g = p.generated;
    const created = String(file.created ?? "").slice(0, 10);
    accepted.push({
      name: result.data.name,
      data,
      proposal: p as AnyProposal,
      comment: g
        ? `Generated by ${g.model} as a ${g.polarity} case of ${g.component}${created ? ` (${created})` : ""}; reviewed on acceptance.`
        : o
          ? `Mined from ${o.vendor} session ${o.session}, turn ${o.turn} (${o.ts.slice(0, 10)}).`
          : "Mined from a past session.",
    });
  }
  return {
    dataset,
    accepted,
    rest: { dataset, created: String(file.created ?? ""), proposals: rest },
    errors,
  };
}
