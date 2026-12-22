import { readFileSync } from "node:fs";
import type { Method, ResultOf } from "@daedalyze/server/protocol";

interface Recorded {
  method: string;
  params?: unknown;
  result: unknown;
}

/** Responses of the real server on fixtures/basic, recorded for the UI tests. */
const calls = (
  JSON.parse(
    readFileSync(new URL("../../../packages/ui/test/data/basic.json", import.meta.url), "utf8"),
  ) as { calls: Recorded[] }
).calls;

/** The recorded result of a call: same method and params, else the first of the method. */
export function recorded<M extends Method>(method: M, params?: unknown): ResultOf<M> {
  const key = JSON.stringify(params ?? null);
  const call =
    calls.find((c) => c.method === method && JSON.stringify(c.params ?? null) === key) ??
    calls.find((c) => c.method === method);
  if (!call) throw new Error(`no recorded ${method}`);
  return structuredClone(call.result) as ResultOf<M>;
}
