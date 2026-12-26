/**
 * Makes the moving picture of the Live screen for the README from the demo:
 *   pnpm --filter @daedalyze/ui gif [--frames 38] [--every 400] [--look blocks] [--out <file>]
 * It takes the pictures with `shot.ts` and writes docs/assets/screens/live.gif. The demo
 * session begins at the load, so two runs show the same steps.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import gifenc from "gifenc";

const { applyPalette, GIFEncoder, quantize } = gifenc;

const here = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (name: string, fallback: string): string => {
  const at = args.indexOf(`--${name}`);
  return (at >= 0 ? args[at + 1] : undefined) ?? fallback;
};
const count = Number(option("frames", "38"));
const every = Number(option("every", "400"));
const out = resolve(option("out", join(here, "../../docs/assets/screens/live.gif")));
/** The first picture, once the map stands still. */
const START_MS = 2000;

interface Picture {
  width: number;
  height: number;
  /** Red, green, blue and opacity of each pixel. */
  data: Uint8Array;
}

/** Reads the PNG files of Chrome: 8 bits a channel, not interlaced. */
function readPng(file: string): Picture {
  const png = readFileSync(file);
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const [depth, colour, interlaced] = [png[24], png[25], png[28]];
  if (depth !== 8 || (colour !== 2 && colour !== 6) || interlaced !== 0)
    throw new Error(`${file}: a kind of PNG this script does not read`);
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT")
      parts.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const channels = colour === 6 ? 4 : 3;
  const stride = width * channels;
  const lines = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const left = x >= channels ? (lines[at - channels] as number) : 0;
      const up = y > 0 ? (lines[at - stride] as number) : 0;
      const corner = x >= channels && y > 0 ? (lines[at - stride - channels] as number) : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const [a, b, c] = [
          Math.abs(up - corner),
          Math.abs(left - corner),
          Math.abs(left + up - 2 * corner),
        ];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      lines[at] = (raw[y * (stride + 1) + 1 + x] as number) + guess;
    }
  }
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let i = 0; i < width * height; i++)
    for (let c = 0; c < 3; c++) data[i * 4 + c] = lines[i * channels + c] as number;
  return { width, height, data };
}

const times = Array.from({ length: count }, (_, i) => START_MS + i * every);
const printed = execFileSync(
  process.execPath,
  [
    ...process.execArgv,
    join(here, "scripts/shot.ts"),
    "live",
    ...["--query", "vendor=claude-code", "--query", "session=demo"],
    ...["--query", `look=${option("look", "blocks")}`],
    ...["--size", "1250,800", "--scale", "0.8", "--port", "4720"],
    ...["--dark", "--motion", "--after", times.join(",")],
  ],
  { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
);
const files = printed.split(/\r?\n/).filter((line) => line.endsWith("ms.png"));
if (files.length !== count) throw new Error(`${files.length} pictures instead of ${count}`);
const pictures = files.map(readPng);
const { width, height } = pictures[0] as Picture;

// One palette for all, from every 5th pixel of every 6th picture: colours do not flicker.
const sampled = pictures.filter((_, i) => i % 6 === 0);
const sample = new Uint8Array(sampled.length * Math.ceil((width * height) / 5) * 4);
let filled = 0;
for (const { data } of sampled)
  for (let i = 0; i < width * height; i += 5) {
    sample.set(data.subarray(i * 4, i * 4 + 4), filled);
    filled += 4;
  }
const palette = quantize(sample.subarray(0, filled), 255);
/** The last colour stands for "as in the picture before". */
const SAME = palette.length;
const colours = [...palette, [0, 0, 0]];

const gif = GIFEncoder();
let before: Uint8Array | undefined;
for (const { data } of pictures) {
  const index = applyPalette(data, palette);
  const drawn = before ? index.map((c, i) => (c === before?.[i] ? SAME : c)) : index;
  gif.writeFrame(drawn, width, height, {
    ...(before ? {} : { palette: colours }),
    delay: every,
    transparent: before !== undefined,
    transparentIndex: SAME,
    dispose: 1,
  });
  before = index;
}
gif.finish();
writeFileSync(out, gif.bytes());
console.log(`${out}: ${count} pictures, ${(gif.bytes().length / 1e6).toFixed(1)} MB`);
