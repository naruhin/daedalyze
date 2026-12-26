/**
 * The command rules of Codex: `rules/*.rules` next to a `config.toml`, and
 * `[rules]` of `requirements.toml` (documentation of December 2026).
 * `prefix_rule(pattern = ["git", ["push", "pull"]], decision = "prompt")` is
 * about every command that starts with these words; without a decision it
 * allows. Of several that match the strictest counts.
 *
 * The files are Starlark, a language. Only calls with plain values are read
 * here, nothing is evaluated. A file with anything else counts as not read, and
 * so does one that Codex refuses (compared with `codex execpolicy check` of 0.166).
 */
export type Decision = "allow" | "prompt" | "forbidden";

export interface CommandRule {
  decision: Decision;
  /** Words of the command from the first on; of several in one place any will do. */
  prefix: string[][];
  file: string;
  lines: [number, number];
}

type Value = string | number | boolean | null | Value[];
interface Token {
  kind: "text" | "name" | "number" | "sign" | "end";
  value: string;
  line: number;
  /** Whether spaces stand before it in its line. */
  indented: boolean;
}

class Unreadable extends Error {}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\n": "" };

function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  let line = 1;
  let at = 0;
  const pattern =
    /[ \t\r\f]+|#[^\n]*|\\?\n|(r?)("""|'''|"|')|([A-Za-z_]\w*)|(\d+)(?![\w.])|([()[\],=;])/y;
  while (at < text.length) {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) throw new Unreadable();
    const [whole, raw, quote, name, number, sign] = match;
    const start = line;
    const indented = /(?:^|\n)[ \t]+$/.test(text.slice(0, at));
    at += whole.length;
    if (quote) {
      let value = "";
      for (;;) {
        const char = text[at];
        if (char === undefined || (char === "\n" && quote.length === 1)) throw new Unreadable();
        if (text.startsWith(quote, at)) break;
        if (char === "\\" && at + 1 < text.length) {
          const next = text[at + 1] as string;
          if (raw) value += char + next;
          // Codes such as \x41 are nothing one writes in a command.
          else if (/[0-7xuU]/.test(next)) throw new Unreadable();
          else value += ESCAPES[next] ?? (/[\\'"]/.test(next) ? next : char + next);
          at += 2;
        } else {
          value += char;
          at++;
        }
      }
      at += quote.length;
      line += text.slice(match.index, at).split("\n").length - 1;
      tokens.push({ kind: "text", value, line: start, indented });
    } else if (name) tokens.push({ kind: "name", value: name, line, indented });
    else if (number) tokens.push({ kind: "number", value: number, line, indented });
    else if (sign) tokens.push({ kind: "sign", value: sign, line, indented });
    else if (whole.endsWith("\n")) line++;
  }
  tokens.push({ kind: "end", value: "", line, indented: false });
  return tokens;
}

/** Null when the file holds anything but calls with plain values, or a rule Codex would refuse. */
export function readRules(file: string, text: string): CommandRule[] | null {
  try {
    return parse(file, tokensOf(text));
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
}

function parse(file: string, tokens: Token[]): CommandRule[] {
  let at = 0;
  const peek = () => tokens[at] as Token;
  const next = () => tokens[at++] as Token;
  const isSign = (value: string, token = peek()) => token.kind === "sign" && token.value === value;
  const expect = (value: string) => {
    if (!isSign(value)) throw new Unreadable();
    return next();
  };
  const constants = new Map<string, Value>([
    ["True", true],
    ["False", false],
    ["None", null],
  ]);

  function value(): Value {
    const token = next();
    if (token.kind === "text") return token.value;
    if (token.kind === "number") return Number(token.value);
    if (token.kind === "name") {
      const known = constants.get(token.value);
      if (known === undefined) throw new Unreadable();
      return known;
    }
    if (isSign("(", token)) {
      // Only around one value: Codex refuses `("a", "b")` as a pattern.
      const inner = value();
      expect(")");
      return inner;
    }
    if (!isSign("[", token)) throw new Unreadable();
    const items: Value[] = [];
    while (!isSign("]")) {
      items.push(value());
      if (!isSign("]")) expect(",");
    }
    next();
    return items;
  }

  const rules: CommandRule[] = [];
  while (peek().kind !== "end") {
    if (isSign(";")) {
      next();
      continue;
    }
    const name = next();
    if (name.indented) throw new Unreadable();
    // A text on its own does nothing.
    if (name.kind === "text") continue;
    if (name.kind !== "name") throw new Unreadable();
    if (isSign("=")) {
      next();
      constants.set(name.value, value());
      continue;
    }
    const isRule = name.value === "prefix_rule";
    if (!isRule && !BESIDES.has(name.value)) throw new Unreadable();
    expect("(");
    const given = new Map<string, Value>();
    while (!isSign(")")) {
      const key = peek();
      const named = key.kind === "name" && isSign("=", tokens[at + 1]);
      if (named) at += 2;
      const argument = named ? key.value : ["pattern", "decision"][given.size];
      if (argument === undefined || given.has(argument)) throw new Unreadable();
      given.set(argument, value());
      if (!isSign(")")) expect(",");
    }
    const end = next();
    if (!isRule) continue;
    const {
      pattern,
      decision,
      justification,
      match = [],
      not_match = [],
      ...rest
    } = Object.fromEntries(given) as Record<string, Value | undefined>;
    // Among the rest is `canonical_matching`: letters would have to be compared in another way.
    const known = Object.keys(rest).length === 0 && justification !== "" && decision !== null;
    const rule = known ? ruleOf(pattern, decision) : null;
    if (!rule || !agrees(rule, match, true) || !agrees(rule, not_match, false))
      throw new Unreadable();
    rules.push({ ...rule, file, lines: [name.line, end.line] });
  }
  return rules;
}

/** Where a program may be and which hosts may be reached: nothing about commands. */
const BESIDES = new Set(["host_executable", "network_rule"]);

/** The examples of a rule. Codex refuses the file when one of them is wrong. */
function agrees({ prefix }: Pick<CommandRule, "prefix">, examples: Value, fits: boolean): boolean {
  if (!Array.isArray(examples)) return false;
  return examples.every((example) => {
    const words = typeof example === "string" ? example.trim().split(/\s+/) : example;
    // With quotes the words are not known without a shell.
    if (typeof example === "string" && /['"\\]/.test(example)) return true;
    return (
      Array.isArray(words) &&
      prefix.every((choice, i) => choice.includes(words[i] as string)) === fits
    );
  });
}

const isDecision = (value: unknown): value is Decision =>
  value === "allow" || value === "prompt" || value === "forbidden";

function ruleOf(
  pattern: unknown,
  decision: unknown = "allow",
): Pick<CommandRule, "decision" | "prefix"> | null {
  if (!Array.isArray(pattern) || pattern.length === 0) return null;
  const prefix = pattern.map((word) => (Array.isArray(word) ? word : [word]));
  const plain = prefix.every(
    (words) => words.length > 0 && words.every((word) => typeof word === "string"),
  );
  return plain && isDecision(decision) ? { decision, prefix: prefix as string[][] } : null;
}

/** `[rules] prefix_rules` of `requirements.toml`; undefined for one that says something unknown. */
export function requiredRules(data: Record<string, unknown>, file: string): (CommandRule | null)[] {
  const rules = data.rules as { prefix_rules?: unknown } | undefined;
  if (!Array.isArray(rules?.prefix_rules)) return [];
  return rules.prefix_rules.map((entry: { pattern?: unknown; decision?: unknown } | null) => {
    const pattern = Array.isArray(entry?.pattern)
      ? entry.pattern.map(
          (word: { token?: unknown; any_of?: unknown }) => word?.token ?? word?.any_of,
        )
      : undefined;
    const rule = ruleOf(pattern, entry?.decision);
    return rule && { ...rule, file, lines: [1, 1] };
  });
}
