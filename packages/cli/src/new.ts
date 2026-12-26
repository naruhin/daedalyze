import type { EditField } from "@daedalyze/adapter-kit";
import { createPlan, NEW_KINDS, type NewKind, visible } from "@daedalyze/server";
import { Argument, type Command } from "commander";
import { type CommonOptions, EXIT, harnessOptions, type IO, json, withCommon } from "./common.ts";
import { collect, FIELDS, fieldValues, previewAndWrite, readInput } from "./edit.ts";
import { UsageError } from "./harness.ts";

interface NewOptions extends CommonOptions {
  description?: string;
  set: string[];
  text?: string;
  vendor: string[];
  local?: boolean;
  confirm?: string;
}

async function create(
  kind: NewKind,
  name: string,
  path: string,
  options: NewOptions,
  io: IO,
  onExit: (code: number) => void,
): Promise<void> {
  const fields: Partial<Record<EditField, string | string[]>> = Object.fromEntries(
    fieldValues(options.set),
  );
  if (options.description !== undefined) {
    if (fields.description !== undefined)
      throw new UsageError("the description is given twice, with --description and --set");
    fields.description = options.description;
  }
  const plan = await createPlan(harnessOptions(path, options), {
    kind,
    name,
    fields,
    ...(options.text !== undefined ? { text: await readInput(options.text) } : {}),
    vendors: options.vendor,
    ...(options.local ? { local: true } : {}),
  });

  if ("refused" in plan) {
    if (options.format === "json") {
      io.stdout(json(plan));
      onExit(EXIT.config);
      return;
    }
    const lines = plan.refused.map(({ vendor, reason }) =>
      vendor ? `${vendor}: ${reason}` : reason,
    );
    if (plan.accepted.length > 0)
      lines.push(
        `nothing was created. For one vendor only: ${plan.accepted.map((v) => `--vendor ${v}`).join(" or ")}`,
      );
    throw new UsageError(visible(lines.join("\n")));
  }

  const { patch, vendors, notes, starter } = plan;
  if (options.format !== "json") {
    const lines = [
      `new ${kind} ${name} for ${vendors.join(", ")}`,
      ...notes.map((n) => `${n.vendor} ${n.text}`),
      ...(starter ? ["no --text given: the file is a start, fill in its TODO lines"] : []),
    ];
    io.stdout(`${visible(lines.join("\n"))}\n\n`);
  }
  await previewAndWrite(patch, path, options, io, onExit, { create: { vendors, notes, starter } });
}

export function registerNewCommand(root: Command, io: IO, onExit: (code: number) => void): void {
  withCommon(
    root
      .command("new")
      .description("create a component: shows its files and writes them once you confirm")
      .addArgument(new Argument("<kind>", "what to create").choices(NEW_KINDS))
      .argument("<name>", "its name; of an instruction the path, such as .claude/rules/api.md"),
    ["text", "json"],
  )
    .option("-d, --description <text>", "when to use it; skills and agents are chosen by it")
    .option(
      "--set <field=value>",
      `set ${FIELDS.join(", ")}; repeat it for each item of a list`,
      collect,
      [] as string[],
    )
    .option("--text <file>", "its text; - reads standard input (default: a start to fill in)")
    .option(
      "--vendor <id>",
      "only for this vendor, can be repeated (default: every vendor of the repository)",
      collect,
      [] as string[],
    )
    .option("--local", "in the layer that is not shared, such as CLAUDE.local.md")
    .option("--confirm <id>", "write the change with this preview id, without asking")
    .action((kind: NewKind, name: string, path: string, options: NewOptions) =>
      create(kind, name, path, options, io, onExit),
    );
}
