import type { ContextPoint, DaedalyzeConfig, LoadedItem, RepoRef } from "@daedalyze/adapter-kit";
import { CONFIG_FILE, ConfigError } from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode, NodeKind, Origin, TokenCount } from "@daedalyze/ir";
import { z } from "zod";
import { nodeText, SourceReader, truncateText } from "./content.ts";
import type { TokenCounter } from "./tokens.ts";

const Threshold = z.strictObject({
  warn: z.number().int().nonnegative().optional(),
  fail: z.number().int().nonnegative().optional(),
});
export type Threshold = z.infer<typeof Threshold>;

/**
 * `budgets` section of `.daedalyze/config.yaml`. The spec sets no
 * default values. Dynamic budgets (`subagent_return_tokens`,
 * `scenario_cost_usd`) are accepted and checked by later phases.
 */
export const BudgetConfig = z
  .looseObject({
    always_loaded_tokens: Threshold.optional(),
    per_agent: z
      .record(z.string(), z.strictObject({ always_loaded_tokens: Threshold.optional() }))
      .optional(),
    mcp_schema_tokens_per_server: Threshold.optional(),
    subagent_return_tokens: Threshold.optional(),
    scenario_cost_usd: z
      .strictObject({
        warn: z.number().nonnegative().optional(),
        fail: z.number().nonnegative().optional(),
      })
      .optional(),
  })
  .prefault({});
export type BudgetConfig = z.infer<typeof BudgetConfig>;

/** Reads and validates `budgets` from an already loaded config. */
export function budgetConfig(config: DaedalyzeConfig): BudgetConfig {
  const result = BudgetConfig.safeParse((config as Record<string, unknown>).budgets ?? {});
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `budgets.${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new ConfigError(CONFIG_FILE, issues);
  }
  return result.data;
}

export interface BudgetLine {
  nodeId: string;
  kind: NodeKind;
  name: string;
  file: string;
  part: LoadedItem["part"];
  truncate?: LoadedItem["truncate"];
  reason: string;
  origin: Origin;
  /** `null` when the size cannot be known statically (e.g. MCP tool schemas). */
  tokens: number | null;
  /** Its part of `total`, 0 to 1. Absent for an unknown size and in `linked`. */
  share?: number;
  /** Its place by size, 1 for the largest; lines of one size have one place. Absent like `share`. */
  rank?: number;
}

export interface BudgetFinding {
  code: "budget/always-loaded" | "budget/agent-always-loaded";
  level: "warn" | "error";
  message: string;
  tokens: number;
  threshold: number;
  agent?: string;
}

export interface BudgetReport {
  at: ContextPoint;
  counter: { method: TokenCount["method"]; id: string };
  lines: BudgetLine[];
  /** Sum of known lines. */
  total: number;
  byKind: Partial<Record<NodeKind, number>>;
  /** Ids of loaded nodes whose size is unknown. */
  unknown: string[];
  /** Threshold configured for this point (main agent or `per_agent`), crossed or not. */
  threshold?: Threshold;
  findings: BudgetFinding[];
  /** Files the agent reads only if it follows a link; not part of `total`. Absent when there are none. */
  linked?: BudgetLine[];
}

/** Gives the lines of known size their share of `total` and their place. */
function withScale(lines: readonly BudgetLine[], total: number): BudgetLine[] {
  const sizes = lines.flatMap(({ tokens }) => (tokens === null ? [] : [tokens]));
  return lines.map((line) => {
    const { tokens } = line;
    if (tokens === null || total === 0) return line;
    const share = Math.round((tokens / total) * 10_000) / 10_000;
    return { ...line, share, rank: 1 + sizes.filter((size) => size > tokens).length };
  });
}

export type ResolveContext = (ir: HarnessIR, at: ContextPoint) => LoadedItem[];

export interface BudgetOptions {
  repo: RepoRef;
  counter: TokenCounter;
  budgets?: BudgetConfig;
  reader?: SourceReader;
  /** What the loaded items lead to, for `linked`. */
  linked?: (items: readonly LoadedItem[]) => readonly { nodeId: string; reason: string }[];
}

function check(
  tokens: number,
  threshold: Threshold | undefined,
  make: (level: BudgetFinding["level"], limit: number) => BudgetFinding,
): BudgetFinding[] {
  if (!threshold) return [];
  if (threshold.fail !== undefined && tokens > threshold.fail)
    return [make("error", threshold.fail)];
  if (threshold.warn !== undefined && tokens > threshold.warn)
    return [make("warn", threshold.warn)];
  return [];
}

/**
 * Static context budget at one point: what `resolve` (the adapter's
 * `resolveContext`) says is in context, each item counted with `counter`, and
 * the thresholds of `budgets` checked for the session-start point.
 */
export async function computeBudget(
  ir: HarnessIR,
  resolve: ResolveContext,
  at: ContextPoint,
  options: BudgetOptions,
): Promise<BudgetReport> {
  const reader = options.reader ?? new SourceReader(options.repo);
  const byId = new Map<string, IRNode>(ir.nodes.map((node) => [node.id, node]));
  const loaded = resolve(ir, at);
  const items: LoadedItem[] = [
    ...loaded,
    ...(options.linked?.(loaded) ?? []).map(({ nodeId, reason }) => ({
      nodeId,
      part: "full" as const,
      reason,
      origin: "computed" as const,
    })),
  ];

  const texts: (string | null)[] = [];
  for (const item of items) {
    const node = byId.get(item.nodeId);
    const text = node ? await nodeText(node, item.part, reader) : null;
    texts.push(text === null ? null : truncateText(text, item.truncate));
  }
  const known = texts.flatMap((text, i) => (text === null ? [] : [[i, text] as const]));
  const counts = await options.counter.count(known.map(([, text]) => text));
  const tokensAt = new Map(known.map(([i], k) => [i, counts[k] ?? 0]));

  const all: BudgetLine[] = items.map((item, i) => {
    const node = byId.get(item.nodeId);
    return {
      nodeId: item.nodeId,
      kind: node?.kind ?? "instruction",
      name: node?.name ?? item.nodeId,
      file: node?.source.file ?? "",
      part: item.part,
      ...(item.truncate ? { truncate: item.truncate } : {}),
      reason: item.reason,
      origin: item.origin,
      tokens: tokensAt.get(i) ?? null,
    };
  });

  const lines = all.slice(0, loaded.length);
  const linked = all.slice(loaded.length);

  const byKind: Partial<Record<NodeKind, number>> = {};
  let total = 0;
  for (const line of lines) {
    if (line.tokens === null) continue;
    total += line.tokens;
    byKind[line.kind] = (byKind[line.kind] ?? 0) + line.tokens;
  }

  const findings: BudgetFinding[] = [];
  let threshold: Threshold | undefined;
  if (at.phase === "session-start") {
    threshold =
      at.agent === undefined
        ? options.budgets?.always_loaded_tokens
        : options.budgets?.per_agent?.[at.agent]?.always_loaded_tokens;
    const budgets = options.budgets;
    if (at.agent === undefined) {
      findings.push(
        ...check(total, budgets?.always_loaded_tokens, (level, threshold) => ({
          code: "budget/always-loaded",
          level,
          tokens: total,
          threshold,
          message: `context at session start is ${total} tokens, over the ${level === "error" ? "fail" : "warn"} threshold of ${threshold}`,
        })),
      );
    } else {
      const agent = at.agent;
      findings.push(
        ...check(total, budgets?.per_agent?.[agent]?.always_loaded_tokens, (level, threshold) => ({
          code: "budget/agent-always-loaded",
          level,
          tokens: total,
          threshold,
          agent,
          message: `context of agent ${agent} at start is ${total} tokens, over the ${level === "error" ? "fail" : "warn"} threshold of ${threshold}`,
        })),
      );
    }
  }

  return {
    at,
    counter: { method: options.counter.method, id: options.counter.id },
    lines: withScale(lines, total),
    total,
    byKind,
    unknown: lines.filter((line) => line.tokens === null).map((line) => line.nodeId),
    ...(threshold ? { threshold } : {}),
    findings,
    ...(linked.length > 0 ? { linked } : {}),
  };
}

/**
 * The IR with `tokens` set on every node whose full text is known: the size
 * the node adds to the context when it is loaded in full.
 */
export async function withTokens(
  ir: HarnessIR,
  options: Pick<BudgetOptions, "repo" | "counter" | "reader">,
): Promise<HarnessIR> {
  const reader = options.reader ?? new SourceReader(options.repo);
  const texts: (string | null)[] = [];
  for (const node of ir.nodes) texts.push(await nodeText(node, "full", reader));
  const known = texts.flatMap((text, i) => (text === null ? [] : [[i, text] as const]));
  const counts = await options.counter.count(known.map(([, text]) => text));
  const tokensAt = new Map(known.map(([i], k) => [i, counts[k] ?? 0]));
  return {
    ...ir,
    nodes: ir.nodes.map((node, i) => {
      const count = tokensAt.get(i);
      return count === undefined
        ? node
        : { ...node, tokens: { count, method: options.counter.method } };
    }),
  };
}
