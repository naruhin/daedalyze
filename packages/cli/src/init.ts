import {
  BLUEPRINT_NAMES,
  BLUEPRINTS,
  type BlueprintName,
  type InitPlan,
  initPlan,
  visible,
} from "@daedalyze/server";
import { type Command, Option } from "commander";
import { type CommonOptions, EXIT, harnessOptions, type IO, json, withCommon } from "./common.ts";
import { collect, previewAndWrite } from "./edit.ts";
import { UsageError } from "./harness.ts";

interface InitOptions extends CommonOptions {
  blueprint?: BlueprintName;
  vendor: string[];
  confirm?: string;
}

const list = (title: string, lines: readonly string[]) =>
  lines.length > 0 ? ["", title, ...lines.map((l) => `  ${l}`)] : [];

function planText(plan: Exclude<InitPlan, { refused: unknown }>, name?: BlueprintName): string {
  const { vendors, notes, losses, asked, held, start } = plan;
  if (!name) return [`a harness for ${vendors.join(", ")}`, ...notes].join("\n");
  return [
    `blueprint ${name} for ${vendors.join(", ")}: ${BLUEPRINTS[name].summary}`,
    `it starts with the skill ${start}`,
    ...notes,
    ...list(
      "no place for it:",
      losses.map((l) => `${l.vendor}: ${l.what}: ${l.reason}`),
    ),
    ...list("held by the list of tools:", held),
    ...list("only asked for in the texts, no hook enforces it:", asked),
  ].join("\n");
}

async function init(
  path: string,
  options: InitOptions,
  io: IO,
  onExit: (code: number) => void,
): Promise<void> {
  const { blueprint } = options;
  const plan = await initPlan(harnessOptions(path, options), {
    vendors: options.vendor,
    ...(blueprint ? { blueprint } : {}),
  });
  if ("refused" in plan) {
    if (options.format === "json") {
      io.stdout(json(plan));
      onExit(EXIT.config);
      return;
    }
    throw new UsageError(
      visible(plan.refused.map((r) => (r.vendor ? `${r.vendor}: ` : "") + r.reason).join("\n")),
    );
  }
  const { change, ...about } = plan;
  if (options.format !== "json") io.stdout(`${visible(planText(plan, blueprint))}\n\n`);
  const written = await previewAndWrite(change, path, options, io, onExit, {
    init: { ...(blueprint ? { blueprint } : {}), ...about },
  });
  if (written && options.format !== "json" && plan.dataset)
    io.stdout(
      `to test it: dz run --dataset ${plan.dataset} --dry-run shows the plan and the cost\n`,
    );
}

export function registerInitCommand(root: Command, io: IO, onExit: (code: number) => void): void {
  withCommon(
    root
      .command("init")
      .description(
        "start a harness: the smallest one, or a blueprint of agents with its scenarios",
      ),
    ["text", "json"],
  )
    .addOption(
      new Option(
        "--blueprint <name>",
        BLUEPRINT_NAMES.map((n) => `${n}: ${BLUEPRINTS[n].summary}`).join("; "),
      ).choices(BLUEPRINT_NAMES),
    )
    .option(
      "--vendor <id>",
      "for this vendor, can be repeated (default: every vendor of the repository)",
      collect,
      [] as string[],
    )
    .option("--confirm <id>", "write the change with this preview id, without asking")
    .action((path: string, options: InitOptions) => init(path, options, io, onExit));
}
