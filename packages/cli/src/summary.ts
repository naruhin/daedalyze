/**
 * `dz` alone in a terminal: the logo, what the harness holds, what it costs at
 * session start, what matters now (the ranking the Context screen shows) and
 * one command to go on with. Reads only: no import, no network, no model, and
 * no store is created.
 */
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { CachedCounter, localCounter } from "@daedalyze/engine";
import type { NodeKind } from "@daedalyze/ir";
import {
  type ContextSummary,
  HarnessService,
  type Highlight,
  highlights,
  type InitializeResult,
} from "@daedalyze/server";
import { cacheDir, defaultRunStoreFile, defaultStoreFile } from "@daedalyze/store";
import { banner } from "./banner.ts";
import { type IO, pad, type Terminal } from "./common.ts";
import { type Paint, painter, plainText, shares, wrap } from "./style.ts";

export interface SummaryOptions {
  path: string;
  store?: string;
  runStore?: string;
}

/** Statements shown; the web UI shows up to five. */
const STATEMENTS = 3;
/** Wider lines are hard to read. */
const MAX_WIDTH = 88;
const MIN_WIDTH = 24;
const INDENT = "  ";

const VENDOR: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  custom: "Custom",
};
const KIND: Partial<Record<NodeKind, string>> = { mcpServer: "MCP" };
const GLYPH: Record<Highlight["level"], string> = { error: "×", warn: "▲", info: "•", ok: "●" };

const count = (n: number): string => n.toLocaleString("en-US");
const plural = (n: number, one: string): string => `${count(n)} ${n === 1 ? one : `${one}s`}`;
const present = (file: string): string => (existsSync(file) ? file : ":memory:");

interface Facts {
  init: InitializeResult;
  /** Components of each vendor. */
  components: Map<string, number>;
  /** The main agent of each vendor. */
  main: Map<string, ContextSummary>;
  statements: Highlight[];
}

async function factsOf(options: SummaryOptions): Promise<Facts> {
  const service = new HarnessService({
    path: resolve(options.path),
    // The cache is read but not saved.
    counter: new CachedCounter(localCounter(), join(cacheDir(), "tokens.json")),
    store: present(options.store ?? defaultStoreFile()),
    runStore: present(options.runStore ?? defaultRunStoreFile()),
  });
  try {
    const init = await service.initialize();
    const [ir, contexts, found, sessions, rules] = await Promise.all([
      service.ir(),
      service.contextList(),
      service.findings(),
      service.sessionList({ limit: 1 }),
      service.rules(),
    ]);
    const components = new Map<string, number>();
    for (const node of ir.nodes)
      components.set(node.vendor, (components.get(node.vendor) ?? 0) + 1);
    return {
      init,
      components,
      main: new Map(contexts.contexts.filter((c) => c.agent === null).map((c) => [c.vendor, c])),
      statements: highlights({
        findings: found.findings,
        sessions: { total: sessions.total, last: sessions.sessions[0] },
        canImport: init.vendors.some((v) => v.traces),
        components: ir.nodes.length,
        rules: rules.rules,
      }).slice(0, STATEMENTS),
    };
  } finally {
    await service.close();
  }
}

/** One way on, by the most important statement. */
function nextStep(statements: readonly Highlight[]): [command: string, why: string] {
  const [first] = statements;
  if (first?.code === "no-sessions")
    return ["trace import", "bring in your past sessions to see what is used"];
  if (first?.code === "healthy") return ["budget", "what each agent loads at session start"];
  return ["ui", "see the details and fix them in the browser"];
}

class Page {
  readonly out: string[] = [];
  constructor(
    readonly width: number,
    readonly paint: Paint,
  ) {}

  line(text = ""): void {
    this.out.push(text ? INDENT + text : "");
  }

  heading(title: string): void {
    const rule = "─".repeat(Math.max(0, this.width - title.length - 1));
    this.line();
    this.line(`${this.paint("bold", title)} ${this.paint("dim", rule)}`);
    this.line();
  }

  /** `label  text`, the text wrapped beside the label; `label` is `size` characters wide. */
  beside(label: string, size: number, text: string): void {
    wrap(plainText(text), Math.max(8, this.width - size)).forEach((part, i) => {
      this.line((i === 0 ? label : " ".repeat(size)) + part);
    });
  }
}

function vendorBlock(
  page: Page,
  name: string,
  size: number,
  components: number,
  main?: ContextSummary,
) {
  const { paint, width } = page;
  const figures = plural(components, "component");
  const tokens = main ? `${count(main.total)} tokens at start` : "";
  const inline = size + figures.length + 3 + tokens.length <= width;
  const over = main?.level ? ` ${paint(main.level, `over the ${main.level} limit`)}` : "";
  page.line(
    `${paint("bold", pad(name, size))}${figures}${inline && tokens ? ` · ${tokens}${over}` : ""}`,
  );
  if (!main) return;
  if (!inline) page.line(tokens + over);
  const kinds = (Object.entries(main.byKind) as [NodeKind, number][])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const cells = shares(
    kinds.map(([, n]) => n),
    Math.min(width, 60),
  );
  const bar = kinds.map(([kind], i) => paint(kind, "█".repeat(cells[i] ?? 0))).join("");
  // Without colours the parts of the bar look the same.
  if (bar !== kinds.map((_, i) => "█".repeat(cells[i] ?? 0)).join("")) page.line(bar);
  const legend = kinds.map(([kind, n]): [string, string] => {
    const text = `${KIND[kind] ?? kind} ${count(n)}`;
    return [text, paint(kind, text)];
  });
  if (main.unknown > 0) {
    const text = `+${count(main.unknown)} of unknown size`;
    legend.push([text, paint("dim", text)]);
  }
  let row = "";
  let used = 0;
  for (const [text, painted] of legend) {
    if (used > 0 && used + 3 + text.length > width) {
      page.line(row);
      row = "";
      used = 0;
    }
    row += (used > 0 ? "   " : "") + painted;
    used += (used > 0 ? 3 : 0) + text.length;
  }
  if (row) page.line(row);
}

function statementLines(page: Page, statements: readonly Highlight[]): void {
  page.heading("What matters now");
  const size = Math.max(...statements.map((s) => s.level.length)) + 4;
  for (const s of statements) {
    const label = `${GLYPH[s.level]} ${s.level}`;
    page.beside(page.paint(s.level, label) + " ".repeat(size - label.length), size, s.text);
  }
}

/** How the command was called: `npx` leaves no `dz` behind. */
const program = (): string => (process.env.npm_command === "exec" ? "npx @daedalyze/cli" : "dz");

export function summaryText(facts: Facts, terminal: Terminal): string {
  const { init, components, main, statements } = facts;
  const width = Math.max(MIN_WIDTH, Math.min(terminal.columns - INDENT.length - 1, MAX_WIDTH));
  const paint = painter(terminal.color);
  const page = new Page(width, paint);
  const dz = program();
  page.line();
  for (const row of banner(terminal.columns - INDENT.length, paint)) page.line(row);
  page.heading(plainText(basename(init.root)) || init.root);

  const vendors = init.vendors.flatMap((v) => v.vendors);
  if (vendors.length === 0) {
    page.beside("", 0, "No harness found here.");
    page.line();
    page.beside(
      "",
      0,
      "Looked for CLAUDE.md, .claude/ and .mcp.json (Claude Code), AGENTS.md, .codex/ and .agents/skills (Codex), and custom sources in .daedalyze/config.yaml.",
    );
    // A config that was not understood may be the reason.
    const problems = statements.filter((s) => s.code !== "healthy" && s.code !== "no-sessions");
    if (problems.length > 0) statementLines(page, problems);
    page.line();
    page.beside(
      paint("bold", "Next  "),
      6,
      `add a CLAUDE.md or an AGENTS.md, or run ${dz} in another directory`,
    );
  } else {
    const names = vendors.map((v) => plainText(VENDOR[v] ?? v));
    const size = Math.max(...names.map((n) => n.length)) + 3;
    vendors.forEach((vendor, i) => {
      if (i > 0) page.line();
      vendorBlock(page, names[i] ?? vendor, size, components.get(vendor) ?? 0, main.get(vendor));
    });
    statementLines(page, statements);
    const [command, why] = nextStep(statements);
    const full = `${dz} ${command}`;
    page.line();
    if (6 + full.length + 3 + why.length <= width)
      page.line(`${paint("bold", "Next")}  ${paint("core", full)}   ${why}`);
    else {
      page.line(`${paint("bold", "Next")}  ${paint("core", full)}`);
      page.beside("", 0, why);
    }
  }
  page.line();
  const notes = [`${dz} --help lists every command.`];
  if (main.size > 0) notes.push("Token counts are a local estimate.");
  for (const part of wrap(notes.join(" "), width)) page.line(paint("dim", part));
  page.line();
  return `${page.out.join("\n")}\n`;
}

export async function printSummary(
  io: IO,
  terminal: Terminal,
  options: SummaryOptions,
): Promise<void> {
  io.stdout(summaryText(await factsOf(options), terminal));
}
