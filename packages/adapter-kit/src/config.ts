import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { readText } from "./fs.ts";

/** Repo-relative path of the tool's own config inside a parsed repository. */
export const CONFIG_FILE = ".daedalyze/config.yaml";

/**
 * The parts of `.daedalyze/config.yaml` that adapters read. Other
 * top-level sections (budgets, lint, ...) belong to the engine and pass
 * through untouched. Each `sources` entry is validated by the adapter it
 * names.
 */
export const DaedalyzeConfig = z.looseObject({
  rules: z
    .object({
      mode: z.enum(["strict", "all"]).default("strict"),
      /** Extra directive markers, added to the built-in list. */
      markers: z.array(z.string().min(1)).default([]),
    })
    .prefault({}),
  sources: z.array(z.looseObject({ adapter: z.string().min(1) })).default([]),
});
export type DaedalyzeConfig = z.infer<typeof DaedalyzeConfig>;

export class ConfigError extends Error {
  constructor(
    readonly file: string,
    message: string,
  ) {
    super(`${file}: ${message}`);
    this.name = "ConfigError";
  }
}

/**
 * Reads `.daedalyze/config.yaml` of a repository. A missing file gives
 * the defaults; invalid YAML or an invalid shape throws `ConfigError`, so a
 * typo is never silently ignored.
 */
export async function readConfig(root: string): Promise<DaedalyzeConfig> {
  const text = await readText(root, CONFIG_FILE);
  if (text === null) return DaedalyzeConfig.parse({});
  let data: unknown;
  try {
    data = parseYaml(text) ?? {};
  } catch (error) {
    throw new ConfigError(CONFIG_FILE, `invalid YAML: ${(error as Error).message}`);
  }
  const result = DaedalyzeConfig.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new ConfigError(CONFIG_FILE, issues);
  }
  return result.data;
}
