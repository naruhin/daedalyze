/** The cat of the look OIIA is computed: a picture has a cat in it and nothing at its edge. */
import { describe, expect, it } from "vitest";
import { GRAIN, type Pose, tabby } from "../src/screens/live/looks/tabby.ts";

const POSES: Pose[] = ["stands", "spins"];

describe.each(POSES)("A tabby that %s", (pose) => {
  const size = GRAIN[pose];
  const solid = (turn: number) => {
    const { data } = tabby(pose, turn);
    return Array.from({ length: size * size }, (_, i) => (data[i * 4 + 3] ? i : -1)).filter(
      (i) => i >= 0,
    );
  };

  it("fills a part of its picture and never touches the edge", () => {
    for (let turn = 0; turn < 1; turn += 1 / 6) {
      const cat = solid(turn);
      expect(cat.length / size ** 2).toBeGreaterThan(0.06);
      expect(cat.length / size ** 2).toBeLessThan(0.5);
      const edge = cat.filter((i) => {
        const [x, y] = [i % size, Math.floor(i / size)];
        return x === 0 || y === 0 || x === size - 1 || y === size - 1;
      });
      expect(edge).toEqual([]);
    }
  });

  it("looks different from another side, and the same every time", () => {
    expect(tabby(pose, 0.25)).toEqual(tabby(pose, 0.25));
    expect(solid(0.25)).not.toEqual(solid(0));
  });
});

it("A tabby is darker while it spins", () => {
  const light = (pose: Pose) => {
    const { data } = tabby(pose, 0.1);
    const lit = Array.from(data).filter((_, i) => i % 4 === 0 && data[i + 3]);
    return lit.reduce((sum, v) => sum + v, 0) / lit.length;
  };
  expect(light("spins")).toBeLessThan(light("stands") * 0.7);
});
