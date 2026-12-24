/**
 * A grey tabby in bad quality, made here and not taken from a photo: a body of soft shapes,
 * lit by a flash and seen through few pixels. `stands` looks at you; `spins` is the lump
 * that is left of a cat when it turns fast: darker, without legs, in half the pixels.
 */
type V3 = readonly [number, number, number];
type Rgb = readonly [number, number, number];

export type Pose = "stands" | "spins";
export interface Picture {
  w: number;
  h: number;
  /** Red, green, blue and alpha of every pixel. */
  data: Uint8ClampedArray;
}

/** Pixels of a side. */
export const GRAIN: Record<Pose, number> = { stands: 104, spins: 46 };
/** How much of the world a picture shows, and the height of its middle. */
const VIEW = 2.3;
const MIDDLE = 0.74;

const clamp = (v: number, a = 0, b = 1) => Math.min(Math.max(v, a), b);
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Two shapes grow together over `k`. */
const join = (a: number, b: number, k: number) => {
  const h = clamp(0.5 + (0.5 * (b - a)) / k);
  return b + (a - b) * h - k * h * (1 - h);
};

/** A limb from `a` to `b` that is `ra` thick at one end and `rb` at the other. */
function limb(x: number, y: number, z: number, a: V3, b: V3, ra: number, rb: number): number {
  const [bx, by, bz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [px, py, pz] = [x - a[0], y - a[1], z - a[2]];
  const t = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz));
  return Math.hypot(px - bx * t, py - by * t, pz - bz * t) - ra + (ra - rb) * t;
}

const ball = (x: number, y: number, z: number, at: V3, r: number, wide = 1) =>
  (Math.hypot((x - at[0]) / wide, y - at[1], z - at[2]) - r) * Math.min(1, wide);

/** The head of one that stands is turned to you: from the cat's place to that of its head. */
const [HC, HS] = [Math.cos(0.36), Math.sin(0.36)];
const NECK = 0.5;
const turned = (x: number, z: number): readonly [number, number] => [
  x * HC + (z - NECK) * HS,
  (z - NECK) * HC - x * HS + NECK,
];

/** How far a point is from the cat. Its nose looks along z; `x` is mirrored. */
function far(sx: number, y: number, z: number, legs: boolean): number {
  const x = Math.abs(sx);
  let d = limb(sx, y, z, [0, 0.66, -0.55], [0, 0.68, 0.28], 0.4, 0.36);
  d = join(d, ball(sx, y, z, [0, 0.56, -0.12], 0.38, 1.12), 0.1);
  d = join(d, ball(sx, y, z, [0, 0.62, 0.36], 0.33, 1.05), 0.12);
  // The head: wide, with full cheeks. A fast turn presses it into the body.
  const [to, hz] = legs ? turned(sx, z) : [sx, z + 0.12];
  const [hx, hy] = [Math.abs(to), legs ? y : y + 0.17];
  let head = ball(to, hy, hz, [0, 1.1, 0.66], 0.32, 1.18);
  head = join(head, ball(hx, hy, hz, [0.17, 0.98, 0.76], 0.19), 0.07);
  head = join(head, ball(hx, hy, hz, [0.05, 0.96, 0.97], 0.08), 0.05);
  head = join(head, ball(to, hy, hz, [0, 0.88, 0.9], 0.09), 0.06);
  const tip: V3 = legs ? [0.31, 1.47, 0.58] : [0.29, 1.4, 0.58];
  head = join(head, limb(hx, hy, hz, [0.21, 1.27, 0.62], tip, 0.13, 0.025), 0.03);
  d = join(d, head, legs ? 0.1 : 0.16);
  d = join(d, limb(sx, y, z, [0, 0.76, -0.86], [0.1, 0.6, -1.08], 0.11, 0.08), 0.08);
  if (!legs) return d;
  const front = limb(x, y, z, [0.2, 0.5, 0.4], [0.19, 0.09, 0.43], 0.15, 0.095);
  const back = limb(x, y, z, [0.23, 0.5, -0.58], [0.22, 0.09, -0.56], 0.2, 0.095);
  d = join(d, Math.min(front, back), 0.08);
  const paws = Math.min(
    ball(x, y, z, [0.19, 0.075, 0.49], 0.1),
    ball(x, y, z, [0.22, 0.075, -0.49], 0.1),
  );
  return join(d, paws, 0.03);
}

const grain = (a: number, b: number) => {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
/** Soft noise over a plane. */
function haze(a: number, b: number): number {
  const [i, j] = [Math.floor(a), Math.floor(b)];
  const [u, v] = [smooth(0, 1, a - i), smooth(0, 1, b - j)];
  const row = (n: number) => grain(i, n) * (1 - u) + grain(i + 1, n) * u;
  return row(j) * (1 - v) + row(j + 1) * v;
}

const paintOver = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

const FUR: Rgb = [146, 133, 118];
const DARK: Rgb = [52, 45, 40];
const PALE: Rgb = [226, 217, 203];
const PINK: Rgb = [186, 128, 116];
const EYE: Rgb = [188, 180, 120];
const BLACK: Rgb = [12, 11, 12];

/** The coat: stripes round the body, an M on the forehead, white paws, and the eyes. */
function coat(px: number, y: number, pz: number, legs: boolean): Rgb {
  const [sx, z] = legs && y > 0.8 && pz > 0.3 ? turned(px, pz) : [px, pz];
  const x = Math.abs(sx);
  const wild = haze(sx * 7 + 3, y * 7 + z * 9) - 0.5;
  const hair = haze(sx * 30 + z * 9, y * 13) * 0.6 + haze(sx * 11, y * 9 + z * 14) * 0.4;
  let c: Rgb = paintOver(FUR, DARK, 0.5 * hair);
  const face = smooth(0.54, 0.7, z) * smooth(0.8, 0.9, y);
  const over = (to: Rgb, much: number) => {
    c = paintOver(c, to, much);
  };
  // The body.
  const round = Math.sin(z * 21 + y * 4 + wild * 5.5 + x * 3);
  over(DARK, 0.62 * smooth(0, 0.9, round) * smooth(0.28, 0.6, y) * (1 - face));
  over(DARK, 0.7 * smooth(0.12, 0.02, x) * smooth(0.92, 1.02, y) * smooth(0.4, 0.2, z));
  over(DARK, 0.5 * smooth(0.2, 0.8, Math.sin(y * 36 + wild * 3)) * smooth(0.5, 0.36, y));
  over(PALE, 0.85 * smooth(0.16, 0.1, y));
  over(PALE, 0.35 * smooth(0.24, 0.05, x) * smooth(0.55, 0.68, z) * smooth(0.9, 0.7, y));
  if (face <= 0) return c;
  // The face.
  const lines = Math.sin(x * 44 + 1.2 + wild * 2);
  over(DARK, 0.7 * smooth(1.18, 1.26, y) * smooth(0.1, 0.8, lines) * smooth(0.25, 0.17, x));
  const cheek = Math.sin(y * 44 + x * 18 + wild * 2);
  over(DARK, 0.6 * smooth(0.2, 0.9, cheek) * smooth(0.22, 0.28, x) * smooth(1.16, 1.08, y));
  over(PALE, 0.75 * smooth(0.15, 0.05, Math.hypot(x - 0.055, (y - 0.93) * 1.1)));
  over(PALE, 0.35 * smooth(0.06, 0.02, Math.abs(Math.hypot(x - 0.145, y - 1.12) - 0.1)));
  over(PINK, 0.5 * smooth(0.07, 0.02, Math.hypot((x - 0.265) * 1.1, (y - 1.37) * 0.6)));
  if (z < 0.78) return c;
  // Eyes that have seen things: the lid cuts them straight.
  const eye = Math.hypot((x - 0.145) * 0.88, y - 1.1);
  over(BLACK, smooth(0.08, 0.062, eye));
  if (y < 1.122 + (x - 0.145) * 0.35) {
    over(EYE, smooth(0.062, 0.05, eye));
    over(BLACK, smooth(0.042, 0.032, Math.hypot(x - 0.14, y - 1.095)));
    for (const at of [-0.15, 0.127])
      over([255, 255, 255], smooth(0.016, 0.006, Math.hypot(sx - at, y - 1.106)));
  }
  over(PINK, smooth(0.042, 0.026, Math.hypot(x * 0.8, y - 1.005)));
  over(DARK, 0.6 * smooth(0.012, 0.004, x) * smooth(0.98, 0.96, y) * smooth(0.92, 0.94, y));
  const mouth = Math.abs(y - 0.925 - Math.abs(x - 0.05) * 0.4);
  over(DARK, 0.8 * smooth(0.016, 0.005, mouth) * smooth(0.11, 0.08, x));
  return c;
}

/** A cat that has turned by `turn`, 0 to 1. At 0 its nose looks at you, a little to the side. */
export function tabby(pose: Pose, turn: number): Picture {
  const size = GRAIN[pose];
  const data = new Uint8ClampedArray(size * size * 4);
  const legs = pose === "stands";
  const yaw = turn * Math.PI * 2;
  // Seen from a little above, as people take pictures of cats.
  const tilt = legs ? 0.2 : 0.3;
  const [cy, sy, ct, st] = [Math.cos(yaw), Math.sin(yaw), Math.cos(tilt), Math.sin(tilt)];
  /** From the picture to the cat. */
  const into = (x: number, y: number, z: number): V3 => {
    const [ty, tz] = [y * ct + z * st, z * ct - y * st];
    return [x * cy - tz * sy, ty + MIDDLE, x * sy + tz * cy];
  };
  /** Where a look into the picture goes. */
  const [dx, dy, dz] = [sy * ct, -st, -cy * ct];
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const [u, v] = [((i + 0.5) / size - 0.5) * VIEW, (0.5 - (j + 0.5) / size) * VIEW];
      let [x, y, z] = into(u, v, 1.7);
      let gone = 0;
      let d = 1;
      for (let n = 0; n < 40 && gone < 3.4; n++) {
        d = far(x, y, z, legs);
        if (d < 0.004) break;
        const step = d * 0.9;
        gone += step;
        x += dx * step;
        y += dy * step;
        z += dz * step;
      }
      if (d > 0.012) continue;
      const e = 0.012;
      const nx = far(x + e, y, z, legs) - d;
      const ny = far(x, y + e, z, legs) - d;
      const nz = far(x, y, z + e, legs) - d;
      const long = Math.hypot(nx, ny, nz) || 1;
      // A flash next to the lens, some light from above, and the dark under the belly.
      const flash = clamp(-(nx * dx + ny * dy + nz * dz) / long);
      const above = clamp(0.5 + (0.5 * ny) / long);
      const shade = legs ? 0.2 + 0.62 * flash + 0.3 * above : 0.06 + 0.3 * flash + 0.2 * above;
      const [r, g, b] = coat(x, legs ? y : y + 0.1 * smooth(0.4, 0.7, z), z, legs);
      const noise = (grain(i * 0.7, j * 1.3) - 0.5) * (legs ? 16 : 8);
      const at = (j * size + i) * 4;
      data[at] = r * shade + noise;
      data[at + 1] = g * shade + noise;
      data[at + 2] = b * shade + noise;
      data[at + 3] = 255;
    }
  return { w: size, h: size, data };
}
