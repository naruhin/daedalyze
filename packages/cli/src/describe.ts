import { posix } from "node:path";
import { describePlan, visible } from "@daedalyze/server";
import type { Command } from "commander";
import { type CommonOptions, EXIT, harnessOptions, type IO, json, withCommon } from "./common.ts";
import { collect, previewAndWrite } from "./edit.ts";
import { UsageError } from "./harness.ts";

interface DescribeOptions extends CommonOptions {
  dir: string[];
  confirm?: string;
}

type Plan = Exclude<Awaited<ReturnType<typeof describePlan>>, { refused: unknown }>;

function planText({ root, offered, groups, leftOut }: Plan): string {
  const at = (file: string) => (root === "." ? file : `${root}/${file}`);
  const how = ({ format, entries }: Plan["groups"][number]) =>
    [
      ...(format ? [`read as ${format}`] : []),
      ...(entries === false ? ["one in each file"] : entries ? [`listed under ${entries}`] : []),
    ].join(", ");
  const wide = Math.max(...groups.map(({ kind }) => kind.length));
  return [
    "found, by the names of the directories and the fields of the files:",
    ...groups.map((group) => {
      const more = how(group);
      return `  ${group.kind.padEnd(wide)}  ${String(group.count).padStart(4)}  ${group.files.map(at).join(", ")}${more ? `  (${more})` : ""}`;
    }),
    ...(offered
      ? [
          "",
          "taken as offered to others, so nothing here has to point at it (`offered: true`);",
          "take that line out if this repository uses it itself",
        ]
      : []),
    ...(leftOut.length > 0
      ? [
          "",
          "left out:",
          ...leftOut.map(({ count, reason, example }) => {
            const what =
              count === 1
                ? example
                : `${count} ${posix.extname(example) || "other"} files, such as ${example}`;
            return `  ${what}: ${reason}`;
          }),
        ]
      : []),
  ].join("\n");
}

async function describe(
  path: string,
  options: DescribeOptions,
  io: IO,
  onExit: (code: number) => void,
): Promise<void> {
  if (options.dir.length === 0)
    throw new UsageError("name each directory of the harness, as in --dir core --dir mcp");
  const plan = await describePlan(harnessOptions(path, options), options.dir);
  if ("refused" in plan) {
    if (options.format !== "json")
      throw new UsageError(visible(plan.refused.map((r) => r.reason).join("\n")));
    io.stdout(json(plan));
    onExit(EXIT.config);
    return;
  }
  const { patch, root, offered, groups, leftOut } = plan;
  if (options.format !== "json") io.stdout(`${visible(planText(plan))}\n\n`);
  await previewAndWrite(patch, path, options, io, onExit, {
    describe: { root, ...(offered ? { offered } : {}), groups, leftOut },
  });
}

export function registerDescribeCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
): void {
  withCommon(
    root
      .command("describe")
      .description(
        "add a harness of your own to the config: looks into its directories, shows what it found, and writes once you confirm",
      ),
    ["text", "json"],
  )
    .option(
      "--dir <dir>",
      "a directory of the harness, from the root of the repository; can be repeated",
      collect,
      [] as string[],
    )
    .option("--confirm <id>", "write the change with this preview id, without asking")
    .action((path: string, options: DescribeOptions) => describe(path, options, io, onExit));
}
