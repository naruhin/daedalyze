import { resolveComponents } from "@daedalyze/runner";
import { handOffPlan, visible } from "@daedalyze/server";
import type { Command } from "commander";
import { type CommonOptions, EXIT, harnessOptions, type IO, json, withCommon } from "./common.ts";
import { collect, previewAndWrite } from "./edit.ts";
import { loadHarness, UsageError } from "./harness.ts";

interface HandOffOptions extends CommonOptions {
  task?: string;
  before?: string;
  last?: boolean;
  remove?: boolean;
  vendor: string[];
  confirm?: string;
}

const HOLD = { yes: "allowed", no: "NOT ALLOWED", unknown: "NOT SURE" } as const;

async function handOff(
  component: string,
  agent: string,
  path: string,
  options: HandOffOptions,
  io: IO,
  onExit: (code: number) => void,
): Promise<void> {
  const { task, before, last, remove } = options;
  if (before !== undefined && last) throw new UsageError("give --before or --last, not both");
  if (remove && (task !== undefined || before !== undefined || last))
    throw new UsageError(
      "--remove takes the step away, so it goes without --task, --before, --last",
    );
  const target = harnessOptions(path, options);
  const { ir } = await loadHarness(target);
  const vendors = options.vendor.length > 0 ? options.vendor : undefined;
  const found = resolveComponents(ir, component, vendors);
  if ("error" in found) throw new UsageError(found.error);
  const [from] = found.nodes;
  if (!from) throw new UsageError(`no component "${component}"`);
  // An id names one vendor, a name every vendor that has it.
  const named = vendors ?? (from.id === component ? [from.vendor] : undefined);

  const plan = await handOffPlan(target, {
    from: from.id,
    to: agent,
    ...(named ? { vendors: named } : {}),
    ...(task !== undefined ? { task } : {}),
    ...(before !== undefined ? { before } : last ? { before: null } : {}),
    ...(remove ? { remove } : {}),
  });
  if ("refused" in plan) {
    if (options.format === "json") {
      io.stdout(json(plan));
      onExit(EXIT.config);
      return;
    }
    throw new UsageError(
      visible(
        plan.refused.map((r) => (r.vendor ? `${r.vendor}: ${r.reason}` : r.reason)).join("\n"),
      ),
    );
  }
  const { patch, ...about } = plan;
  if (options.format !== "json") {
    const lines = [
      `${from.kind} ${from.name} ${remove ? "no longer hands work to" : "hands work to"} ${agent}, for ${about.vendors.join(", ")}`,
      ...about.notes.map((n) => `${n.vendor} ${n.text}`),
      ...about.holds.map((h) => `${h.vendor}: ${HOLD[h.can]}: ${h.reason}`),
      ...(remove
        ? []
        : ["only asked for: the text says so, the model can leave it out, and nothing stops it"]),
    ];
    io.stdout(`${lines.map(visible).join("\n")}\n\n`);
  }
  await previewAndWrite(patch, path, options, io, onExit, {
    handoff: { from: from.id, to: agent, ...about },
  });
}

export function registerHandOffCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
): void {
  withCommon(
    root
      .command("handoff")
      .description("have a skill, command or agent hand work to an agent, as a step in its text")
      .argument("<component>", "id, name or kind:name of the skill, command or agent")
      .argument("<agent>", "name of the agent that gets the work"),
    ["text", "json"],
  )
    .option("--task <text>", "what the agent is to do, in a few words")
    .option(
      "--before <agent>",
      "put the step before the one for this agent (default: the last one)",
    )
    .option("--last", "move a step that is there to the end")
    .option("--remove", "take the step away; words written by hand stay")
    .option(
      "--vendor <id>",
      "only for this vendor, can be repeated (default: every vendor that has both)",
      collect,
      [] as string[],
    )
    .option("--confirm <id>", "write the change with this preview id, without asking")
    .action((component: string, agent: string, path: string, options: HandOffOptions) =>
      handOff(component, agent, path, options, io, onExit),
    );
}
