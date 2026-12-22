import { createHash } from "node:crypto";
import type { Edge, InstructionNode, RuleNode } from "@daedalyze/ir";

/** How sure the extractor is that a list item is a requirement and not reference material. */
export type RuleConfidence = "high" | "low";

/** `strict` keeps `high` rules only; `all` keeps every extracted list item. */
export type RuleMode = "strict" | "all";

export interface RuleOptions {
  /** Default `strict`. */
  mode?: RuleMode;
  /** Extra directive markers, added to `DEFAULT_RULE_MARKERS`. */
  markers?: readonly string[];
}

export interface ExtractedRule {
  text: string;
  /** 1-based inclusive line range in the file. */
  range: [number, number];
  confidence: RuleConfidence;
  /** Why the confidence was given, e.g. `marker:never`, `imperative:run`, `definition`. */
  signal: string;
}

/** Words that make a list item a requirement wherever they appear in it. */
export const DEFAULT_RULE_MARKERS: readonly string[] = [
  "must",
  "never",
  "always",
  "do not",
  "don't",
  "should",
  "only",
  "avoid",
  "всегда",
  "никогда",
  "нельзя",
  "запрещено",
  "должен",
  "должна",
  "должно",
  "должны",
  "нужно",
  "обязательно",
];

/**
 * English verbs whose base form opens an imperative list item ("Run tests
 * before a commit"). An item that starts with one of them is a requirement
 * even without a marker word. Words that mostly open references ("See") are
 * left out on purpose.
 */
const IMPERATIVE_VERBS = new Set(
  (
    "add annotate ask build bump call check cite close commit confirm consult create declare " +
    "delegate delete describe document encode ensure escape exclude explain export fix follow " +
    "format handle import include keep label leave limit lint list log make mark merge mock " +
    "move name open pass pin place prefer prefix push put quote read rebase record refer " +
    "regenerate remove rename reply report require respond retry return reuse review run " +
    "sanitize save set sort split start stop store stub test throw treat update use validate " +
    "verify wait wrap write"
  ).split(" "),
);

/** Common Russian imperatives that the suffix test below does not catch. */
const RU_IMPERATIVES = new Set(
  (
    "пиши держи запусти проверь оставь добавь удали обнови укажи клади ставь сохрани " +
    "согласуй сверь спроси следи веди отвечай"
  ).split(" "),
);

/** Suffixes of Russian imperatives: используй, запускай, делайте, пишите, убедись, старайся. */
const RU_IMPERATIVE_SUFFIX = /(?:ай|яй|уй|юй|ей|йте|ите|ьте|ись|итесь|ьтесь|айся|яйся|ейся)$/u;

const BULLET = /^(?:[-*+]|\d+[.)])\s+(.+)$/;
const NUMBERED = /^\d+[.)]\s/;
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
/** Sections whose numbered items are procedure steps, not standing rules. */
const PROCEDURAL_HEADING =
  /(?<![\p{L}\p{N}])(?:steps?|procedure|verification|verify|шаги|шаг|проверка)(?![\p{L}\p{N}])/iu;

/** `**Label**: value`, `**Label:** value`, `__Label__: value`. */
const DEFINITION = /^(?:\*\*[^*]+?(?:\*\*\s*:|:\*\*)|__[^_]+?(?:__\s*:|:__))/u;
/** One or more inline code spans and nothing else. */
const CODE_ONLY = /^(?:`[^`]+`[\s,;.]*)+$/u;
/** A Markdown link, an autolink or a bare URL, with optional trailing punctuation. */
const LINK_ONLY = /^(?:\[[^\]]*\]\([^)]*\)|<[^>\s]+>|https?:\/\/\S+)[\s.,;]*$/u;
/** A file path: `src/x.ts`, `./docs/`, `~/notes.md`, `README.md`. */
const PATH_ONLY = /^(?:[~.]?\/)?[\w.@-]+(?:\/[\w.@-]*)+$|^[\w.@-]+\.[A-Za-z0-9]{1,6}$/u;

const markerCache = new Map<string, RegExp>();

function markerPattern(markers: readonly string[]): RegExp {
  const key = markers.join("\u0000");
  let pattern = markerCache.get(key);
  if (!pattern) {
    const alternatives = [...markers]
      .map((marker) => marker.trim().toLowerCase())
      .filter((marker) => marker !== "")
      .sort((a, b) => b.length - a.length)
      .map((marker) =>
        marker
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          .replace(/\s+/g, "\\s+")
          .replace(/'/g, "['’]"),
      );
    pattern = new RegExp(
      `(?<![\\p{L}\\p{N}_])(${alternatives.join("|")})(?![\\p{L}\\p{N}_])`,
      "iu",
    );
    markerCache.set(key, pattern);
  }
  return pattern;
}

/** First word of an item with emphasis, checkboxes and a leading "Не"/"No" handled. */
function leadingWords(text: string): string[] {
  return text
    .replace(/^\[[ xX]\]\s*/, "")
    .replace(/[*_`~]/g, "")
    .trim()
    .toLowerCase()
    .split(/[^\p{L}\p{N}'’-]+/u)
    .filter((word) => word !== "");
}

/**
 * Decides whether a list item is a requirement (`high`) or reference material
 * (`low`). Deterministic and offline; model-assisted classification belongs to
 * the `--deep` lint set.
 *
 * 1. An item that is only a path, a link or code is `low`.
 * 2. A definition `**Label**: value` is `low`, whatever the value says.
 * 3. A directive marker anywhere (`must`, `never`, `нельзя`, ...) makes it `high`.
 * 4. An imperative verb at the start (`Run ...`, `Используй ...`, `Не ...`, `No ...`)
 *    makes it `high`.
 * 5. Anything else is `low`.
 */
export function classifyRule(
  text: string,
  extraMarkers: readonly string[] = [],
): { confidence: RuleConfidence; signal: string } {
  const trimmed = text.trim();
  if (CODE_ONLY.test(trimmed)) return { confidence: "low", signal: "code" };
  if (LINK_ONLY.test(trimmed)) return { confidence: "low", signal: "link" };
  if (PATH_ONLY.test(trimmed)) return { confidence: "low", signal: "path" };
  if (DEFINITION.test(trimmed)) return { confidence: "low", signal: "definition" };

  const marker = markerPattern([...DEFAULT_RULE_MARKERS, ...extraMarkers]).exec(trimmed);
  if (marker) {
    return {
      confidence: "high",
      signal: `marker:${(marker[1] ?? "").toLowerCase().replace(/\s+/g, " ").replace(/’/g, "'")}`,
    };
  }

  const [first, second] = leadingWords(trimmed);
  if (first !== undefined) {
    if ((first === "не" || first === "no") && second !== undefined) {
      return { confidence: "high", signal: `imperative:${first}` };
    }
    if (IMPERATIVE_VERBS.has(first) || RU_IMPERATIVES.has(first)) {
      return { confidence: "high", signal: `imperative:${first}` };
    }
    if (/^[а-яё]+$/u.test(first) && first.length > 3 && RU_IMPERATIVE_SUFFIX.test(first)) {
      return { confidence: "high", signal: `imperative:${first}` };
    }
  }
  return { confidence: "low", signal: "no-marker" };
}

/**
 * Extracts candidate rules from an instruction body: every top-level list
 * item with its indented continuation lines. Fenced code is skipped, and so
 * are numbered items under a heading such as "Steps", "Шаги" or
 * "Verification": those are procedure steps. Each item is classified with
 * `classifyRule`; filtering by confidence is up to `rulesOf`.
 *
 * Granularity (list item vs paragraph vs model-assisted) is an open question
 * in the spec.
 */
export function extractRules(
  body: string,
  bodyStartLine = 1,
  options: Pick<RuleOptions, "markers"> = {},
): ExtractedRule[] {
  const rules: ExtractedRule[] = [];
  let current: { parts: string[]; start: number; end: number } | null = null;
  let inFence = false;
  /** Heading stack: level and whether that section is procedural. */
  const headings: { level: number; procedural: boolean }[] = [];

  const flush = (): void => {
    if (current) {
      const text = current.parts.join(" ");
      rules.push({
        text,
        range: [current.start, current.end],
        ...classifyRule(text, options.markers),
      });
      current = null;
    }
  };

  body.split("\n").forEach((rawLine, index) => {
    const line = rawLine.replace(/\r$/, "");
    const lineNo = bodyStartLine + index;

    if (FENCE.test(line)) {
      inFence = !inFence;
      flush();
      return;
    }
    if (inFence) return;

    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const level = (heading[1] ?? "#").length;
      while (headings.length > 0 && (headings.at(-1)?.level ?? 0) >= level) headings.pop();
      headings.push({ level, procedural: PROCEDURAL_HEADING.test(heading[2] ?? "") });
      return;
    }

    const bullet = BULLET.exec(line);
    if (bullet) {
      flush();
      if (NUMBERED.test(line) && headings.some((h) => h.procedural)) return;
      current = { parts: [(bullet[1] ?? "").trim()], start: lineNo, end: lineNo };
      return;
    }
    if (current && /^\s+\S/.test(line) && !BULLET.test(line.trim())) {
      current.parts.push(line.trim());
      current.end = lineNo;
      return;
    }
    flush();
  });
  flush();
  return rules;
}

/** Whitespace- and case-insensitive form used for rule identity. */
export function normalizeRuleText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Stable rule id from the normalised text. When the wording of a rule changes,
 * its id changes and checks bound to the old id become stale, by design.
 */
export function ruleHash(text: string): string {
  return createHash("sha1").update(normalizeRuleText(text)).digest("hex").slice(0, 12);
}

/**
 * Rule nodes for an instruction plus the `contains` edges that attach them.
 * In `strict` mode (the default) only `high` rules are kept. Every node
 * carries `ext.ruleConfidence` and `ext.ruleSignal`.
 */
export function rulesOf(
  instruction: InstructionNode,
  body: string,
  bodyStartLine: number,
  options: RuleOptions = {},
): { nodes: RuleNode[]; edges: Edge[] } {
  const mode = options.mode ?? "strict";
  const extracted = extractRules(body, bodyStartLine, options).filter(
    (rule) => mode === "all" || rule.confidence === "high",
  );
  return ruleNodes(instruction, extracted);
}

/**
 * Rule nodes from already chosen rules, e.g. a `constraints` list declared in
 * frontmatter. The parent may be any node; the rule takes its vendor, layer,
 * file and load mode, and is attached with a `contains` edge.
 */
export function ruleNodes(
  parent: Pick<InstructionNode, "id" | "vendor" | "layer" | "name" | "source" | "load">,
  rules: readonly ExtractedRule[],
): { nodes: RuleNode[]; edges: Edge[] } {
  const nodes: RuleNode[] = [];
  const edges: Edge[] = [];
  const seen = new Set<string>();

  for (const rule of rules) {
    const hash = ruleHash(rule.text);
    const id = `${parent.vendor}:rule:${parent.layer}:${parent.name}#${hash}`;
    if (seen.has(id)) continue;
    seen.add(id);
    nodes.push({
      id,
      kind: "rule",
      name: rule.text.length > 60 ? `${rule.text.slice(0, 57)}...` : rule.text,
      vendor: parent.vendor,
      layer: parent.layer,
      source: { file: parent.source.file, range: rule.range },
      load: parent.load,
      raw: null,
      ext: { ruleConfidence: rule.confidence, ruleSignal: rule.signal },
      text: rule.text,
    });
    edges.push({ type: "contains", from: parent.id, to: id });
  }
  return { nodes, edges };
}
