/** Unified diffs of whole texts, for previews and for the judge. */

const CONTEXT = 3;
/** Above this many compared pairs the differing part is shown as replaced. */
const MAX_PAIRS = 4_000_000;

type Line = { sign: " " | "-" | "+"; text: string };

const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

function compare(before: readonly string[], after: readonly string[]): Line[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  const out: Line[] = before.slice(0, head).map((text) => ({ sign: " ", text }));

  if (a.length * b.length > MAX_PAIRS) {
    for (const text of a) out.push({ sign: "-", text });
    for (const text of b) out.push({ sign: "+", text });
  } else {
    // Longest common subsequence of a[i..] and b[j..].
    const width = b.length + 1;
    const common = new Uint32Array((a.length + 1) * width);
    const at = (i: number, j: number) => common[i * width + j] as number;
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        common[i * width + j] =
          a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        out.push({ sign: " ", text: a[i++] as string });
        j++;
      } else if (i < a.length && (j === b.length || at(i + 1, j) >= at(i, j + 1)))
        out.push({ sign: "-", text: a[i++] as string });
      else out.push({ sign: "+", text: b[j++] as string });
    }
  }
  for (const text of before.slice(before.length - tail)) out.push({ sign: " ", text });
  return out;
}

/**
 * Unified diff of a file; `null` stands for a file that is not there. Lines
 * that differ in their ending only are shown as changed, with `\r` left in.
 */
export function unifiedDiff(
  file: string,
  before: string | null,
  after: string | null,
  context = CONTEXT,
): string {
  const lines = compare(linesOf(before ?? ""), linesOf(after ?? ""));
  const out = [
    `--- ${before === null ? "/dev/null" : `a/${file}`}`,
    `+++ ${after === null ? "/dev/null" : `b/${file}`}`,
  ];
  const near = lines.map(() => false);
  lines.forEach((line, i) => {
    if (line.sign === " ") return;
    near.fill(true, Math.max(0, i - context), Math.min(lines.length, i + context + 1));
  });
  const count = { " ": 0, "-": 0, "+": 0 };
  for (let i = 0; i < lines.length; ) {
    if (!near[i]) {
      count[(lines[i] as Line).sign]++;
      i++;
      continue;
    }
    let end = i;
    while (end < lines.length && near[end]) end++;
    const hunk = lines.slice(i, end);
    const size = (sign: "-" | "+") => hunk.filter((l) => l.sign === " " || l.sign === sign).length;
    const range = (sign: "-" | "+") => {
      const n = size(sign);
      return `${count[" "] + count[sign] + (n > 0 ? 1 : 0)},${n}`;
    };
    out.push(`@@ -${range("-")} +${range("+")} @@`);
    for (const line of hunk) {
      out.push(line.sign + line.text.replace(/\n$/, ""));
      if (!line.text.endsWith("\n")) out.push("\\ No newline at end of file");
      count[line.sign]++;
    }
    i = end;
  }
  return `${out.join("\n")}\n`;
}
