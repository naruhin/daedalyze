/** What the screens of the CLI share: headings, tables, bars and findings for a terminal. */
import type { NodeKind } from "@daedalyze/ir";
import type { Terminal } from "./common.ts";
import { cut, type Paint, painter, plainText, shares, type Tone, wrap } from "./style.ts";

/** Wider lines are hard to read. */
const MAX_WIDTH = 88;
const MIN_WIDTH = 24;
const BAR_WIDTH = 60;
export const INDENT = "  ";

export type Level = "error" | "warn" | "info" | "ok";
const GLYPH: Record<Level, string> = { error: "×", warn: "▲", info: "•", ok: "●" };
/** `▲ warn` and `× error` with two spaces after the longer one. */
const LEVEL_SIZE = 9;

const VENDOR: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  "copilot-cli": "Copilot CLI",
  cursor: "Cursor (Grok Build)",
  custom: "Custom",
};
export const vendorName = (vendor: string): string => plainText(VENDOR[vendor] ?? vendor);
export const kindName = (kind: string): string => (kind === "mcpServer" ? "MCP" : kind);

export const count = (n: number): string => n.toLocaleString("en-US");
export const plural = (n: number, one: string): string =>
  `${count(n)} ${n === 1 ? one : `${one}s`}`;

/** How the command was called: `npx` leaves no `dz` behind. */
export const program = (): string =>
  process.env.npm_command === "exec" ? "npx @daedalyze/cli" : "dz";

export interface Cell {
  text: string;
  tone?: Tone;
  right?: boolean;
  /** This column gives way when the row is too wide. */
  flex?: boolean;
}
/** Narrowest a giving column gets. */
const MIN_FLEX = 12;

export class Page {
  private readonly out: string[] = [];
  readonly paint: Paint;
  readonly width: number;
  private readonly colors: boolean;

  constructor(terminal: Terminal, max = MAX_WIDTH) {
    this.paint = painter(terminal.color);
    this.width = Math.max(MIN_WIDTH, Math.min(terminal.columns - INDENT.length - 1, max));
    this.colors = terminal.color;
  }

  text(): string {
    return `${this.out.join("\n")}\n`;
  }

  line(text = ""): void {
    this.out.push(text ? INDENT + text : "");
  }

  heading(title: string): void {
    const name = cut(plainText(title), this.width);
    const rule = "─".repeat(Math.max(0, this.width - name.length - 1));
    this.line();
    this.line(`${this.paint("bold", name)} ${this.paint("dim", rule)}`.trimEnd());
    this.line();
  }

  /** `label  text`, the text wrapped beside the label; `label` is `size` characters wide. */
  beside(label: string, size: number, text: string, tone: Tone = "plain"): void {
    wrap(plainText(text), Math.max(8, this.width - size)).forEach((part, i) => {
      this.line((i === 0 ? label : " ".repeat(size)) + this.paint(tone, part));
    });
  }

  /** `▲ warn   text`. */
  level(level: Level, text: string): void {
    const label = `${GLYPH[level]} ${level}`;
    const gap = " ".repeat(LEVEL_SIZE - label.length);
    this.beside(this.paint(level, label) + gap, LEVEL_SIZE, text);
  }

  /** A finding: its place whole on a line of its own (terminals link it), what is wrong, what to do. */
  finding(f: {
    level: Level;
    message: string;
    code: string;
    at?: string;
    recommendation?: string;
  }): void {
    if (f.at) {
      const label = `${GLYPH[f.level]} ${f.level}`;
      const gap = " ".repeat(LEVEL_SIZE - label.length);
      this.line(this.paint(f.level, label) + gap + this.paint("bold", plainText(f.at)));
      this.beside(" ".repeat(LEVEL_SIZE), LEVEL_SIZE, f.message);
    } else this.level(f.level, f.message);
    if (f.recommendation)
      this.beside(" ".repeat(LEVEL_SIZE), LEVEL_SIZE, `→ ${f.recommendation}`, "dim");
    this.beside(" ".repeat(LEVEL_SIZE), LEVEL_SIZE, `[${f.code}]`, "dim");
  }

  /** `2 errors · 3 warnings · 1 info`, each in its colour when there is one. */
  levels(findings: readonly { level: string }[]): string {
    const n = (level: string) => findings.filter((f) => f.level === level).length;
    const part = (level: Level, text: string) => this.paint(n(level) > 0 ? level : "dim", text);
    return [
      part("error", plural(n("error"), "error")),
      part("warn", plural(n("warn"), "warning")),
      part("info", `${n("info")} info`),
    ].join(" · ");
  }

  /** Rows in columns as wide as their longest cell; the `flex` column gives way in a narrow terminal. */
  table(rows: readonly (readonly Cell[])[]): void {
    const clean = rows.map((row) => row.map((c) => ({ ...c, text: plainText(c.text) })));
    const columns = Math.max(0, ...clean.map((r) => r.length));
    const sizes = Array.from({ length: columns }, (_, i) =>
      Math.max(...clean.map((r) => r[i]?.text.length ?? 0)),
    );
    const flex = clean[0]?.findIndex((c) => c.flex) ?? -1;
    if (flex >= 0) {
      const rest = sizes.reduce((sum, n, i) => sum + (i === flex ? 0 : n), 0) + 2 * (columns - 1);
      sizes[flex] = Math.min(sizes[flex] ?? 0, Math.max(MIN_FLEX, this.width - rest));
    }
    for (const row of clean) {
      let line = "";
      let used = 0;
      row.forEach((cell, i) => {
        const size = sizes[i] ?? 0;
        const text = i === flex ? cut(cell.text, size) : cell.text;
        const gap = " ".repeat(size - text.length);
        const lead = i > 0 ? 2 : 0;
        // What does not fit any more goes on under the first column instead of breaking a word.
        if (used > 0 && used + lead + size > this.width) {
          this.line(line.trimEnd());
          line = INDENT;
          used = INDENT.length;
        } else {
          line += " ".repeat(lead);
          used += lead;
        }
        const painted = this.paint(cell.tone ?? "plain", text);
        line += cell.right ? gap + painted : i === row.length - 1 ? painted : painted + gap;
        used += size;
      });
      this.line(line);
    }
  }

  /** Tokens by kind: a bar in the shares, where colours tell its parts apart, and the figures. */
  kinds(byKind: Partial<Record<NodeKind, number>>, unknown: number): void {
    const kinds = (Object.entries(byKind) as [NodeKind, number][])
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1]);
    if (this.colors) {
      const cells = shares(
        kinds.map(([, n]) => n),
        Math.min(this.width, BAR_WIDTH),
      );
      const bar = kinds.map(([kind], i) => this.paint(kind, "█".repeat(cells[i] ?? 0))).join("");
      if (bar) this.line(bar);
    }
    const parts: [string, Tone][] = kinds.map(([kind, n]) => [
      `${kindName(kind)} ${count(n)}`,
      kind,
    ]);
    if (unknown > 0) parts.push([`+${count(unknown)} of unknown size`, "dim"]);
    this.flow(parts);
  }

  /** Short parts side by side, as many to a line as fit. */
  flow(parts: readonly [text: string, tone: Tone][]): void {
    let row = "";
    let used = 0;
    for (const [text, tone] of parts) {
      if (used > 0 && used + 3 + text.length > this.width) {
        this.line(row);
        row = "";
        used = 0;
      }
      row += (used > 0 ? "   " : "") + this.paint(tone, text);
      used += (used > 0 ? 3 : 0) + text.length;
    }
    if (row) this.line(row);
  }

  /** The last words of a screen, dimmed. */
  note(...texts: string[]): void {
    this.line();
    for (const text of texts) this.beside("", 0, text, "dim");
    this.line();
  }
}

/** Tokens for a table: `1,234`, or `?` when the size is not known. */
export const tokens = (n: number | null): Cell => ({
  text: n === null ? "?" : count(n),
  right: true,
  ...(n === null ? { tone: "dim" as const } : {}),
});
export const signed = (n: number): string => `${n > 0 ? "+" : ""}${count(n)}`;
