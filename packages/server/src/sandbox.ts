import type { HeadlessCli } from "@daedalyze/adapter-kit";
import {
  type DockerExec,
  type Driver,
  dockerDriver,
  dockerExec,
  dockerVersion,
  hostModel,
  type ImageSpec,
  imageExists,
  imageSpec,
  type ModelFn,
  missingCredentials,
  type PinnedModel,
  type Plan,
} from "@daedalyze/runner";
import { ADAPTERS, UsageError } from "./host.ts";

/** What scenario runs need of this machine: Docker, credentials, and a model for the judge. */

export interface RunHooks {
  drivers?: Readonly<Record<string, Driver>> | undefined;
  sandbox?: SandboxHooks | undefined;
  model?: ModelFn | undefined;
}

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

/** Where `run` starts the vendor CLIs; replaceable in tests. */
export interface SandboxHooks {
  exec?: DockerExec;
  hostEnv?: NodeJS.ProcessEnv;
}

/** The Docker side of a plan: what must exist before the runs can start. */
export interface Sandbox {
  docker: string | null;
  image: ImageSpec;
  imageReady: boolean;
  /** Vendor → host variables of which none is set. */
  missingCredentials: Record<string, readonly string[]>;
  warnings: string[];
  drivers: Record<string, Driver>;
}

/**
 * Drivers for the planned vendors: an adapter's own `run`, else its headless
 * CLI in Docker. Checks Docker, the image and the credentials without
 * starting anything.
 */
export async function prepareSandbox(
  plan: Pick<Plan, "runs">,
  hooks: SandboxHooks,
  planned: Iterable<string> = plan.runs.map((r) => r.vendor),
): Promise<Sandbox | null> {
  const exec = hooks.exec ?? dockerExec;
  const hostEnv = hooks.hostEnv ?? process.env;
  const drivers: Record<string, Driver> = {};
  const clis = new Map<string, HeadlessCli>();
  for (const vendor of new Set(planned)) {
    const adapter = ADAPTERS.find((a) => a.id === vendor);
    if (adapter?.run) drivers[vendor] = adapter.run.bind(adapter);
    else if (adapter?.headless) clis.set(vendor, adapter.headless);
  }
  if (clis.size === 0) return null;
  // One image with every headless CLI, whatever the plan runs: it is built once.
  const image = imageSpec(ADAPTERS.flatMap((a) => (a.headless ? [a.headless] : [])));
  const docker = await dockerVersion(exec);
  const imageReady = docker !== null && (await imageExists(image.tag, exec));
  const missing: Record<string, readonly string[]> = {};
  const warnings: string[] = [];
  for (const [vendor, cli] of clis) {
    const absent = missingCredentials(cli, hostEnv);
    if (absent) missing[vendor] = absent;
    drivers[vendor] = dockerDriver(cli, { image: image.tag, exec, hostEnv });
    const runs = plan.runs.filter((r) => r.vendor === vendor);
    const toolScoped = new Set(
      runs
        .filter(
          (r) =>
            r.scenario.scenario.allowed_tools.length > 0 ||
            r.scenario.scenario.disallowed_tools.length > 0,
        )
        .map((r) => r.scenario.scenario.name),
    );
    if (!cli.supports.toolLists && toolScoped.size > 0)
      warnings.push(
        `${vendor} cannot restrict tools: allowed_tools and disallowed_tools of ${toolScoped.size} scenarios are ignored`,
      );
    if (!cli.supports.maxTurns)
      warnings.push(`${vendor} has no turn limit: max_turns is not enforced, timeout_seconds is`);
    if (!cli.supports.reportsCost)
      warnings.push(
        `${vendor} does not report cost: its runs do not count toward --max-cost or max_cost_usd`,
      );
  }
  return { docker, image, imageReady, missingCredentials: missing, warnings, drivers };
}
