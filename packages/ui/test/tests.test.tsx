// @vitest-environment happy-dom
import type { RulesResult, TestsResult } from "@daedalyze/server/protocol";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RulesScreen } from "../src/screens/rules/index.tsx";
import { TestsScreen } from "../src/screens/tests/index.tsx";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

beforeEach(() => resetUi());
afterEach(() => cleanup());

describe("Tests screen", () => {
  it("shows scenarios per vendor, the coverage matrix, the dataset gap and the ablation", async () => {
    renderWith(<TestsScreen />);
    expect(await screen.findByRole("heading", { name: "Tests", level: 1 })).toBeTruthy();
    const scenarios = screen.getByRole("table", { name: /Scenarios and their mean score/ });
    const review = within(scenarios).getByRole("row", { name: /review/ });
    const cells = within(review)
      .getAllByRole("cell")
      .map((c) => c.textContent ?? "");
    expect(cells.slice(-2)).toEqual(["1.00", "0.50"]);
    expect(review.textContent).toContain("agent_spawned code-reviewer");
    expect(review.textContent).toContain("instruction_loaded src/api/**");
    const release = within(scenarios).getByRole("row", { name: /release/ });
    expect(release.textContent).toContain("not for this vendor");

    const matrix = screen.getByRole("table", { name: /Components expected by scenarios/ });
    const reviewer = within(matrix).getByRole("row", { name: /code-reviewer/ });
    expect(reviewer.textContent).toContain("works");
    expect(reviewer.textContent).toContain("✓ 2/2");
    expect(within(matrix).getByRole("row", { name: /release-notes/ }).textContent).toContain(
      "▲ 1/2",
    );
    expect(screen.getByText(/No scenario expects \d+ components/)).toBeTruthy();

    const ablation = screen.getByRole("table", { name: /with each component and without it/ });
    expect(
      within(ablation).getByRole("row", { name: /agent code-reviewer/ }).textContent,
    ).toContain("0.00 not enough data");
    expect(screen.getByText(/daedalyze run \/w\/basic --dry-run/)).toBeTruthy();

    fireEvent.click(within(reviewer).getByRole("button", { name: /code-reviewer/ }));
    expect(useUi.getState()).toMatchObject({
      route: "item",
      nodeId: "claude-code:agent:project:code-reviewer",
    });
  });

  it("counts the use of a component apart, and compares no scenario that asks only for it", async () => {
    const tests = recorded<TestsResult>("tests/get");
    const first = tests.ablation?.arms[0];
    if (!tests.ablation || !first) throw new Error("no ablation recorded");
    const use = { used: 1, runs: 2 };
    const scenarios = [
      { dataset: "default", scenario: "calls", with: null, without: null, useOnly: true as const },
    ];
    const none = { kind: "not-enough-data", p: null, cases: 0, runs: 0 } as const;
    const arm = { ...first, scenarios, with: null, without: null, delta: null, use, verdict: none };
    renderWith(
      <TestsScreen />,
      fakeTransport({
        "tests/get": () => ({ ...tests, ablation: { ...tests.ablation, arms: [arm] } }),
      }),
    );
    const table = await screen.findByRole("table", { name: /with each component and without it/ });
    const row = within(table).getByRole("row", { name: /agent code-reviewer/ });
    expect(row.textContent).toContain("used in 1 of 2 runs");
    expect(row.textContent).toContain("calls: no grader for the result");
    expect(within(row).getByText("not comparable").title).toContain("add a grader for the result");
  });

  it("names the verdict of a component and how likely chance is", async () => {
    const tests = recorded<TestsResult>("tests/get");
    const first = tests.ablation?.arms[0];
    if (!tests.ablation || !first) throw new Error("no ablation recorded");
    const arm = (label: string, delta: number, kind: "helps" | "no-difference", p: number) => ({
      ...first,
      component: label,
      label,
      delta,
      verdict: { kind, p, cases: 3, runs: 5 },
    });
    const three = arm("three", -0.3, "helps", 0.004);
    const arms = [
      arm("one", -0.6, "helps", 0.004),
      arm("two", -0.1, "no-difference", 0.7),
      { ...three, verdict: { ...three.verdict, onlyIn: "default/ship" } },
    ];
    renderWith(
      <TestsScreen />,
      fakeTransport({ "tests/get": () => ({ ...tests, ablation: { ...tests.ablation, arms } }) }),
    );
    expect((await screen.findByText("-0.60 helps")).title).toBe(
      "Worse without it: chance alone gives such a difference in 0.4% of cases",
    );
    expect(screen.getByText("-0.30 helps in one scenario").title).toContain(
      "but only in default/ship: the other scenarios do not show it",
    );
    expect(screen.getByText("-0.10 no difference").title).toContain("in 70% of cases");
  });

  it("says how to start when there are no scenarios", async () => {
    const empty = recorded<TestsResult>("tests/get");
    renderWith(
      <TestsScreen />,
      fakeTransport({
        "tests/get": () => ({
          ...empty,
          scenarios: [],
          batches: [],
          coverage: { ...empty.coverage, runs: 0, scenarios: [], components: [] },
        }),
      }),
    );
    expect(await screen.findByText("No scenarios yet")).toBeTruthy();
    expect(screen.getByText(/daedalyze dataset mine/)).toBeTruthy();
  });
});

describe("Rules screen", () => {
  it("lists rules by status with their facts and advice, and filters them", async () => {
    renderWith(<RulesScreen />);
    expect(await screen.findByRole("heading", { name: "Rules", level: 1 })).toBeTruthy();
    const items = screen
      .getAllByRole("list", { name: /^Rules: / })
      .flatMap((list) => within(list).getAllByRole("listitem"));
    const data = recorded<RulesResult>("rules/get");
    expect(items).toHaveLength(data.rules.length);
    const npm = items.find(
      (i) => i.textContent?.includes("npm test") && i.textContent.includes("without it"),
    );
    expect(npm?.textContent).toContain("without it 0/2");
    fireEvent.click(screen.getByRole("radio", { name: /not loaded/ }));
    // One group is left; what to do is said once for all of its rules.
    const group = screen.getByRole("list", { name: /^Rules: / });
    expect(group.getAttribute("aria-label")).toBe("Rules: not loaded");
    expect(screen.getAllByText(/^Never in the context: check/)).toHaveLength(1);
    expect(screen.getByText(/tests-before-commit/)).toBeTruthy();
  });
});
