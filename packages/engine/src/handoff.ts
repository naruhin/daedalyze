/**
 * Who hands work to whom, as the texts of a harness say it. No vendor has a
 * place for the order of agents: a skill or an agent is told in its text to
 * start another one, and the model does it or leaves it out. So a link between
 * them is a step in a text: found, added and taken away here, on plain
 * Markdown, for whichever vendor.
 */

/** An agent a text asks to start. */
export interface HandOff {
  agent: string;
  /** Line of the text, from 0. */
  line: number;
  /** The words that ask for it, in one line. */
  quote: string;
  /** Set for a step written here: such a step can be moved and taken away. */
  step?: {
    /** From 1. */
    number: number;
    /** What the agent is asked to do. */
    task?: string;
  };
}

const HEADING = "## Hand on the work";
const INTRO =
  "Start these agents one after the other, each only after the one before has answered. An agent sees only what you write to it, so give it the task and the answers it needs in full.";

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Words by which a text has an agent start, not only speaks of it. */
const VERB =
  "(?:start|use|call|launch|spawn|run|invoke|delegate|hand|give|send|pass|ask|let|have|dispatch|tell|assign|forward)";
const NOT = /\b(?:not|never|don['’]t|cannot|can['’]t|without|instead of)\s+(?:\w+\s+)?$/i;

/** The section with the steps written here: its lines from the heading to the one after its end. */
function sectionOf(lines: readonly string[]): { from: number; to: number } | undefined {
  const from = lines.findIndex((line) => line.trimEnd() === HEADING);
  if (from < 0) return undefined;
  const next = lines.findIndex((line, i) => i > from && /^#{1,2}\s/.test(line));
  return { from, to: next < 0 ? lines.length : next };
}

const STEP = /^\d+\. Start the agent `([^`]+)`(?:: (.*?))?\.?\s*$/;

interface Step {
  agent: string;
  task?: string;
  /** Its lines, those that belong to it included. */
  from: number;
  to: number;
}

function stepsOf(lines: readonly string[]): Step[] {
  const section = sectionOf(lines);
  if (!section) return [];
  const steps: Step[] = [];
  for (let i = section.from + 1; i < section.to; i++) {
    const m = STEP.exec(lines[i] ?? "");
    if (!m?.[1]) continue;
    let to = i + 1;
    // What somebody wrote below a step, indented, goes with it.
    while (to < section.to && /^\s+\S/.test(lines[to] ?? "")) to++;
    steps.push({ agent: m[1], ...(m[2] ? { task: m[2] } : {}), from: i, to });
  }
  return steps;
}

/** The agents of `names` that a text asks to start, each once: a step written here before other words. */
export function handOffsIn(text: string, names: readonly string[]): HandOff[] {
  if (names.length === 0) return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const found = new Map<string, HandOff>();
  for (const [i, { agent, task, from }] of stepsOf(lines).entries()) {
    if (!names.includes(agent) || found.has(agent)) continue;
    const step = { number: i + 1, ...(task ? { task } : {}) };
    found.set(agent, { agent, line: from, quote: oneLine(lines[from] ?? ""), step });
  }

  const flat = lines.join("\n");
  const starts = [0];
  for (const line of lines) starts.push((starts.at(-1) ?? 0) + line.length + 1);
  const add = (agent: string, at: number) => {
    if (!names.includes(agent) || found.has(agent)) return;
    const line = Math.max(
      0,
      starts.findLastIndex((s) => s <= at),
    );
    found.set(agent, { agent, line, quote: oneLine(lines[line] ?? "").slice(0, 300) });
  };

  // The longest first: `review` must not take the place of `review-api`.
  const any = [...names]
    .sort((a, b) => b.length - a.length)
    .map(escaped)
    .join("|");
  const name = `[\`"'*]{0,3}(?:${any})(?![\\w-])[\`"'*]{0,3}`;
  const list = `${name}(?:\\s*(?:,|→|->|\\b(?:and|or|then)\\b)+\\s*(?:(?:and|or|then)\\s+)?${name})*`;
  const agents = "(?:sub-?)?agents?";
  const asks = new RegExp(
    `\\b${VERB}\\b[^.!?]{0,160}?(?:\\b${agents}:?\\s+(${list})|(?<![\\w-])(${name})\\s+${agents}\\b)`,
    "gi",
  );
  const each = new RegExp(`(?<![\\w-])(?:${any})(?![\\w-])`, "g");
  for (const m of flat.matchAll(asks)) {
    if (NOT.test(flat.slice(Math.max(0, m.index - 40), m.index))) continue;
    const part = m[1] ?? m[2] ?? "";
    const at = m.index + m[0].lastIndexOf(part);
    for (const one of part.matchAll(each)) add(one[0], at + one.index);
  }
  // As a user types it, and as the parameter of the tool.
  const typed = new RegExp(
    `(?:(?<![\\w/])@agent-|\\bsubagent_type["']?\\s*[:=]\\s*["'\`]?)(${any})(?![\\w-])`,
    "g",
  );
  for (const m of flat.matchAll(typed)) add(m[1] ?? "", m.index);
  return [...found.values()].sort((a, b) => a.line - b.line);
}

type Changed = string | { cannot: string };

/** Puts the steps of a section in this order, with new numbers. The other lines of it stay. */
function withSteps(lines: readonly string[], steps: readonly string[][]): string[] {
  const old = stepsOf(lines);
  const first = old[0]?.from ?? 0;
  const inSteps = (i: number) => old.some((s) => i >= s.from && i < s.to);
  const numbered = steps.flatMap(([head = "", ...more], i) => [
    head.replace(/^\d+/, String(i + 1)),
    ...more,
  ]);
  return [
    ...lines.slice(0, first),
    ...numbered,
    ...lines.filter((_, i) => i >= first && !inSteps(i)),
  ];
}

export interface NewStep {
  agent: string;
  /** What it is to do. Default: what the step says already. */
  task?: string;
  /** The agent it comes before; `null`: the last one. Default: where it is, or the last one. */
  before?: string | null;
}

/** The text with a step that hands work to an agent; a step that is there is changed. */
export function withHandOff(text: string, { agent, task, before }: NewStep): Changed {
  const said = task === undefined ? undefined : oneLine(task).replace(/\.$/, "");
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const steps = stepsOf(lines);
  const head = (words: string | undefined) =>
    `1. Start the agent \`${agent}\`${words ? `: ${words}.` : "."}`;
  if (before === agent) return { cannot: `${agent} cannot come before itself` };

  const at = steps.findIndex((s) => s.agent === agent);
  const old = steps[at];
  const blocks = steps.map((s) => ({ agent: s.agent, lines: lines.slice(s.from, s.to) }));
  const own = old
    ? [
        said === undefined ? (lines[old.from] ?? "") : head(said),
        ...lines.slice(old.from + 1, old.to),
      ]
    : [head(said)];
  if (old) blocks.splice(at, 1);
  let place = old && before === undefined ? at : blocks.length;
  if (typeof before === "string") {
    place = blocks.findIndex((b) => b.agent === before);
    if (place < 0) return { cannot: `there is no step for ${before} to come before` };
  }
  blocks.splice(place, 0, { agent, lines: own });

  const section = sectionOf(lines);
  if (steps.length > 0)
    return withSteps(
      lines,
      blocks.map((b) => b.lines),
    ).join("\n");
  if (section) {
    // The heading is there, without a step: they go to its end.
    let end = section.to;
    while (end > section.from + 1 && (lines[end - 1] ?? "").trim() === "") end--;
    return [...lines.slice(0, end), "", ...own, ...lines.slice(end)].join("\n");
  }
  return `${text.replace(/\r\n/g, "\n").trimEnd()}\n\n${HEADING}\n\n${INTRO}\n\n${own.join("\n")}\n`;
}

/** The text without the step for an agent, and without the section when it was the last one. */
export function withoutHandOff(text: string, agent: string): Changed {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const steps = stepsOf(lines);
  const rest = steps.filter((s) => s.agent !== agent);
  if (rest.length === steps.length) return { cannot: `there is no step for ${agent}` };
  const without = withSteps(
    lines,
    rest.map((s) => lines.slice(s.from, s.to)),
  );
  const section = rest.length === 0 ? sectionOf(without) : undefined;
  if (!section) return without.join("\n");
  const left = without.slice(section.from + 1, section.to).join("\n");
  // Words of somebody else stay, and with them the heading.
  if (oneLine(left) !== "" && oneLine(left) !== oneLine(INTRO)) return without.join("\n");
  const kept = `${without.slice(0, section.from).join("\n").trimEnd()}\n`;
  const after = without.slice(section.to).join("\n");
  return after === "" ? kept : `${kept}\n${after}`;
}
