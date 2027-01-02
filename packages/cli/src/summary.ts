/**
 * `dz` alone in a terminal: the logo, what the harness holds, what it costs at
 * session start, what matters now (the ranking the Context screen shows) and
 * one command to go on with. Reads only: no import, no network, no model, and
 * no store is created.
 */
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { CachedCounter, localCounter } from "@daedalyze/engine";
import {
  type ContextSummary,
  HarnessService,
  type Highlight,
  highlights,
  type InitializeResult,
  launchHint,
  nestedText,
} from "@daedalyze/server";
import { cacheDir, defaultRunStoreFile, defaultStoreFile } from "@daedalyze/store";
import { banner } from "./banner.ts";
import { type IO, pad, type Terminal } from "./common.ts";
import { count, INDENT, Page, plural, program, vendorName } from "./page.ts";
import { plainText } from "./style.ts";

export interface SummaryOptions {
  path: string;
  store?: string;
  runStore?: string;
}

/** Statements shown; the web UI shows up to five. */
const STATEMENTS = 3;
const present = (file: string): string => (existsSync(file) ? file : ":memory:");

interface Facts {
  init: InitializeResult;
  /** Components of each vendor. */
  components: Map<string, number>;
  /** Skills in the repository, of all vendors. */
  skills: number;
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
      skills: ir.nodes.filter((n) => n.kind === "skill").length,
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
  page.kinds(main.byKind, main.unknown);
}

function statementLines(page: Page, statements: readonly Highlight[]): void {
  page.heading("What matters now");
  for (const s of statements) page.level(s.level, s.text);
}

export function summaryText(facts: Facts, terminal: Terminal): string {
  const { init, components, skills, main, statements } = facts;
  const page = new Page(terminal);
  const { paint, width } = page;
  const dz = program();
  page.line();
  for (const row of banner(terminal.columns - INDENT.length, paint)) page.line(row);
  page.heading(plainText(basename(init.root)) || init.root);

  const vendors = init.vendors.flatMap((v) => v.vendors);
  if (vendors.length === 0) {
    page.beside("", 0, "No harness found here.");
    page.line();
    const { nested = [] } = init;
    if (nested.length > 0) {
      page.beside(
        "",
        0,
        `But there is one in ${plainText(nestedText(nested))}. What a tool loads depends on the directory it is started in.`,
      );
      page.line();
    }
    page.beside(
      "",
      0,
      "Looked for CLAUDE.md, .claude/ and .mcp.json (Claude Code), AGENTS.md, .codex/ and .agents/skills (Codex), the files of Copilot CLI in .github/, of Cursor in .cursor/ and of OpenCode in opencode.json and .opencode/, and custom sources in .daedalyze/config.yaml.",
    );
    // A config that was not understood may be the reason.
    const problems = statements.filter(
      (s) => !["healthy", "no-harness", "no-sessions"].includes(s.code),
    );
    if (problems.length > 0) statementLines(page, problems);
    page.line();
    page.beside(
      paint("bold", "Next  "),
      6,
      nested.length > 0
        ? `${dz} scan ${plainText(launchHint(nested))} shows what is there; lint, budget and ui take the option too`
        : `${dz} init --vendor claude-code (or codex, copilot-cli, opencode) makes a first file; or run ${dz} in another directory`,
    );
  } else {
    const names = vendors.map(vendorName);
    const size = Math.max(...names.map((n) => n.length)) + 3;
    vendors.forEach((vendor, i) => {
      if (i > 0) page.line();
      vendorBlock(page, names[i] ?? vendor, size, components.get(vendor) ?? 0, main.get(vendor));
    });
    statementLines(page, statements);
    // Many keep all their skills at home. Whether this one does is not looked up unasked.
    if (skills === 0) {
      page.line();
      page.beside(
        "",
        0,
        `This repository has no skills of its own. Those in your home directory count with --user: ${dz} scan --user`,
        "dim",
      );
    }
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
  const notes = [`${dz} --help lists every command.`];
  if (main.size > 0) notes.push("Token counts are a local estimate.");
  page.note(notes.join(" "));
  return page.text();
}

export async function printSummary(
  io: IO,
  terminal: Terminal,
  options: SummaryOptions,
): Promise<void> {
  io.stdout(summaryText(await factsOf(options), terminal));
}
