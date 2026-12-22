import { createInterface } from "node:readline/promises";
import { hostModel, type ModelFn, type PinnedModel } from "@daedalyze/runner";
import { ADAPTERS } from "@daedalyze/server";
import { UsageError } from "./harness.ts";

/** Vendor CLI that answers model calls when the user names none. */
export const DEFAULT_VIA = "claude-code";

export interface ResolvedModel {
  pinned: PinnedModel;
  /** Adapter id of the CLI that answers. */
  via: string;
  /** The command started on the host, for the plan text. */
  command: string;
}

/**
 * The model of the judge or of `dataset generate`: a vendor CLI on the host
 * with the user's login, or `call` (tests).
 */
export function resolveModel(
  via: string | undefined,
  model: string | undefined,
  call: ModelFn | undefined,
): ResolvedModel {
  const id = via ?? DEFAULT_VIA;
  const adapter = ADAPTERS.find((a) => a.id === id);
  const spec = adapter?.model;
  if (!spec) {
    const able = ADAPTERS.filter((a) => a.model).map((a) => a.id);
    throw new UsageError(`${id} cannot answer model calls; use --via ${able.join(" or ")}`);
  }
  const pinned = { model: model ?? spec.defaultModel, call: call ?? hostModel(spec) };
  const command = spec.command({ system: "", prompt: "", model: pinned.model }, {}).command;
  return { pinned, via: id, command };
}

export async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

export const usd = (n: number) => `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`;
