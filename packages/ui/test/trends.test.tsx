// @vitest-environment happy-dom
import type { TrendsCompareParams, TrendsParams, TrendsResult } from "@daedalyze/server/protocol";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { demoCompare, demoTrends } from "../src/demoTrends.ts";
import { TrendsScreen } from "../src/screens/trends/index.tsx";
import {
  axisTicks,
  firstCommit,
  linesOf,
  placeInTime,
  pointsOf,
} from "../src/screens/trends/model.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, renderWith } from "./fake.tsx";

const NOW = new Date(2026, 11, 24, 12).getTime();
beforeEach(() => useUi.setState({ route: "trends" }));
afterEach(cleanup);

const transport = (change: (t: TrendsResult) => TrendsResult = (t) => t) =>
  fakeTransport({
    "trends/get": (p) => change(demoTrends(p as TrendsParams, NOW)),
    "trends/compare": (p) => demoCompare(p as TrendsCompareParams, NOW),
  });

describe("Trends model", () => {
  const { weeks, vendors } = demoTrends({}, NOW);
  const claude = vendors[0] as TrendsResult["vendors"][number];

  it("has an axis from zero over the highest value, in round steps", () => {
    expect(axisTicks(32_300, true)).toEqual([0, 20_000, 40_000]);
    expect(axisTicks(5.2, false)).toEqual([0, 5, 10]);
    expect(axisTicks(0.11, false)).toEqual([0, 0.1, 0.2]);
    expect(axisTicks(0, false)).toEqual([0, 1]);
    for (const max of [1, 2, 3, 7, 10, 99, 101, 4999]) {
      const ticks = axisTicks(max, true);
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(max);
      expect(ticks.length).toBeLessThanOrEqual(3);
    }
  });

  it("leaves out weeks without a value and does not join over them", () => {
    const points = pointsOf(claude.weeks, "context");
    expect(points).toHaveLength(11);
    expect(points.find((p) => p.week === 7)).toBeUndefined();
    expect(linesOf(points).some(([a, b]) => b.week - a.week !== 1)).toBe(false);
    expect(linesOf(points)).toHaveLength(9);
  });

  it("places a moment in its week, and nothing outside of them", () => {
    const first = weeks[0]?.from ?? "";
    expect(placeInTime(weeks, first)).toBe(0);
    expect(placeInTime(weeks, weeks[6]?.from ?? "")).toBe(0.5);
    expect(placeInTime(weeks, "2020-01-01T00:00:00Z")).toBeUndefined();
  });

  it("opens the newest commit with enough sessions on both sides", () => {
    const [a, b, c] = claude.commits;
    if (!a || !b || !c) throw new Error("no commits");
    const none = { ...a, after: 0 };
    const some = { ...b, after: 2 };
    expect(firstCommit([none, some, c], 5)).toBe(c);
    expect(firstCommit([none, some], 5)).toBe(some);
    expect(firstCommit([none], 5)).toBeUndefined();
  });
});

describe("Trends screen", () => {
  it("has a chart for each value, named by what it shows", async () => {
    renderWith(<TrendsScreen />, transport());
    const charts = await screen.findAllByRole("img", { name: / by week: / });
    expect(charts).toHaveLength(5);
    expect(charts[0]?.getAttribute("aria-label")).toMatch(
      /^Tokens at start by week: 27,900 in the week from Oct 5, 24,900 in the week from Dec 21/,
    );
    expect(screen.getByText(/a week with under 5 sessions/)).toBeTruthy();
    expect(document.querySelectorAll(".tr-dot[data-few]")).toHaveLength(5);
  });

  it("shows the same values as a table, the newest week first", async () => {
    renderWith(<TrendsScreen />, transport());
    fireEvent.click(await screen.findByRole("radio", { name: "Table" }));
    const table = screen.getByRole("table", { name: /Values by week/ });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(13);
    expect(rows[1]?.textContent).toBe("Dec 21724,9002.3%0.4%0.43.9");
    expect(within(table).getByRole("row", { name: /^Oct 26 3 few/ })).toBeTruthy();
  });

  it("compares the sessions around a commit and says that this is not a reason", async () => {
    renderWith(<TrendsScreen />, transport());
    const table = await screen.findByRole("table", { name: /before and after commit 4be1c07/ });
    expect(within(table).getByRole("row", { name: /^Tokens at start/ }).textContent).toMatch(/−/);
    expect(screen.getByText(/differs after the commit, not why/)).toBeTruthy();
    expect(screen.getByText(/version of Claude Code/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/because of|caused by|due to/i);

    const other = screen.getByRole("button", { name: /^Allow npm test/ });
    expect(other.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(other);
    expect(other.getAttribute("aria-pressed")).toBe("true");
    expect(
      await screen.findByRole("table", { name: /before and after commit a90f3e5/ }),
    ).toBeTruthy();
  });

  it("switches the vendor and asks for more weeks", async () => {
    const t = transport();
    renderWith(<TrendsScreen />, t);
    fireEvent.click(await screen.findByRole("radio", { name: "Codex" }));
    expect(await screen.findByRole("button", { name: /^AGENTS\.md: how to run/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "1 year" }));
    await waitFor(() =>
      expect(t.requests).toContainEqual({ method: "trends/get", params: { weeks: 52 } }),
    );
  });

  it("writes out invisible characters of a title", async () => {
    renderWith(
      <TrendsScreen />,
      transport((t) => {
        const commit = t.vendors[0]?.commits[0];
        if (commit) commit.title = "Fix\u202e txt";
        return t;
      }),
    );
    expect(await screen.findByRole("button", { name: /^Fix\\u202e txt/ })).toBeTruthy();
  });

  it("offers the import where there are no sessions, and says what is missing", async () => {
    renderWith(
      <TrendsScreen />,
      transport((t) => ({ ...t, vendors: [] })),
    );
    expect(await screen.findByText("No imported sessions yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import sessions" })).toBeTruthy();
    cleanup();
    renderWith(
      <TrendsScreen />,
      transport((t) => ({
        ...t,
        history: "none",
        withoutLogs: ["cursor"],
        vendors: t.vendors.map((v) => ({ ...v, commits: [] })),
      })),
    );
    expect(await screen.findByText(/no git history here/)).toBeTruthy();
    expect(screen.getByText(/are not read/)).toBeTruthy();
  });
});
