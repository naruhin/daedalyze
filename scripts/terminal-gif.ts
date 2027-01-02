/**
 * The moving picture at the top of the README:
 *   pnpm tsx scripts/terminal-gif.ts [--out <file>]
 *
 * Three commands of a first visit on the made-up repository of `terminal-demo.ts`, with what
 * they really print. Chrome draws the pictures. Run it again after a change of these screens.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gifOf, type Picture, readPng } from "../packages/ui/scripts/gif-file.ts";
import { CELL, COLUMNS, DIM, drawLine, FG, inDemo, PAD } from "./terminal-draw.ts";

const NAME = "npx @daedalyze/cli";
/** Lines the window holds: the whole start screen. */
const ROWS = 31;
/** Twice the size it is shown in, so that the text is sharp on a dense screen. */
const SCALE = 2;
const WIDTH = Math.ceil(PAD.x * 2 + COLUMNS * CELL.w);
const HEIGHT = PAD.top + ROWS * CELL.h + PAD.bottom;
const PROMPT = "\u001b[2m~/shop $\u001b[0m ";

interface Frame {
  lines: string[];
  delay: number;
}

// ---------- what is on the screen, and for how long ----------

process.env.npm_command = "exec";
const frames = await inDemo(async (dz, { tmp, home }) => {
  const out: Frame[] = [];
  const screen: string[] = [];
  const show = (delay: number, typed?: string) =>
    out.push({ lines: [...screen, ...(typed === undefined ? [] : [PROMPT + typed])], delay });
  /** Types a command, then prints its output; with `stop` it waits once before the line with this text. */
  const command = async (args: string, real: string[], hold: number, stop?: [string, number]) => {
    const { code, stdout, stderr } = await dz(real, real.length === 0 || real[0] !== "trace");
    if (code !== 0) throw new Error(`${args}: exit ${code}\n${stdout}${stderr}`);
    if (stdout.includes(tmp)) throw new Error(`${args} shows a path of this machine`);
    const full = `${NAME}${args ? ` ${args}` : ""}`;
    // The name is pasted, the rest is typed.
    show(500, "");
    if (args) show(300, `${NAME} `);
    show(600, full);
    screen.push(`${PROMPT}\u001b[1m${full}\u001b[0m`);
    const lines = stdout.replace(/^\n+|\s+$/g, "").split("\n");
    const at = stop ? lines.findIndex((l) => l.includes(stop[0])) : -1;
    if (stop && at < 0) throw new Error(`${args} does not print "${stop[0]}"`);
    if (stop) {
      screen.push(...lines.slice(0, at));
      show(stop[1]);
    }
    screen.push(...lines.slice(Math.max(at, 0)), "");
    show(hold);
  };
  await command("", [], 3400);
  await command("trace import", ["trace", "import", ".", "--home", home], 900);
  await command("coverage", ["coverage"], 4200, ["Findings", 2600]);
  return out;
});

// ---------- pictures ----------

const svg = ({ lines }: Frame): string => {
  const seen = lines.slice(-ROWS);
  const dots = ["#ff5f57", "#febc2e", "#28c840"]
    .map((fill, i) => `<circle cx="${22 + i * 18}" cy="18" r="5.5" fill="${fill}"/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" font-family="Consolas, Menlo, 'Liberation Mono', monospace" font-size="14" style="display:block">
<rect width="${WIDTH}" height="${HEIGHT}" fill="#14161b"/>${dots}
<text x="${WIDTH / 2}" y="23" text-anchor="middle" fill="${DIM}" font-size="13">~/shop <tspan fill="${FG}">a made-up repository</tspan></text>
${seen.map(drawLine).join("\n")}</svg>`;
};

const browser = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((b) => existsSync(b));
if (!browser) throw new Error("no Chrome or Edge found");

const work = mkdtempSync(join(tmpdir(), "dz-gif-"));
/** Pictures in one shot, below each other: a start of the browser takes longer than a picture. */
const AT_ONCE = 6;
const pictures: Picture[] = [];
try {
  for (let i = 0; i < frames.length; i += AT_ONCE) {
    const some = frames.slice(i, i + AT_ONCE);
    const page = join(work, `${i}.html`);
    const file = join(work, `${i}.png`);
    writeFileSync(
      page,
      `<!doctype html><meta charset="utf-8"><body style="margin:0">${some.map(svg).join("")}</body>`,
    );
    execFileSync(
      browser,
      [
        ...["--headless=new", "--disable-gpu", "--hide-scrollbars"],
        `--user-data-dir=${join(work, "profile")}`,
        `--force-device-scale-factor=${SCALE}`,
        `--window-size=${WIDTH},${HEIGHT * some.length}`,
        `--screenshot=${file}`,
        pathToFileURL(page).href,
      ],
      { stdio: "ignore" },
    );
    const sheet = readPng(file);
    const [width, height] = [WIDTH * SCALE, HEIGHT * SCALE];
    if (sheet.width !== width || sheet.height !== height * some.length)
      throw new Error(`a shot of ${sheet.width} x ${sheet.height}`);
    const size = width * height * 4;
    for (let n = 0; n < some.length; n++)
      pictures.push({ width, height, data: sheet.data.slice(n * size, (n + 1) * size) });
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const at = process.argv.indexOf("--out");
const here = fileURLToPath(new URL(".", import.meta.url));
const out = resolve(
  process.argv[at + 1] && at > 0
    ? (process.argv[at + 1] as string)
    : join(here, "../docs/assets/screens/start.gif"),
);
writeFileSync(
  out,
  gifOf(pictures.map((picture, i) => ({ picture, delay: (frames[i] as Frame).delay }))),
);
const seconds = frames.reduce((sum, f) => sum + f.delay, 0) / 1000;
console.log(
  `${out}: ${frames.length} pictures, ${seconds} s, ${(statSync(out).size / 1e6).toFixed(2)} MB`,
);
