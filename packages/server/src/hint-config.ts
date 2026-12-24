import { CONFIG_FILE, ConfigError, type DaedalyzeConfig } from "@daedalyze/adapter-kit";
import { z } from "zod";
import { DEFAULT_HINTS, type HintLimits } from "./hints.ts";

const D = DEFAULT_HINTS;
/** Once is not again. */
const times = z.number().int().min(2).optional();
const share = z.number().min(0).max(1).optional();

/** `hints` section of `.daedalyze/config.yaml`; `off` is taken out before. */
const HintConfig = z.strictObject({
  reread: times,
  same_failure: times,
  stuck: times,
  heavy: z.strictObject({ tokens: z.number().int().min(1).optional(), share }).optional(),
  denied: times,
  hook_blocks: z.strictObject({ count: z.number().int().min(1).optional(), share }).optional(),
  refilled: z.number().int().min(1).optional(),
});
type Name = keyof typeof HintConfig.shape;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The thresholds of the config over the defaults. Throws `ConfigError` with the path of a wrong one. */
export function hintConfig(config: DaedalyzeConfig): HintLimits {
  const section = (config as Record<string, unknown>).hints ?? {};
  const off = new Set<string>();
  let rest: unknown = section;
  // Apart from the numbers, so that an error names `hints.heavy.share` and not the whole of `heavy`.
  if (isRecord(section)) {
    for (const name of Object.keys(HintConfig.shape))
      if (section[name] === "off" || section[name] === false) off.add(name);
    rest = Object.fromEntries(Object.entries(section).filter(([name]) => !off.has(name)));
  }
  const result = HintConfig.safeParse(rest);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${["hints", ...issue.path].join(".")}: ${issue.message}`)
      .join("; ");
    throw new ConfigError(CONFIG_FILE, issues);
  }
  const c = result.data;
  const unless = <T>(name: Name, value: T): T | false => (off.has(name) ? false : value);
  return {
    reread: unless("reread", c.reread ?? D.reread),
    sameFailure: unless("same_failure", c.same_failure ?? D.sameFailure),
    stuck: unless("stuck", c.stuck ?? D.stuck),
    heavy: unless("heavy", {
      tokens: c.heavy?.tokens ?? D.heavy.tokens,
      share: c.heavy?.share ?? D.heavy.share,
    }),
    denied: unless("denied", c.denied ?? D.denied),
    hookBlocks: unless("hook_blocks", {
      count: c.hook_blocks?.count ?? D.hookBlocks.count,
      share: c.hook_blocks?.share ?? D.hookBlocks.share,
    }),
    refilled: unless("refilled", c.refilled ?? D.refilled),
  };
}
