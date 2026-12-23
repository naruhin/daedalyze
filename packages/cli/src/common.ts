import type { IRNode } from "@daedalyze/ir";
import type { Command } from "commander";
import { Option } from "commander";
import type { HarnessOptions } from "./harness.ts";

/** Version of the JSON output of every command; new fields do not bump it, renames do. */
export const FORMAT_VERSION = 1;

/** Exit codes of the spec. */
export const EXIT = { ok: 0, findings: 1, partial: 2, config: 3 } as const;

export interface IO {
  stdout(text: string): void;
  stderr(text: string): void;
  /** Set when a person reads the output in a terminal, not a file or a pipe. */
  terminal?: Terminal;
}

export interface Terminal {
  columns: number;
  /** It shows 256 colours, and the user did not switch them off (`NO_COLOR`). */
  color: boolean;
}

export const processIO: IO = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  get terminal() {
    const { stdout } = process;
    if (!stdout.isTTY) return undefined;
    // `hasColors` alone does not look at NO_COLOR in every Node version.
    return { columns: stdout.columns || 80, color: !process.env.NO_COLOR && stdout.hasColors(256) };
  },
};

export interface CommonOptions extends HarnessOptions {
  format: string;
}

export const json = (value: object): string =>
  `${JSON.stringify({ formatVersion: FORMAT_VERSION, ...value }, null, 2)}\n`;

export const LEVELS = ["error", "warn", "info"] as const;

export const pad = (text: string | number, width: number): string => String(text).padEnd(width);
export const padStart = (text: string | number, width: number): string =>
  String(text).padStart(width);

export function withCommon(command: Command, formats: string[]): Command {
  return command
    .argument("[path]", "repository to analyse", ".")
    .option("--launch <dir>", "directory the vendor CLI is started in, relative to the repository")
    .option("--user", "also read the user layer (~/.claude) and the managed layer of this machine")
    .option("--home <dir>", "home directory for the user layer (default: your home)")
    .addOption(
      new Option("--format <format>", "output format").choices(formats).default(formats[0]),
    );
}

export function harnessOptions(path: string, options: CommonOptions): HarnessOptions {
  return {
    path,
    ...(options.launch ? { launch: options.launch } : {}),
    ...(options.user ? { user: true } : {}),
    ...(options.home ? { home: options.home } : {}),
  };
}

/** `Stop → node .claude/hooks/notify.js` instead of the node id `Stop:*:0.0`. */
export function hookLabel(node: IRNode | undefined, fallback: string): string {
  if (node?.kind !== "hook") return fallback;
  const matcher = node.matcher && node.matcher !== "*" ? ` ${node.matcher}` : "";
  const handler =
    node.handler.type === "command"
      ? node.handler.command
          .trim()
          .split(/\s+/)
          // A script path says less than its file name in a narrow column.
          .map((t) => t.replace(/^["']|["']$/g, "").replace(/^.*[\\/](?=[^\\/]+$)/, ""))
          .join(" ")
      : node.handler.type === "code"
        ? node.handler.file
        : "?";
  return `${node.rawEvent}${matcher} → ${handler}`;
}
