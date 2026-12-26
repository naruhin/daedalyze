import { resolveComponents } from "@daedalyze/runner";
import { transferPlan, visible } from "@daedalyze/server";
import type { Command } from "commander";
import { type CommonOptions, harnessOptions, type IO, withCommon } from "./common.ts";
import { previewAndWrite } from "./edit.ts";
import { ADAPTERS, loadHarness, UsageError } from "./harness.ts";

interface TransferOptions extends CommonOptions {
  to: string;
  from?: string;
  description?: string;
  confirm?: string;
}

async function transfer(
  component: string,
  path: string,
  options: TransferOptions,
  io: IO,
  onExit: (code: number) => void,
): Promise<void> {
  const target = harnessOptions(path, options);
  const able = ADAPTERS.filter((a) => a.capabilities.write && a.instructionFile).map((a) => a.id);
  if (!able.includes(options.to))
    throw new UsageError(
      `nothing can be carried over to ${options.to}; --to takes ${able.join(", ")}`,
    );
  const { ir } = await loadHarness(target);
  const vendors = options.from
    ? [options.from]
    : [...new Set(ir.nodes.map((n) => n.vendor))].filter((v) => v !== options.to);
  const found = resolveComponents(ir, component, vendors);
  if ("error" in found) throw new UsageError(found.error);
  const [node, ...others] = found.nodes;
  // One file that several vendors read is one component, whoever is asked.
  if (!node || others.some((n) => n.source.file !== node.source.file)) {
    const ids = found.nodes.map((n) => `  ${n.id}`).join("\n");
    throw new UsageError(`"${component}" is there for several vendors; give --from:\n${ids}`);
  }

  const plan = await transferPlan(target, {
    id: node.id,
    to: options.to,
    ...(options.description !== undefined ? { description: options.description } : {}),
  });
  if ("refused" in plan) throw new UsageError(visible(plan.refused));
  const { patch, ...about } = plan;
  if (options.format !== "json") {
    const lines = [
      `${node.kind} ${node.name}: ${node.vendor} -> ${options.to}`,
      ...about.notes,
      ...(about.losses.length > 0 ? ["", "lost on the way:"] : ["nothing is lost"]),
      ...about.losses.map((l) => `  ${l.what}: ${l.reason}`),
    ];
    io.stdout(`${lines.map(visible).join("\n")}\n\n`);
  }
  await previewAndWrite(patch, path, options, io, onExit, {
    transfer: { from: node.id, to: options.to, ...about },
  });
}

export function registerTransferCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
): void {
  withCommon(
    root
      .command("transfer")
      .description("carry a component over to another vendor: says what is lost, shows the change")
      .argument("<component>", "id, name or kind:name of a component, or a part of a rule's text"),
    ["text", "json"],
  )
    .requiredOption("--to <vendor>", "the vendor that gets it: claude-code, codex, copilot-cli")
    .option("--from <vendor>", "the vendor it is taken from, when several have the name")
    .option("-d, --description <text>", "when to use it, for a component that has none")
    .option("--confirm <id>", "write the change with this preview id, without asking")
    .action((component: string, path: string, options: TransferOptions) =>
      transfer(component, path, options, io, onExit),
    );
}
