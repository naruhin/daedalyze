/**
 * Pictures of the CLI for the README:
 *   pnpm tsx scripts/terminal-shots.ts [name ...]
 *
 * Runs the real commands on the made-up repository of `terminal-demo.ts` and
 * draws what they print as SVG into `docs/assets/screens/cli-<name>.svg`. Every
 * piece of text has its width set, so columns stay in line in any font. Nothing
 * outside a temporary directory is read; run it again after a change of a screen.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../packages/cli/src/index.ts";
import { writeDemo } from "./terminal-demo.ts";

const COLUMNS = 100;
const SHOTS: Record<string, { argv: string[]; exit?: number; lines?: number }> = {
  start: { argv: [] },
  budget: { argv: ["budget"], lines: 14 },
  lint: { argv: ["lint"], exit: 1 },
  optimize: { argv: ["optimize"], lines: 12 },
  coverage: { argv: ["coverage"], lines: 16 },
  drift: { argv: ["drift"] },
};

// ---------- ANSI to SVG ----------

const CELL = { w: 8.4, h: 19 };
const PAD = { x: 18, top: 46, bottom: 14 };
const FG = "#d7dae0";
const DIM = "#8b919d";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fix = (n: number) => String(Math.round(n * 100) / 100);

/** A colour of the 256-colour cube; the CLI uses no others. */
function colour(n: number): string {
  if (n >= 232) return `#${(8 + (n - 232) * 10).toString(16).padStart(2, "0").repeat(3)}`;
  const level = (v: number) => (v === 0 ? 0 : 55 + v * 40);
  const c = n - 16;
  return `#${[Math.floor(c / 36), Math.floor(c / 6) % 6, c % 6]
    .map((v) => level(v).toString(16).padStart(2, "0"))
    .join("")}`;
}

interface Run {
  text: string;
  fill: string;
  bold: boolean;
}

function runsOf(line: string): Run[] {
  const runs: Run[] = [];
  let fill = FG;
  let bold = false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the escapes are what it splits at
  for (const part of line.split(/(\u001b\[[\d;]*m)/)) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the same
    const sgr = /^\u001b\[([\d;]*)m$/.exec(part)?.[1];
    if (sgr === undefined) {
      if (part) runs.push({ text: part, fill, bold });
    } else if (sgr === "0") {
      fill = FG;
      bold = false;
    } else if (sgr === "1") bold = true;
    else if (sgr === "2") fill = DIM;
    else fill = colour(Number(sgr.split(";")[2]));
  }
  return runs;
}

function drawLine(line: string, row: number): string {
  const y = PAD.top + row * CELL.h;
  let col = 0;
  let out = "";
  for (const { text, fill, bold } of runsOf(line)) {
    // Runs of blocks and rules are shapes: glyphs would leave gaps between cells and lines.
    for (const piece of text.match(/█+|─+| {2,}|(?:(?! {2})[^█─])+/g) ?? []) {
      const x = PAD.x + col * CELL.w;
      const width = piece.length * CELL.w;
      col += piece.length;
      if (piece.startsWith("█"))
        out += `<rect x="${fix(x)}" y="${y + 3}" width="${fix(width)}" height="13" fill="${fill}"/>`;
      else if (piece.startsWith("─"))
        out += `<rect x="${fix(x)}" y="${y + 9}" width="${fix(width)}" height="1" fill="#454b57"/>`;
      else if (piece.trim())
        out += `<text x="${fix(x)}" y="${y + 14}" fill="${fill}"${bold ? ' font-weight="700"' : ""} textLength="${fix(width)}" lengthAdjust="spacingAndGlyphs" xml:space="preserve">${esc(piece)}</text>`;
    }
  }
  return out;
}

function svg(command: string, output: string): string {
  const lines = output.replace(/^\n+|\s+$/g, "").split("\n");
  const width = Math.ceil(PAD.x * 2 + COLUMNS * CELL.w);
  const height = PAD.top + lines.length * CELL.h + PAD.bottom;
  const dots = ["#ff5f57", "#febc2e", "#28c840"]
    .map((fill, i) => `<circle cx="${22 + i * 18}" cy="18" r="5.5" fill="${fill}"/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Output of ${esc(command)}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace" font-size="14">
<rect x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="10" fill="#14161b" stroke="#343944"/>
${dots}<text x="${width / 2}" y="23" text-anchor="middle" fill="${DIM}" font-size="13">~/shop $ <tspan fill="${FG}" font-weight="700">${esc(command)}</tspan></text>
${lines
  .map((line, i) => drawLine(line, i))
  .filter(Boolean)
  .join("\n")}
</svg>
`;
}

// ---------- the commands ----------

const out = join(fileURLToPath(new URL(".", import.meta.url)), "../docs/assets/screens");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "dz-shots-")));
const names = process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(SHOTS);
const previous = process.cwd();
try {
  const root = join(tmp, "shop");
  const home = join(tmp, "home");
  mkdirSync(root);
  writeDemo(root, home);
  process.env.XDG_CACHE_HOME = join(tmp, "cache");
  process.env.XDG_DATA_HOME = join(tmp, "data");
  delete process.env.npm_command;
  process.chdir(root);

  const dz = async (argv: string[], styled: boolean) => {
    let stdout = "";
    let stderr = "";
    const code = await run(argv, {
      stdout: (t) => (stdout += t),
      stderr: (t) => (stderr += t),
      ...(styled ? { terminal: { columns: COLUMNS, color: true } } : {}),
    });
    return { code, stdout, stderr };
  };
  const imported = await dz(["trace", "import", ".", "--home", home], false);
  if (imported.code !== 0) throw new Error(`trace import: ${imported.stderr}`);
  for (const name of names) {
    const shot = SHOTS[name];
    if (!shot) throw new Error(`no picture ${name}; there are ${Object.keys(SHOTS).join(", ")}`);
    const { code, stdout, stderr } = await dz(shot.argv, true);
    if (code !== (shot.exit ?? 0)) throw new Error(`${name}: exit ${code}\n${stdout}${stderr}`);
    const text = shot.lines
      ? `${stdout.replace(/^\n+/, "").split("\n").slice(0, shot.lines).join("\n").trimEnd()}\n\n  \u001b[2m… more below\u001b[0m`
      : stdout;
    if (text.includes(tmp)) throw new Error(`${name} shows a path of this machine`);
    writeFileSync(join(out, `cli-${name}.svg`), svg(["dz", ...shot.argv].join(" "), text));
    console.log(`docs/assets/screens/cli-${name}.svg`);
  }
} finally {
  process.chdir(previous);
  rmSync(tmp, { recursive: true, force: true });
}
