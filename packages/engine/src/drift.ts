import { CONFIG_FILE, ConfigError, type DaedalyzeConfig } from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode, SourceRef } from "@daedalyze/ir";
import { z } from "zod";
import { nodeText, type SourceReader, wordsIn } from "./content.ts";
import type { LintLevel } from "./lint.ts";

/**
 * `drift` section of `.daedalyze/config.yaml`: corrections of the
 * automatic matching, by node id.
 *
 * ```yaml
 * drift:
 *   match:   [[claude-code:agent:project:code-reviewer, codex:agent:project:reviewer]]
 *   unmatch: [[claude-code:rule:project:CLAUDE.md#12, codex:rule:project:AGENTS.md#7]]
 *   single:  [claude-code:command:project:release-notes]
 * ```
 */
export const DriftConfig = z
  .object({
    /** Pairs to match whatever the names and texts say. */
    match: z.array(z.tuple([z.string(), z.string()])).default([]),
    /** Pairs never to match, for wrong guesses. */
    unmatch: z.array(z.tuple([z.string(), z.string()])).default([]),
    /** Components meant for one vendor only: listed, but not reported. */
    single: z.array(z.string()).default([]),
    /** Lowest text similarity (0..1) for a match by text. */
    similarity: z.number().min(0).max(1).default(0.6),
  })
  .prefault({});
export type DriftConfig = z.infer<typeof DriftConfig>;

export function driftConfig(config: DaedalyzeConfig): DriftConfig {
  const result = DriftConfig.safeParse((config as Record<string, unknown>).drift ?? {});
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `drift.${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new ConfigError(CONFIG_FILE, issues);
  }
  return result.data;
}

/**
 * Groups of kinds compared with each other. A Claude Code command and a Codex
 * skill do the same job, so they are one family.
 */
const FAMILIES: Record<string, readonly IRNode["kind"][]> = {
  instruction: ["instruction"],
  rule: ["rule"],
  skill: ["skill", "command"],
  agent: ["agent"],
  hook: ["hook"],
  mcpServer: ["mcpServer"],
};
const familyOf = (kind: IRNode["kind"]) =>
  Object.keys(FAMILIES).find((family) => FAMILIES[family]?.includes(kind));

export type DriftStatus = "same" | "diverged" | "only" | "no-counterpart";

export interface DriftSide {
  nodeId: string;
  vendor: string;
  kind: IRNode["kind"];
  name: string;
  source: SourceRef;
}

export interface DriftItem {
  family: string;
  status: DriftStatus;
  /** How the pair was found; absent for unmatched components. */
  by?: "manual" | "name" | "text" | "similar";
  /** Word overlap of the two texts, 0..1; 1 for equal normalized texts. */
  similarity?: number;
  /**
   * The component of the pair that holds only a pointer to the file of the other,
   * so that the model gets one text in the end. Such a pair is `same`.
   */
  stub?: string;
  /** One side for `only` and `no-counterpart`, two for a pair. */
  sides: DriftSide[];
  /** The vendor that lacks the component, for unmatched ones. */
  missingIn?: string;
  /** Listed in `drift.single`: meant for one vendor. */
  intended?: boolean;
}

export interface DriftFinding {
  code: "drift/diverged" | "drift/missing" | "drift/unknown-id";
  level: LintLevel;
  message: string;
  recommendation: string;
  source?: SourceRef;
  nodeId?: string;
  related?: string[];
}

export interface DriftReport {
  /** Vendors with components in the IR, compared pairwise. */
  vendors: string[];
  items: DriftItem[];
  findings: DriftFinding[];
}

export interface DriftOptions {
  config?: DriftConfig;
  /**
   * Kinds each vendor can express. A component of a kind the other vendor
   * lacks is `no-counterpart` rather than missing. Vendors not listed are
   * assumed to express every kind.
   */
  kinds?: Record<string, readonly IRNode["kind"][]>;
}

const VENDOR_WORDS =
  /\b(claude\.md|claude\.local\.md|agents\.md|agents\.override\.md|claude code|claude|codex|opencode)\b/g;

/** Text for comparison: case, Markdown markup, whitespace and vendor names removed. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(VENDOR_WORDS, "<vendor>")
    .replace(/[#*_`>|]/g, " ")
    .replace(/^\s*[-+]\s+/gm, " ")
    .replace(/^\s*\d+[.)]\s+/gm, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const words = (text: string) =>
  new Set(
    text
      .split(/[^\p{L}\p{N}<>]+/u)
      .filter((w) => w !== "")
      .flatMap(wordsIn),
  );

/** Dice coefficient of the word sets of two normalized texts. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const wa = words(a);
  const wb = words(b);
  if (wa.size === 0 || wb.size === 0) return 0;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common += 1;
  return (2 * common) / (wa.size + wb.size);
}

const lastSegment = (name: string) => name.slice(name.lastIndexOf(":") + 1);
const slug = (name: string) =>
  lastSegment(name)
    .toLowerCase()
    .replace(/[\s_]+/g, "-");

/** Directory an instruction applies to: its single `dir/**` scope, else its file's directory. */
function instructionKey(node: IRNode): string {
  const paths = node.scope?.paths;
  if (paths?.length === 1 && paths[0]?.endsWith("/**")) return paths[0].slice(0, -3);
  const file = node.source.file.replace(/^~\//, "~/");
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".";
  // `.claude/rules/x.md` without paths and `~/.claude/CLAUDE.md` apply like the root file.
  if (dir === ".claude/rules" || dir.startsWith(".claude/rules/")) return ".";
  // What has to be read first applies nowhere by itself: it is no counterpart of `~/.claude/CLAUDE.md`.
  if (node.load === "instructed") return dir;
  return node.layer === "user" ? "~" : node.layer === "managed" ? "managed" : dir;
}

/** Name-like key of a node within its family; `undefined` when names say nothing (rules). */
function keyOf(node: IRNode): string | undefined {
  switch (node.kind) {
    case "rule":
      return undefined;
    case "instruction":
      return instructionKey(node);
    case "hook": {
      const matcher = (node.matcher ?? "*")
        .replace(/[\^$()]/g, "")
        .split("|")
        .map((m) => m.trim().toLowerCase())
        .filter((m) => m !== "")
        .sort()
        .join("|");
      return `${node.event}:${matcher === "" || matcher === ".*" ? "*" : matcher}`;
    }
    default:
      return slug(node.name);
  }
}

/** What is compared: the prompt text for Markdown components, the configuration otherwise. */
async function comparedText(node: IRNode, reader: SourceReader): Promise<string> {
  switch (node.kind) {
    case "rule":
      return normalizeText(node.text);
    case "hook":
      return node.handler.type === "command"
        ? node.handler.command.trim().replace(/\s+/g, " ")
        : node.handler.type;
    case "mcpServer":
      return JSON.stringify([
        node.transport,
        node.command ?? null,
        node.args ?? [],
        node.url ?? null,
      ]);
    default: {
      const description = "description" in node && node.description ? `${node.description}\n` : "";
      const body = (await nodeText(node, "full", reader)) ?? "";
      return normalizeText(`${description}${body}`);
    }
  }
}

interface Entry {
  node: IRNode;
  key: string | undefined;
  text: string;
  /** The text below the header, for a component that may be a stub. */
  body: string | undefined;
}

/** Words a stub may have besides the path: "Read ... for full instructions, and follow it." */
const STUB_WORDS = 15;

/**
 * Whether `a` only sends the model to the file of `b`. What the model chooses by
 * is the description, so one that differs is a difference all the same.
 */
function isStub(a: Entry, b: Entry): boolean {
  const { body } = a;
  const file = b.node.source.file;
  if (!body || a.node.source.file === file || !body.includes(file)) return false;
  const described = ({ node }: Entry) =>
    normalizeText(("description" in node && node.description) || "");
  return (
    described(a) === described(b) &&
    body.replaceAll(file, " ").split(/\s+/).filter(Boolean).length <= STUB_WORDS
  );
}

const side = (node: IRNode): DriftSide => ({
  nodeId: node.id,
  vendor: node.vendor,
  kind: node.kind,
  name: node.name,
  source: node.source,
});

/**
 * What another component of the same vendor stands for: overridden, with a text
 * that is loaded from another file, or in a file that is passed over for one
 * that has it too. The other one is compared.
 */
function replacedIn(ir: HarnessIR, named: ReadonlySet<string>): Set<string> {
  const nameOf = (n: IRNode) => `${n.vendor} ${n.kind} ${n.name}`;
  const loaded = new Set(ir.nodes.filter((n) => !n.ext?.notLoaded).map(nameOf));
  const ids = new Set(
    ir.nodes.flatMap((node) => {
      const why = node.ext?.notLoaded;
      const stoodFor =
        why === "overridden" ||
        why === "same-text" ||
        (why === "shadowed" && loaded.has(nameOf(node)));
      return stoodFor && !named.has(node.id) ? [node.id] : [];
    }),
  );
  for (const { type, from, to } of ir.edges)
    if (type === "contains" && ids.has(from) && !named.has(to)) ids.add(to);
  return ids;
}

/**
 * Matches the components of every pair of vendors: manual pairs from the
 * config, then equal keys (names; event and matcher for hooks; the directory
 * for instructions), then equal normalized texts, then the most similar texts
 * above `similarity`. Each component pairs at most once per other vendor.
 */
export async function drift(
  ir: HarnessIR,
  reader: SourceReader,
  options: DriftOptions = {},
): Promise<DriftReport> {
  const config = options.config ?? DriftConfig.parse({});
  const findings: DriftFinding[] = [];
  const byId = new Map(ir.nodes.map((n) => [n.id, n]));
  for (const id of [...config.match.flat(), ...config.unmatch.flat(), ...config.single]) {
    if (!byId.has(id)) {
      findings.push({
        code: "drift/unknown-id",
        level: "warn",
        message: `drift config names ${id}, which is not in the harness`,
        recommendation: "Fix or remove the entry; ids are listed by daedalyze scan --format json.",
      });
    }
  }
  const pairKey = (a: string, b: string) => [a, b].sort().join("\u0000");
  const forced = new Set(config.match.map(([a, b]) => pairKey(a, b)));
  const forbidden = new Set(config.unmatch.map(([a, b]) => pairKey(a, b)));
  const single = new Set(config.single);

  const replaced = replacedIn(ir, new Set(config.match.flat()));
  const entries: Entry[] = [];
  for (const node of ir.nodes) {
    if (!familyOf(node.kind) || replaced.has(node.id)) continue;
    const mayBeStub = ["skill", "command", "agent"].includes(node.kind);
    entries.push({
      node,
      key: keyOf(node),
      text: await comparedText(node, reader),
      body: mayBeStub ? ((await nodeText(node, "full", reader)) ?? undefined) : undefined,
    });
  }
  const vendors = [...new Set(entries.map((e) => e.node.vendor))].sort();
  const expresses = (vendor: string, kind: IRNode["kind"]) => {
    const kinds = options.kinds?.[vendor];
    if (!kinds) return true;
    const family = familyOf(kind);
    return (FAMILIES[family ?? ""] ?? [kind]).some((k) => kinds.includes(k));
  };

  const items: DriftItem[] = [];
  for (let i = 0; i < vendors.length; i++) {
    for (let j = i + 1; j < vendors.length; j++) {
      const [va, vb] = [vendors[i] as string, vendors[j] as string];
      for (const family of Object.keys(FAMILIES)) {
        const left = entries.filter(
          (e) => e.node.vendor === va && familyOf(e.node.kind) === family,
        );
        const right = entries.filter(
          (e) => e.node.vendor === vb && familyOf(e.node.kind) === family,
        );
        items.push(...matchFamily(family, left, right, va, vb));
      }
    }
  }

  function matchFamily(
    family: string,
    left: Entry[],
    right: Entry[],
    va: string,
    vb: string,
  ): DriftItem[] {
    const out: DriftItem[] = [];
    const usedL = new Set<Entry>();
    const usedR = new Set<Entry>();
    const allowed = (a: Entry, b: Entry) => !forbidden.has(pairKey(a.node.id, b.node.id));
    const pair = (a: Entry, b: Entry, by: NonNullable<DriftItem["by"]>, score?: number) => {
      usedL.add(a);
      usedR.add(b);
      const stub = a.text === b.text ? undefined : isStub(a, b) ? a : isStub(b, a) ? b : undefined;
      const s = stub ? 1 : (score ?? similarity(a.text, b.text));
      out.push({
        family,
        status: a.text === b.text || stub ? "same" : "diverged",
        by,
        similarity: Math.round(s * 100) / 100,
        ...(stub ? { stub: stub.node.id } : {}),
        sides: [side(a.node), side(b.node)],
      });
    };
    const free = () => ({
      l: left.filter((e) => !usedL.has(e)),
      r: right.filter((e) => !usedR.has(e)),
    });

    for (const a of left) {
      const b = right.find((r) => !usedR.has(r) && forced.has(pairKey(a.node.id, r.node.id)));
      if (b) pair(a, b, "manual");
    }
    // Equal keys; several candidates with one key are told apart by text, on either side.
    for (const a of free().l) {
      const b = free().r.find((r) => r.key === a.key && r.text === a.text && allowed(a, r));
      if (a.key !== undefined && b) pair(a, b, "name");
    }
    for (const a of free().l) {
      if (a.key === undefined) continue;
      const candidates = free().r.filter((b) => b.key === a.key && allowed(a, b));
      const best = candidates.sort(
        (x, y) => similarity(a.text, y.text) - similarity(a.text, x.text),
      )[0];
      if (best) pair(a, best, "name");
    }
    for (const a of free().l) {
      const b = free().r.find((r) => r.text === a.text && a.text !== "" && allowed(a, r));
      if (b) pair(a, b, "text", 1);
    }
    // Most similar pairs first, so a weak early match cannot take a better partner.
    const scored: { a: Entry; b: Entry; s: number }[] = [];
    for (const a of free().l)
      for (const b of free().r) {
        if (!allowed(a, b)) continue;
        const s = similarity(a.text, b.text);
        if (s >= config.similarity) scored.push({ a, b, s });
      }
    scored.sort((x, y) => y.s - x.s);
    for (const { a, b, s } of scored) {
      if (usedL.has(a) || usedR.has(b)) continue;
      pair(a, b, "similar", s);
    }

    const rest = free();
    for (const [e, missingIn] of [
      ...rest.l.map((e) => [e, vb] as const),
      ...rest.r.map((e) => [e, va] as const),
    ]) {
      out.push({
        family,
        status: expresses(missingIn, e.node.kind) ? "only" : "no-counterpart",
        sides: [side(e.node)],
        missingIn,
        ...(single.has(e.node.id) ? { intended: true } : {}),
      });
    }
    return out;
  }

  for (const item of items) {
    const [a, b] = item.sides;
    if (!a) continue;
    if (item.status === "diverged" && b) {
      findings.push({
        code: "drift/diverged",
        level: "warn",
        message: `${a.kind} ${a.name} (${a.vendor}) and ${b.kind} ${b.name} (${b.vendor}) differ (similarity ${item.similarity})`,
        recommendation:
          "Bring the texts in line, or list the pair under drift.unmatch if they are different components.",
        source: a.source,
        nodeId: a.nodeId,
        related: [b.nodeId],
      });
    } else if (item.status === "only" && !item.intended) {
      findings.push({
        code: "drift/missing",
        level: "info",
        message: `${a.kind} ${a.name} of ${a.vendor} has no counterpart in ${item.missingIn}`,
        recommendation:
          "Port it to the other vendor, pair it under drift.match, or list it under drift.single.",
        source: a.source,
        nodeId: a.nodeId,
      });
    }
  }
  return { vendors, items, findings };
}
