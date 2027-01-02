/**
 * Pictures of the CLI for the README and the docs:
 *   pnpm tsx scripts/terminal-shots.ts [name ...]
 *
 * Runs the real commands on the made-up repository of `terminal-demo.ts` and
 * draws what they print as SVG into `docs/assets/screens/cli-<name>.svg`. Every
 * piece of text has its width set, so columns stay in line in any font. Nothing
 * outside a temporary directory is read; run it again after a change of a screen.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CELL, COLUMNS, DIM, drawLine, esc, FG, inDemo, PAD } from "./terminal-draw.ts";

const SHOTS: Record<string, { argv: string[]; exit?: number; lines?: number }> = {
  start: { argv: [] },
  budget: { argv: ["budget"], lines: 14 },
  lint: { argv: ["lint"], exit: 1 },
  optimize: { argv: ["optimize"], lines: 12 },
  coverage: { argv: ["coverage"], lines: 16 },
  drift: { argv: ["drift"] },
};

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
const names = process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(SHOTS);
delete process.env.npm_command;
await inDemo(async (dz, { tmp, home }) => {
  const imported = await dz(["trace", "import", ".", "--home", home], false);
  if (imported.code !== 0) throw new Error(`trace import: ${imported.stderr}`);
  for (const name of names) {
    const shot = SHOTS[name];
    if (!shot) throw new Error(`no picture ${name}; there are ${Object.keys(SHOTS).join(", ")}`);
    const { code, stdout, stderr } = await dz(shot.argv);
    if (code !== (shot.exit ?? 0)) throw new Error(`${name}: exit ${code}\n${stdout}${stderr}`);
    const text = shot.lines
      ? `${stdout.replace(/^\n+/, "").split("\n").slice(0, shot.lines).join("\n").trimEnd()}\n\n  \u001b[2m… more below\u001b[0m`
      : stdout;
    if (text.includes(tmp)) throw new Error(`${name} shows a path of this machine`);
    writeFileSync(join(out, `cli-${name}.svg`), svg(["dz", ...shot.argv].join(" "), text));
    console.log(`docs/assets/screens/cli-${name}.svg`);
  }
});
