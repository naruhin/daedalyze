/**
 * Colour and layout for what a person reads in a terminal. Colour never says
 * anything alone: without it the same words are there.
 */
import type { NodeKind } from "@daedalyze/ir";

export type Tone =
  "plain" | "bold" | "dim" | "mark" | "core" | "error" | "warn" | "info" | "ok" | NodeKind;

/** SGR parameters; colours of the 256-colour palette, close to those of the web UI. */
const SGR: Partial<Record<Tone, string>> = {
  bold: "1",
  dim: "2",
  mark: "38;5;160",
  core: "38;5;210",
  error: "38;5;203",
  warn: "38;5;214",
  info: "38;5;75",
  ok: "38;5;78",
  instruction: "38;5;75",
  rule: "38;5;110",
  skill: "38;5;79",
  agent: "38;5;141",
  command: "38;5;215",
  hook: "38;5;180",
  mcpServer: "38;5;212",
  plugin: "38;5;245",
};

/** Colours a text, or gives it back as it is when the terminal has no colours. */
export type Paint = (tone: Tone, text: string) => string;

export const painter =
  (color: boolean): Paint =>
  (tone, text) => {
    const code = SGR[tone];
    return color && code && text ? `\u001b[${code}m${text}\u001b[0m` : text;
  };

/** Text of a repository on one line, without control characters: it must not steer the terminal. */
export const plainText = (text: string): string =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what it removes
  text.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").trim();

/** At most `width` characters, with an ellipsis for what is left out. */
export const cut = (text: string, width: number): string =>
  text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text;

/** Words in lines of at most `width` characters; a longer word stays whole. */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, line];
}

/** `width` cells shared by the parts in proportion; every part keeps at least one. */
export function shares(parts: readonly number[], width: number): number[] {
  const total = parts.reduce((sum, n) => sum + n, 0);
  if (total <= 0) return parts.map(() => 0);
  const cells = parts.map((n) => (n > 0 ? Math.max(1, Math.round((n / total) * width)) : 0));
  let extra = cells.reduce((sum, n) => sum + n, 0) - width;
  while (extra !== 0) {
    const largest = cells.indexOf(Math.max(...cells));
    // Narrower than the number of parts: nothing left to take.
    if (extra > 0 && (cells[largest] ?? 0) <= 1) break;
    cells[largest] = (cells[largest] ?? 0) - Math.sign(extra);
    extra -= Math.sign(extra);
  }
  return cells;
}
