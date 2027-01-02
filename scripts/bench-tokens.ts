/**
 * Measures the local token counters and draws the picture in docs/CLI.md:
 *
 *   pnpm bench:tokens            (about a minute; `--no-picture` only prints)
 *
 * The counters: js-tiktoken, which Daedalyze used up to 0.6.2, `tokens-o200k.ts`
 * and the same algorithm in Blood. Each runs in processes of its own, in turns.
 * The text is the Markdown of `docs/` at the tag v0.6.2, so that it stays the same.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const COUNTERS = ["js-tiktoken", "TypeScript", "Blood"] as const;
type Counter = (typeof COUNTERS)[number];
const WORDS = [200, 500, 1000, 2000, 5000, 10_000, 20_000];
/** A word of this length is the example in the picture. */
const EXAMPLE = 2000;
const TAG = "v0.6.2";

interface Result {
  /** Loading the tables and counting all files once, as one command does. */
  first: number;
  /** All files, once the process is warm. */
  docs: number;
  /** The part of it that cuts the text into pieces; not known for js-tiktoken. */
  cut?: number;
  tokens: number;
  bytes: number;
  words: number[];
  /** One line of `─`. */
  line: number;
}

const median = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;
const time = (run: () => unknown): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};
const times = (n: number, run: () => unknown): number =>
  median(Array.from({ length: n }, () => time(run)));

async function load(counter: Counter): Promise<(text: string) => number> {
  if (counter === "TypeScript") {
    return (await import("../packages/engine/src/tokens-o200k.ts")).o200kTokens();
  }
  if (counter === "Blood") {
    return (await import("../packages/engine/src/tokens-blood.ts")).bloodTokens();
  }
  // As in 0.6.2, but for special tokens, which made it throw.
  const require = createRequire(join(root, "packages", "engine", "package.json"));
  const url = pathToFileURL(require.resolve("js-tiktoken")).href;
  const { getEncoding } = (await import(url)) as typeof import("js-tiktoken");
  const encoding = getEncoding("o200k_base");
  return (text) => encoding.encode(text, [], []).length;
}

async function measure(counter: Counter, directory: string): Promise<Result> {
  const texts = readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".md"))
    .sort()
    .map((file) => readFileSync(join(directory, file), "utf8"));
  const start = performance.now();
  const count = await load(counter);
  const all = () => texts.reduce((sum, text) => sum + count(text), 0);
  const tokens = all();
  const first = performance.now() - start;
  const slow = counter === "js-tiktoken";
  if (!slow) for (let i = 0; i < 5; i++) all();
  const docs = times(slow ? 3 : 15, all);
  let cutting: number | undefined;
  if (!slow) {
    const { cut } = await import("../packages/engine/src/tokens-o200k.ts");
    cutting = times(15, () => {
      for (const text of texts) cut(text);
    });
  }
  const long = (text: string) => times(slow ? (text.length > 2000 ? 1 : 3) : 15, () => count(text));
  return {
    first,
    docs,
    ...(cutting === undefined ? {} : { cut: cutting }),
    tokens,
    bytes: texts.reduce((sum, text) => sum + Buffer.byteLength(text), 0),
    words: WORDS.map((n) => long("a".repeat(n))),
    line: long("─".repeat(EXAMPLE)),
  };
}

// ---------- the picture ----------

const number = (value: number): string => Math.round(value).toLocaleString("en-US");
/** Two digits that count: 1.5 ms, 42 ms, 2.3 s. */
function duration(ms: number): string {
  if (ms >= 9950) return `${Math.round(ms / 1000)} s`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms >= 9.95) return `${Math.round(ms)} ms`;
  return ms >= 0.95 ? `${ms.toFixed(1)} ms` : `${ms.toFixed(2)} ms`;
}
/** Two digits that count: 2.5, 35, 3,500. */
const ratio = (slow: number, fast: number): string =>
  Number((slow / fast).toPrecision(2)).toLocaleString("en-US");

const STYLE = `.bg{fill:#ffffff;stroke:#d8d4d3}.fg{fill:#1d1c1f}.dim{fill:#696366}.line{stroke:#e4e0df}.box{fill:#f4f1ef}
.old{fill:#8c8689}.ts{fill:#257de0}.blood{fill:#d7263d}.ring{stroke:#ffffff}
.l-old{stroke:#8c8689}.l-ts{stroke:#257de0}.l-blood{stroke:#d7263d}
@media (prefers-color-scheme:dark){
.bg{fill:#19181a;stroke:#3d3a40}.fg{fill:#f4f1ef}.dim{fill:#a39c9d}.line{stroke:#343136}.box{fill:#252427}
.old{fill:#7f797c}.ts{fill:#338ced}.blood{fill:#e5484d}.ring{stroke:#19181a}
.l-old{stroke:#7f797c}.l-ts{stroke:#338ced}.l-blood{stroke:#e5484d}}
text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;font-size:13px}
.h{font-size:15px;font-weight:700}.s{font-size:12px}.b{font-weight:600}.n{font-size:30px;font-weight:700}
.l{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}`;

const COLOR: Record<Counter, string> = { "js-tiktoken": "old", TypeScript: "ts", Blood: "blood" };
const WIDTH = 880;

function picture(results: Record<Counter, Result>): string {
  const old = results["js-tiktoken"];
  const { TypeScript: ts, Blood: blood } = results;
  const out: string[] = [];
  const text = (x: number, y: number, css: string, value: string, end = false) =>
    out.push(
      `<text x="${x}" y="${y}"${end ? ' text-anchor="end"' : ""} class="${css}">${value}</text>`,
    );
  /** A bar: square at the baseline, round at its end. */
  const bar = (x: number, y: number, width: number, css: string, opacity = 1) => {
    const w = Math.max(width, 2);
    const r = Math.min(4, w / 2);
    out.push(
      `<path d="M${x} ${y}h${(w - r).toFixed(1)}a${r} ${r} 0 0 1 ${r} ${r}v${18 - 2 * r}a${r} ${r} 0 0 1 -${r} ${r}h-${(w - r).toFixed(1)}z" class="${css}"${opacity < 1 ? ` opacity="${opacity}"` : ""}/>`,
    );
  };

  const megabytes = (old.bytes / 1e6).toFixed(2);
  text(28, 42, "fg", "The same token counts, in a fraction of the time");
  out[out.length - 1] = (out.at(-1) as string).replace(
    'class="fg"',
    'class="fg" style="font-size:22px" font-weight="700"',
  );
  text(WIDTH - 28, 42, "dim", "Daedalyze", true);

  const tiles: [string, string, string][] = [
    [
      `${ratio(old.docs, ts.docs)}×`,
      "faster than js-tiktoken,",
      `TypeScript on ${megabytes} MB of Markdown`,
    ],
    [
      `${duration(old.line)} → ${duration(ts.line)}`,
      `for one line of ${number(EXAMPLE)} “─”`,
      "such as a divider in a file",
    ],
    [
      `${ratio(ts.docs - (ts.cut ?? 0), blood.docs - (blood.cut ?? 0))}×`,
      "faster merging in Blood",
      "than in TypeScript",
    ],
  ];
  const tile = (WIDTH - 56 - 2 * 16) / 3;
  for (const [i, [value, first, second]] of tiles.entries()) {
    const x = 28 + i * (tile + 16);
    out.push(`<rect x="${x}" y="64" width="${tile}" height="104" rx="8" class="box"/>`);
    text(x + 18, 104, "fg n", value);
    text(x + 18, 130, "fg", first);
    text(x + 18, 149, "dim", second);
  }

  // Three counters on one scale.
  const left = 128;
  text(28, 206, "fg h", `${number(old.tokens)} tokens in the docs of Daedalyze`);
  text(28, 225, "dim s", "Time to count them once, in a process that is warm");
  const full = WIDTH - 28 - 64 - left;
  for (const [i, name] of COUNTERS.entries()) {
    const y = 242 + i * 30;
    const width = (results[name].docs / old.docs) * full;
    text(28, y + 14, "fg b", name);
    bar(left, y, width, COLOR[name]);
    text(left + Math.max(width, 2) + 8, y + 14, "fg b", duration(results[name].docs));
  }

  // The two that share an algorithm, larger.
  const half = 400;
  text(28, 372, "fg h", "The same algorithm in two languages");
  text(28, 391, "dim s", "The two short bars from above, on a scale of their own");
  const widest = Math.max(ts.docs, blood.docs);
  const scale = (half - left - 56) / widest;
  for (const [i, name] of (["TypeScript", "Blood"] as const).entries()) {
    const { docs, cut = 0 } = results[name];
    const y = 434 + i * 62;
    text(28, y + 14, "fg b", name);
    out.push(
      `<rect x="${left}" y="${y}" width="${(cut * scale - 2).toFixed(1)}" height="18" class="${COLOR[name]}" opacity=".4"/>`,
    );
    bar(left + cut * scale, y, (docs - cut) * scale, COLOR[name]);
    text(left + docs * scale + 8, y + 14, "fg b", duration(docs));
    text(left, y + 34, "dim s", `cutting ${duration(cut)}`);
    text(left + cut * scale, y + 34, "dim s", `merging ${duration(docs - cut)}`);
  }
  text(28, 566, "dim s", "Both cut the text with the regular expression of V8.");
  text(28, 583, "dim s", "Only the merging of byte pairs is written in Blood.");

  // Time against the length of a word; both axes logarithmic.
  const box = { x: 500, y: 412, w: 256, h: 138 };
  text(456, 372, "fg h", "One long word");
  text(456, 391, "dim s", "Time by its number of letters; each line of the grid is 100 times more");
  const [low, high] = [0.01, 100_000];
  const px = (n: number) =>
    box.x +
    (Math.log(n / (WORDS[0] as number)) /
      Math.log((WORDS.at(-1) as number) / (WORDS[0] as number))) *
      box.w;
  const py = (ms: number) => box.y + box.h * (1 - Math.log(ms / low) / Math.log(high / low));
  for (const [ms, label] of [
    [0.01, "0.01 ms"],
    [1, "1 ms"],
    [100, "0.1 s"],
    [10_000, "10 s"],
  ] as const) {
    const y = py(ms).toFixed(1);
    out.push(`<path d="M${box.x} ${y}H${box.x + box.w}" class="line"/>`);
    text(box.x - 8, Number(y) + 4, "dim s", label, true);
  }
  for (const n of [200, 2000, 20_000]) {
    out.push(
      `<text x="${px(n).toFixed(1)}" y="${box.y + box.h + 18}" text-anchor="middle" class="dim s">${number(n)}</text>`,
    );
  }
  for (const name of COUNTERS) {
    const { words } = results[name];
    const points = words.map(
      (ms, i) => `${px(WORDS[i] as number).toFixed(1)} ${py(ms).toFixed(1)}`,
    );
    out.push(`<path d="M${points.join("L")}" class="l l-${COLOR[name]}"/>`);
    const [x, y] = (points.at(-1) as string).split(" ").map(Number) as [number, number];
    out.push(`<circle cx="${x}" cy="${y}" r="5" stroke-width="2" class="${COLOR[name]} ring"/>`);
    const shift = name === "TypeScript" ? -9 : name === "Blood" ? 9 : 0;
    text(x + 12, y + 4 + shift, "fg s", `${name === "TypeScript" ? "TS" : name}`);
    const last = out.pop() as string;
    out.push(
      last.replace(
        "</text>",
        ` <tspan class="b">${duration(words.at(-1) as number)}</tspan></text>`,
      ),
    );
  }

  const node = `Node.js ${process.versions.node.split(".").slice(0, 2).join(".")}`;
  out.push(`<path d="M28 604H${WIDTH - 28}" class="line"/>`);
  text(
    28,
    626,
    "dim s",
    `Medians on one desktop computer, ${node}, encoding o200k_base. Measure it yourself: pnpm bench:tokens`,
  );
  const label = `Counting ${number(old.tokens)} tokens: js-tiktoken ${duration(old.docs)}, the counter of Daedalyze in TypeScript ${duration(ts.docs)}, the same in Blood ${duration(blood.docs)}.`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="644" viewBox="0 0 ${WIDTH} 644" role="img" aria-label="${label}">
<style>
${STYLE}
</style>
<rect x=".5" y=".5" width="${WIDTH - 1}" height="643" rx="10" class="bg"/>
${out.join("\n")}
</svg>
`;
}

// ---------- run ----------

const child = process.argv.indexOf("--child");
if (child >= 0) {
  const [, name, directory] = process.argv.slice(child);
  console.log(JSON.stringify(await measure(name as Counter, directory as string)));
} else {
  const directory = mkdtempSync(join(tmpdir(), "dz-bench-"));
  try {
    const archive = execFileSync("git", ["archive", "--format=tar", TAG, "docs"], {
      cwd: root,
      maxBuffer: 256 * 1024 * 1024,
    });
    execFileSync("tar", ["-xf", "-"], { cwd: directory, input: archive });
    const run = (name: Counter): Result =>
      JSON.parse(
        execFileSync(
          process.execPath,
          ["--import", "tsx", fileURLToPath(import.meta.url), "--child", name, directory],
          { cwd: root, encoding: "utf8" },
        ),
      ) as Result;
    const old = [run("js-tiktoken")];
    const ts: Result[] = [];
    const blood: Result[] = [];
    for (let i = 0; i < 5; i++) {
      ts.push(run("TypeScript"));
      blood.push(run("Blood"));
    }
    const middle = (runs: Result[]): Result => {
      const of = (pick: (r: Result) => number) => median(runs.map(pick));
      const [one] = runs as [Result];
      return {
        ...one,
        first: of((r) => r.first),
        docs: of((r) => r.docs),
        ...(one.cut === undefined ? {} : { cut: of((r) => r.cut ?? 0) }),
        words: WORDS.map((_, i) => of((r) => r.words[i] as number)),
        line: of((r) => r.line),
      };
    };
    const results = { "js-tiktoken": middle(old), TypeScript: middle(ts), Blood: middle(blood) };
    if (new Set(COUNTERS.map((name) => results[name].tokens)).size > 1) {
      throw new Error("the counters do not agree");
    }
    console.table(
      Object.fromEntries(
        COUNTERS.map((name) => {
          const r = results[name];
          return [
            name,
            {
              "first count": duration(r.first),
              docs: duration(r.docs),
              cutting: r.cut === undefined ? "" : duration(r.cut),
              [`${EXAMPLE} ─`]: duration(r.line),
              ...Object.fromEntries(WORDS.map((n, i) => [`${n}`, duration(r.words[i] as number)])),
            },
          ];
        }),
      ),
    );
    console.log(`${number(results.Blood.tokens)} tokens, ${number(results.Blood.bytes)} bytes`);
    if (!process.argv.includes("--no-picture")) {
      const file = join(root, "docs", "assets", "screens", "token-bench.svg");
      writeFileSync(file, picture(results));
      console.log(`drew ${file}`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
