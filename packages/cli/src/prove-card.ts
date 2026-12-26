/**
 * The result of `dz prove` as a picture: one SVG file without scripts, fonts or
 * links, so that GitHub shows it in a README. It has a ground of its own and
 * follows the light or dark scheme of the reader. Names come from the
 * repository and are escaped; prompts, replies and paths are not on it.
 */
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { UsageError } from "./harness.ts";
import { spentShort } from "./model.ts";
import { vendorName } from "./page.ts";
import {
  deltaText,
  meaning,
  type ProofResult,
  scoreText,
  spanText,
  tellingText,
  verdictWord,
} from "./prove-result.ts";
import { cut, plainText, wrap } from "./style.ts";
import { chanceText } from "./verdict-text.ts";

/** In every card; a file without it is not overwritten. */
const MARK = "daedalyze-card";

/** Throws when the card could not be written there. */
export async function checkCardFile(file: string): Promise<void> {
  if (!/\.svg$/i.test(file))
    throw new UsageError("--card writes an SVG: give a file name ending in .svg");
  const path = resolve(file);
  if (!(await stat(dirname(path)).catch(() => undefined))?.isDirectory()) {
    throw new UsageError(`--card ${file}: its directory does not exist`);
  }
  const before = await stat(path).catch(() => undefined);
  if (before && !(before.isFile() && (await readFile(path, "utf8")).includes(MARK))) {
    throw new UsageError(`--card ${file} exists and is not a card; give another name`);
  }
}

const WIDTH = 760;
const PAD = 28;
const RIGHT = WIDTH - PAD;
const PLOT = { x: 178, width: 460 };
const BAR = 16;
/** Width of a character of the monospace text at 13 px. */
const CELL = 7.8;

const esc = (raw: string): string =>
  plainText(raw)
    // Neither in XML: lone surrogates and the two last code points of the plane.
    .replace(
      /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]|[\ufffe\uffff]/g,
      "\ufffd",
    )
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const fix = (n: number) => String(Math.round(n * 100) / 100);

const STYLE = `
.bg{fill:#ffffff;stroke:#d8d4d3}.fg{fill:#1d1c1f}.dim{fill:#696366}.line{stroke:#e4e0df}
.with{fill:#257de0}.without{fill:#8c8689}.whisker{stroke:#1d1c1f}.box{fill:#f4f1ef}
.good{fill:#1c7f4b}.bad{fill:#b8500f}.none{fill:#696366}.on{stroke:#ffffff}
@media (prefers-color-scheme:dark){
.bg{fill:#19181a;stroke:#3d3a40}.fg{fill:#f4f1ef}.dim{fill:#a39c9d}.line{stroke:#343136}
.with{fill:#338ced}.without{fill:#7f797c}.whisker{stroke:#f4f1ef}.box{fill:#252427}
.good{fill:#5fcf98}.bad{fill:#ff9559}.none{fill:#a39c9d}.on{stroke:#19181a}}
text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;font-size:13px}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace}`;

/** A sign beside the word: colour alone does not say it. */
function sign(kind: ProofResult["arm"]["verdict"]["kind"], x: number, y: number): string {
  const [tone, path] = {
    helps: ["good", "M-4 0l3 3l5-6"],
    harms: ["bad", "M-3-3l6 6M3-3l-6 6"],
    "no-difference": ["none", "M-4-2h8M-4 2h8"],
    "not-used": ["none", "M-4 0h8"],
    "not-enough-data": ["none", "M-4 0h.01M0 0h.01M4 0h.01"],
  }[kind] as [string, string];
  return `<g transform="translate(${x} ${y})"><circle r="10" class="${tone}"/><path d="${path}" class="on" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></g>`;
}

function bar(
  name: string,
  tone: "with" | "without",
  mean: number | null,
  range: ProofResult["range"]["with"],
  y: number,
): string {
  const at = (score: number) => PLOT.x + score * PLOT.width;
  const mid = y + BAR / 2;
  const width = (mean ?? 0) * PLOT.width;
  const r = Math.min(4, width);
  const out = [
    `<text x="${PAD}" y="${y + 7}" class="fg" font-weight="600">${name}</text>`,
    `<text x="${PAD}" y="${y + 23}" class="dim" style="font-size:12px">runs ${spanText(range)}</text>`,
  ];
  if (width > 0) {
    out.push(
      `<path d="M${PLOT.x} ${y}h${fix(width - r)}a${fix(r)} ${fix(r)} 0 0 1 ${fix(r)} ${fix(r)}v${fix(BAR - 2 * r)}a${fix(r)} ${fix(r)} 0 0 1 ${fix(-r)} ${fix(r)}h${fix(r - width)}z" class="${tone}"/>`,
    );
  }
  if (range && range[1] > range[0]) {
    const [low, high] = [at(range[0]), at(range[1])];
    out.push(
      `<path d="M${fix(low)} ${mid}H${fix(high)}M${fix(low)} ${mid - 5}v10M${fix(high)} ${mid - 5}v10" class="whisker" stroke-width="1.5"/>`,
    );
  }
  out.push(
    `<text x="${RIGHT}" y="${y + 15}" text-anchor="end" class="fg" style="font-size:20px" font-weight="700">${scoreText(mean)}</text>`,
  );
  return out.join("\n");
}

function facts(r: ProofResult): [string, string][] {
  const v = r.arm.verdict;
  const { wanted, unwanted } = r.use;
  const models =
    r.models.length > 1 ? `${r.models[0]} and ${r.models.length - 1} more` : r.models[0];
  const notes = [
    ...(r.stopped ? ["cut short"] : []),
    ...(r.broken ? [`${r.broken.runs} broke`] : []),
  ];
  const all = Math.max(r.arm.scenarios.length, r.written?.cases ?? 0);
  const written = r.written?.cases ?? 0;
  return [
    [
      "Runs",
      `${r.runs}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}, ${v.runs}+ per case and side`,
    ],
    [
      "Cases",
      `${v.cases < all ? `${v.cases} of ${all} scored` : all}${
        written === 0
          ? ""
          : written < all
            ? `, ${written} written by a model`
            : ", written by a model"
      }`,
    ],
    [
      "Difference",
      deltaText(r.arm)
        ? `${deltaText(r.arm)} without it${v.p === null ? "" : `, ${chanceText(v)}`}`
        : "-",
    ],
    [
      "Used",
      wanted
        ? `in ${wanted.used} of ${wanted.runs} runs that should`
        : unwanted
          ? `in ${unwanted.used} of ${unwanted.runs} that should not`
          : "not known",
    ],
    ["Cost", spentShort({ ...r, costUsd: r.costUsd + (r.written?.costUsd ?? 0) })],
    ["Date", r.date],
    ["Model", models ?? "not reported"],
    ["Agent", r.cli ?? vendorName(r.arm.vendor)],
  ];
}

/** Lines of at most `width` characters; a word that is too long is broken. */
const lines = (text: string, width: number): string[] =>
  wrap(text, width).flatMap((line) => line.match(new RegExp(`.{1,${width}}`, "gu")) ?? []);

export function cardSvg(r: ProofResult): string {
  const { arm } = r;
  const word = verdictWord(arm.verdict);
  const title = cut(plainText(r.label), 52);
  const out: string[] = [];
  let y = 38;
  out.push(
    `<text x="${PAD}" y="${y}" class="dim">Does it help? Tested with it and without it</text>`,
    `<text x="${RIGHT}" y="${y}" text-anchor="end" class="dim">Daedalyze</text>`,
  );
  y += 34;
  out.push(
    `<text x="${PAD}" y="${y}" class="fg" style="font-size:22px" font-weight="700">${esc(title)}</text>`,
  );
  y += 32;
  out.push(
    sign(arm.verdict.kind, PAD + 10, y - 6),
    `<text x="${PAD + 28}" y="${y}" class="fg" style="font-size:18px" font-weight="700">${word[0]?.toUpperCase()}${word.slice(1)}<tspan class="dim" style="font-size:13px" font-weight="400" dx="8">on ${esc(vendorName(arm.vendor))}</tspan></text>`,
  );
  y += 24;
  const telling = tellingText(r);
  for (const line of [...meaning(r), ...(telling ? [telling] : [])].flatMap((m) => wrap(m, 96))) {
    out.push(`<text x="${PAD}" y="${y}" class="dim">${esc(line)}</text>`);
    y += 18;
  }
  y += 14;
  const top = y;
  const bottom = top + 88;
  for (const tick of [0, 0.5, 1]) {
    const x = PLOT.x + tick * PLOT.width;
    out.push(
      `<path d="M${x} ${top - 6}V${bottom}" class="line"/>`,
      `<text x="${x}" y="${bottom + 16}" text-anchor="middle" class="dim" style="font-size:12px">${tick}</text>`,
    );
  }
  out.push(
    `<text x="${RIGHT}" y="${bottom + 16}" text-anchor="end" class="dim" style="font-size:12px">mean score</text>`,
    bar("with it", "with", arm.with, r.range.with, top + 6),
    bar("without it", "without", arm.without, r.range.without, top + 50),
  );
  y = bottom + 46;
  facts(r).forEach(([name, value], i) => {
    const x = PAD + (i % 2) * 352;
    const row = y + Math.floor(i / 2) * 22;
    out.push(
      `<text x="${x}" y="${row}" class="dim">${name}</text>`,
      `<text x="${x + 82}" y="${row}" class="fg">${esc(cut(plainText(value), 38))}</text>`,
    );
  });
  y += 4 * 22 + 4;
  const command = lines(plainText(r.command), Math.floor((RIGHT - PAD - 24) / CELL));
  out.push(
    `<rect x="${PAD}" y="${y}" width="${RIGHT - PAD}" height="${command.length * 18 + 16}" rx="6" class="box"/>`,
  );
  for (const line of command) {
    y += 18;
    // The width is set, so that it stays in the box in any font.
    out.push(
      `<text x="${PAD + 12}" y="${y + 3}" class="fg mono" textLength="${fix([...line].length * CELL)}" lengthAdjust="spacingAndGlyphs" xml:space="preserve">${esc(line)}</text>`,
    );
  }
  const height = y + 16 + PAD;
  const label = `${title}: ${word}. Mean score ${scoreText(arm.with)} with it, ${scoreText(arm.without)} without it, ${r.runs} runs.`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="${esc(label)}" data-made-by="${MARK}">
<style>${STYLE}
</style>
<rect x=".5" y=".5" width="${WIDTH - 1}" height="${height - 1}" rx="10" class="bg"/>
${out.join("\n")}
</svg>
`;
}
