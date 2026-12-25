import { describe, expect, it } from "vitest";
import { type CaseScores, permutationP, verdictOf } from "../src/index.ts";

/** `passed` of `n` runs with score 1, the others 0. */
const runs = (passed: number, n: number) =>
  Array.from({ length: n }, (_, i) => (i < passed ? 1 : 0));
const cases = (count: number, withIt: number, without: number, n = 5): CaseScores[] =>
  Array.from({ length: count }, () => ({ with: runs(withIt, n), without: runs(without, n) }));

describe("permutationP", () => {
  it("is close to the exact value where that is known", () => {
    // One of the 70 ways to deal 8 runs, and its mirror image.
    expect(permutationP(cases(1, 4, 0, 4))).toBeCloseTo(2 / 70, 2);
    expect(permutationP(cases(1, 3, 0, 3))).toBeCloseTo(2 / 20, 1);
    expect(permutationP(cases(3, 3, 3))).toBe(1);
  });

  it("is the same for the same runs in another order", () => {
    const a = [{ with: [1, 0, 1, 0.5, 1], without: [0, 0.5, 0, 1, 0] }];
    const b = [{ with: [0.5, 1, 1, 1, 0], without: [1, 0, 0, 0, 0.5] }];
    expect(permutationP(a)).toBe(permutationP(b));
  });

  it("deals runs out within their case only", () => {
    // An easy and a hard case: nothing differs within either of them.
    expect(permutationP([...cases(1, 5, 5), ...cases(1, 0, 0)])).toBe(1);
  });
});

describe("verdictOf", () => {
  it("tells a component that helps from one that harms", () => {
    expect(verdictOf(cases(3, 5, 1))).toMatchObject({ kind: "helps", cases: 3, runs: 5 });
    expect(verdictOf(cases(3, 1, 5))).toMatchObject({ kind: "harms" });
  });

  it("does not call chance a difference", () => {
    const v = verdictOf(cases(3, 4, 3));
    expect(v.kind).toBe("no-difference");
    expect(v.p).toBeGreaterThan(0.3);
  });

  it("needs three cases, and five runs to say that nothing differs", () => {
    expect(verdictOf(cases(2, 5, 0))).toMatchObject({ kind: "not-enough-data", cases: 2, runs: 5 });
    expect(verdictOf(cases(3, 2, 2, 3))).toMatchObject({ kind: "not-enough-data", runs: 3 });
    // A complete difference shows in fewer runs too.
    expect(verdictOf(cases(3, 3, 0, 3)).kind).toBe("helps");
    // A case without scores on one side does not count.
    expect(verdictOf([...cases(2, 5, 0), { with: [1], without: [] }]).cases).toBe(2);
    expect(verdictOf([])).toEqual({ kind: "not-enough-data", p: null, cases: 0, runs: 0 });
  });

  it("does not say that nothing differs on cases that always fail", () => {
    expect(verdictOf(cases(3, 0, 0))).toMatchObject({ kind: "not-enough-data", failed: 3 });
    expect(verdictOf([...cases(2, 4, 4), ...cases(4, 0, 0)]).kind).toBe("not-enough-data");
    const v = verdictOf([...cases(3, 4, 4), ...cases(3, 0, 0)]);
    expect(v).toMatchObject({ kind: "no-difference", cases: 6, failed: 3 });
    // One that always passes tells something: the agent does it without the component.
    expect(verdictOf(cases(3, 5, 5)).kind).toBe("no-difference");
    expect(verdictOf(cases(3, 5, 5))).not.toHaveProperty("failed");
    // They do not stand in the way of a difference the others show.
    expect(verdictOf([...cases(2, 5, 0), ...cases(1, 0, 0)]).kind).toBe("helps");
  });

  it("takes a very small difference as none, however sure it is", () => {
    const small = Array.from({ length: 3 }, () => ({
      with: Array.from({ length: 10 }, () => 0.95),
      without: Array.from({ length: 10 }, () => 0.9),
    }));
    const v = verdictOf(small);
    expect(v.p).toBeLessThan(0.05);
    expect(v.kind).toBe("no-difference");
  });

  it("names the one case a verdict rests on", () => {
    const named = (name: string, withIt: number, without: number) => ({
      name,
      with: runs(withIt, 5),
      without: runs(without, 5),
    });
    // The first full run of a real skill: 1.00 and 0.00 in one case, next to nothing elsewhere.
    const real = [
      named("health", 5, 0),
      named("shim", 1, 0),
      ...["a", "b", "c", "d"].map((n) => named(n, 5, 5)),
    ];
    expect(verdictOf(real)).toMatchObject({ kind: "helps", onlyIn: "health" });
    const turned = real.map((c) => ({ name: c.name, with: c.without, without: c.with }));
    expect(verdictOf(turned)).toMatchObject({ kind: "harms", onlyIn: "health" });
    // A second one shows it as well.
    const two = [named("tls", 5, 0), ...real];
    expect(verdictOf(two)).toMatchObject({ kind: "helps" });
    expect(verdictOf(two)).not.toHaveProperty("onlyIn");
    // Differences of the same size: with fewer runs none is left, but none of them is the one.
    const even = [named("a", 5, 2), named("b", 5, 2), named("c", 5, 2)];
    expect(verdictOf(even)).toMatchObject({ kind: "helps" });
    expect(verdictOf(even)).not.toHaveProperty("onlyIn");
    expect(verdictOf(cases(3, 4, 4))).not.toHaveProperty("onlyIn");
  });

  it("says first that the component was not used", () => {
    expect(verdictOf(cases(3, 5, 0), true).kind).toBe("not-used");
  });
});
