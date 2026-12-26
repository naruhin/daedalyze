import type { EditField } from "@daedalyze/adapter-kit";
import {
  createPlan,
  NEW_FILE_KINDS,
  type NewComponent,
  type NewFileKind,
  visible,
} from "@daedalyze/server";
import { Argument, type Command } from "commander";
import { type CommonOptions, EXIT, harnessOptions, type IO, json, withCommon } from "./common.ts";
import { collect, FIELDS, fieldValues, INSIST, previewAndWrite, readInput } from "./edit.ts";
import { UsageError } from "./harness.ts";

/** Kinds as typed; `mcp` is short for the `mcpServer` of the other commands. */
const KINDS = [...NEW_FILE_KINDS, "hook", "mcp"] as const;
type Kind = (typeof KINDS)[number];

interface NewOptions extends CommonOptions {
  description?: string;
  set: string[];
  text?: string;
  matcher?: string;
  command?: string;
  url?: string;
  env: string[];
  bearer?: string;
  vendor: string[];
  local?: boolean;
  confirm?: string;
  insist?: boolean;
}

/** Options that mean something for some kinds only; another one is a mistake, not a detail. */
const ONLY_FOR: [option: keyof NewOptions, flag: string, kinds: readonly Kind[]][] = [
  ["description", "--description", NEW_FILE_KINDS],
  ["set", "--set", NEW_FILE_KINDS],
  ["text", "--text", NEW_FILE_KINDS],
  ["matcher", "--matcher", ["hook"]],
  ["command", "--command", ["hook", "mcp"]],
  ["url", "--url", ["mcp"]],
  ["env", "--env", ["mcp"]],
  ["bearer", "--bearer", ["mcp"]],
];

async function componentOf(kind: Kind, name: string, options: NewOptions): Promise<NewComponent> {
  for (const [option, flag, kinds] of ONLY_FOR) {
    const value = options[option];
    const given = Array.isArray(value) ? value.length > 0 : value !== undefined;
    if (given && !kinds.includes(kind))
      throw new UsageError(`${flag} is for ${kinds.join(", ")}, not for ${kind}`);
  }
  const common = { vendors: options.vendor, ...(options.local ? { local: true } : {}) };
  if (kind === "hook") {
    if (options.command === undefined)
      throw new UsageError("say what the hook runs, with --command");
    return {
      kind,
      event: name,
      ...(options.matcher !== undefined ? { matcher: options.matcher } : {}),
      command: options.command,
      ...common,
    };
  }
  if (kind === "mcp")
    return {
      kind: "mcpServer",
      name,
      server: {
        ...(options.command !== undefined ? { command: options.command } : {}),
        ...(options.env.length > 0 ? { variables: options.env } : {}),
        ...(options.url !== undefined ? { url: options.url } : {}),
        ...(options.bearer !== undefined ? { bearer: options.bearer } : {}),
      },
      ...common,
    };
  const fields: Partial<Record<EditField, string | string[]>> = Object.fromEntries(
    fieldValues(options.set),
  );
  if (options.description !== undefined) {
    if (fields.description !== undefined)
      throw new UsageError("the description is given twice, with --description and --set");
    fields.description = options.description;
  }
  return {
    kind: kind satisfies NewFileKind,
    name,
    fields,
    ...(options.text !== undefined ? { text: await readInput(options.text) } : {}),
    ...common,
  };
}

async function create(
  kind: Kind,
  name: string,
  path: string,
  options: NewOptions,
  io: IO,
  onExit: (code: number) => void,
): Promise<void> {
  const component = await componentOf(kind, name, options);
  const plan = await createPlan(harnessOptions(path, options), component);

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
      .addArgument(new Argument("<kind>", "what to create").choices(KINDS))
      .argument(
        "<name>",
        "its name; of an instruction the path, such as .claude/rules/api.md; of a hook the event, such as pre-tool-use",
      ),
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
    .option("--command <line>", "what a hook runs, or what starts an MCP server, in one line")
    .option("--matcher <pattern>", "hook: only for tools of this name, such as Bash")
    .option("--url <address>", "MCP server: its address, instead of --command")
    .option(
      "--env <NAME[=value]>",
      "MCP server: hand on a variable of your environment by its name, or set one; can be repeated",
      collect,
      [] as string[],
    )
    .option("--bearer <NAME>", "MCP server with --url: the variable that holds its token")
    .option(
      "--vendor <id>",
      "only for this vendor, can be repeated (default: every vendor of the repository)",
      collect,
      [] as string[],
    )
    .option("--local", "in the layer that is not shared, such as CLAUDE.local.md")
    .option("--confirm <id>", "write the change with this preview id, without asking")
    .option("--insist", INSIST)
    .action((kind: Kind, name: string, path: string, options: NewOptions) =>
      create(kind, name, path, options, io, onExit),
    );
}
