/** What the pictures of the terminal share: the made-up repository to run in, and output drawn as SVG. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../packages/cli/src/index.ts";
import { writeDemo } from "./terminal-demo.ts";

export const COLUMNS = 100;

/** `dz` on the made-up repository, with its past sessions beside it. Nothing of this machine is read. */
export async function inDemo<T>(
  work: (
    dz: (
      argv: string[],
      styled?: boolean,
    ) => Promise<{ code: number; stdout: string; stderr: string }>,
    place: { tmp: string; home: string },
  ) => Promise<T>,
): Promise<T> {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "dz-shots-")));
  const previous = process.cwd();
  try {
    const root = join(tmp, "shop");
    const home = join(tmp, "home");
    mkdirSync(root);
    writeDemo(root, home);
    process.env.XDG_CACHE_HOME = join(tmp, "cache");
    process.env.XDG_DATA_HOME = join(tmp, "data");
    process.chdir(root);
    const dz = async (argv: string[], styled = true) => {
      let stdout = "";
      let stderr = "";
      const code = await run(argv, {
        stdout: (t) => (stdout += t),
        stderr: (t) => (stderr += t),
        ...(styled ? { terminal: { columns: COLUMNS, color: true } } : {}),
      });
      return { code, stdout, stderr };
    };
    return await work(dz, { tmp, home });
  } finally {
    process.chdir(previous);
    rmSync(tmp, { recursive: true, force: true });
  }
}

export const CELL = { w: 8.4, h: 19 };
export const PAD = { x: 18, top: 46, bottom: 14 };
export const FG = "#d7dae0";
export const DIM = "#8b919d";
export const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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

export function drawLine(line: string, row: number): string {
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
