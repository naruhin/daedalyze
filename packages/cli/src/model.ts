import { createInterface } from "node:readline/promises";

export {
  DEFAULT_VIA,
  type ResolvedModel,
  resolveModel,
  spentShort,
  spentText,
  usd,
} from "@daedalyze/server";

export async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}
