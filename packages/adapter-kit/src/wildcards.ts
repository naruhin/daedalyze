import picomatch from "picomatch";

/** Patterns in which `*` is any text, also none, and everything else is itself. */

/** Whether the pattern takes in this text. In time of the product of the lengths, whatever the pattern. */
export function wildcard(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let from = 0;
  while (t < text.length) {
    // Checked first: a `*` of the text is a letter like any other.
    if (pattern[p] === "*") {
      star = p++;
      from = t;
    } else if (p < pattern.length && pattern[p] === text[t]) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++from;
    } else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

/** Whether there is a text that both patterns take in. */
export function wildcardsMeet(a: string, b: string): boolean {
  // Row by row: whether the rest of `a` from i and the rest of `b` from j can meet.
  let below: boolean[] = [];
  for (let i = a.length; i >= 0; i--) {
    const row: boolean[] = new Array(b.length + 1).fill(false);
    for (let j = b.length; j >= 0; j--) {
      if (i === a.length && j === b.length) row[j] = true;
      else if (a[i] === "*" || b[j] === "*")
        row[j] =
          (a[i] === "*" && ((below[j] ?? false) || (j < b.length && (row[j + 1] ?? false)))) ||
          (b[j] === "*" && ((row[j + 1] ?? false) || (i < a.length && (below[j] ?? false))));
      else row[j] = i < a.length && j < b.length && a[i] === b[j] && (below[j + 1] ?? false);
    }
    below = row;
  }
  return below[0] ?? false;
}

/** `a, b` and lists of globs; a comma inside braces belongs to the glob. */
export function globList(value: unknown): string[] {
  const parts = (text: string) => text.match(/(?:\{[^}]*\}|[^,{]|\{)+/g) ?? [];
  const all = Array.isArray(value) ? value.filter((v) => typeof v === "string") : [value];
  return all
    .flatMap((v) => (typeof v === "string" ? parts(v) : []))
    .map((glob) => glob.trim())
    .filter(Boolean);
}

/** Whether one of the globs takes in a path, hidden files too. */
export function pathMatcher(globs: readonly string[]): (path: string) => boolean {
  return globs.length > 0 ? picomatch([...globs], { dot: true }) : () => false;
}
