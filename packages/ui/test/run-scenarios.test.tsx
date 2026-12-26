// @vitest-environment happy-dom
import {
  ErrorCodes,
  type RunBatch,
  type RunPlan,
  type RunStartParams,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useWorkspaceChanges } from "../src/api.ts";
import { TestsScreen } from "../src/screens/tests/index.tsx";
import { useRuns } from "../src/screens/tests/runState.ts";
import { type Host, RpcError } from "../src/transport.ts";
import { fakeTransport, renderWith, resetUi } from "./fake.tsx";

const PLAN: RunPlan = {
  id: "plan-1",
  vendors: ["claude-code"],
  scenarios: [{ dataset: "default", scenario: "review", vendor: "claude-code", runs: 2 }],
  skipped: [],
  runs: 2,
  estimate: { expected: 0.12, ceiling: 0.8, unknown: 0, fromVendorAverage: 0, fromOtherModels: 0 },
  maxCostUsd: 1,
  judge: null,
  buildsImage: false,
  blocked: [],
  missingKeys: [],
  warnings: [],
  notes: [],
};

const BATCH: RunBatch = {
  batchId: "b1",
  phase: "running",
  startedAt: "2026-12-26T10:00:00.000Z",
  runs: 2,
  ended: 1,
  costUsd: 0.06,
  maxCostUsd: 1,
  scenarios: [
    {
      dataset: "default",
      scenario: "review",
      vendor: "claude-code",
      runs: 2,
      ended: 1,
      skipped: 0,
      running: true,
      score: 0.5,
      costUsd: 0.06,
      failed: [{ label: "agent_spawned code-reviewer", fail: 1, runs: 1 }],
      notes: [],
    },
  ],
};

beforeEach(() => {
  resetUi();
  useRuns.setState({ asked: undefined, hidden: undefined });
});
afterEach(() => cleanup());

/** A server with one batch at most, whose plans can be changed. */
function server(plan: Partial<RunPlan> = {}, batch: RunBatch | null = null) {
  const state = { batch, plan: { ...PLAN, ...plan }, started: [] as RunStartParams[] };
  const transport = fakeTransport({
    "runs/plan": (params) => ({
      ...state.plan,
      maxCostUsd: (params as RunStartParams).maxCostUsd,
    }),
    "runs/start": (params) => {
      const asked = params as RunStartParams;
      if (asked.id !== state.plan.id)
        throw new RpcError(ErrorCodes.Stale, "The plan has changed; look at it again.");
      state.started.push(asked);
      state.batch = { ...BATCH, maxCostUsd: asked.maxCostUsd };
      return state.batch;
    },
    "runs/state": () => ({ batch: state.batch }),
    "runs/cancel": () => {
      if (state.batch) state.batch = { ...state.batch, phase: "stopping" };
      return state.batch;
    },
  });
  return { state, transport };
}

function Listening() {
  useWorkspaceChanges();
  return <TestsScreen />;
}

const openDialog = async () => {
  fireEvent.click(await screen.findByRole("checkbox", { name: "Choose review" }));
  fireEvent.click(screen.getByRole("button", { name: "Run 1 scenario…" }));
  return screen.findByRole("dialog");
};

describe("running scenarios from the Tests screen", () => {
  it("starts nothing before the plan on screen is confirmed, then shows the progress", async () => {
    const { state, transport } = server();
    renderWith(<TestsScreen />, transport);
    const dialog = await openDialog();
    const start = await within(dialog).findByRole("button", {
      name: "Start 2 runs, limit $1.00",
    });
    expect(dialog.textContent).toContain("about $0.12, going by past runs");
    expect(dialog.textContent).toContain("The limits of the scenarios allow $0.80 at most.");
    expect(state.started).toEqual([]);

    // Another limit is another plan: the button waits for it.
    fireEvent.change(within(dialog).getByLabelText("Cost limit in dollars"), {
      target: { value: "0,5" },
    });
    expect(start).toHaveProperty("disabled", true);
    fireEvent.change(within(dialog).getByLabelText("Runs of each scenario"), {
      target: { value: "2" },
    });
    fireEvent.click(await within(dialog).findByRole("button", { name: /limit \$0\.50/ }));
    const panel = await screen.findByRole("list", { name: "Runs by scenario" });
    expect(state.started).toEqual([
      { scenarios: ["default/review"], maxCostUsd: 0.5, runs: 2, id: "plan-1" },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(panel.textContent).toContain("1 of 2 runs · running");
    expect(panel.textContent).toContain("agent_spawned code-reviewer: in 1 of 1 run");
    expect(screen.getByRole("button", { name: "Run 1 scenario…" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("asks for no plan with a wrong number, and says what is wrong", async () => {
    const { transport } = server();
    renderWith(<TestsScreen />, transport);
    const dialog = await openDialog();
    await within(dialog).findByRole("button", { name: /^Start 2 runs/ });
    const plans = () => transport.requests.filter((r) => r.method === "runs/plan").length;
    const before = plans();
    const limit = within(dialog).getByLabelText("Cost limit in dollars");
    for (const value of ["", "0", "much"]) {
      fireEvent.change(limit, { target: { value } });
      expect(dialog.textContent).toContain("The limit has to be more than 0 dollars");
      expect(within(dialog).getByRole("button", { name: "Start" })).toHaveProperty(
        "disabled",
        true,
      );
    }
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(plans()).toBe(before);
  });

  it("shows the new plan when the old one no longer holds", async () => {
    const { state, transport } = server();
    renderWith(<TestsScreen />, transport);
    const dialog = await openDialog();
    const start = await within(dialog).findByRole("button", { name: /^Start 2 runs/ });
    state.plan = { ...PLAN, id: "plan-2", runs: 5 };
    fireEvent.click(start);
    fireEvent.click(await within(dialog).findByRole("button", { name: /^Start 5 runs/ }));
    await waitFor(() => expect(state.started.map((s) => s.id)).toEqual(["plan-2"]));
  });

  it.each([
    ["browser", "in the terminal where the server runs"],
    ["vscode", "restart the IDE"],
  ])("names the missing variable and where to set it (%s)", async (host, where) => {
    const { transport } = server({
      missingKeys: [{ vendor: "claude-code", variables: ["ANTHROPIC_API_KEY"] }],
    });
    renderWith(<TestsScreen />, { ...transport, host: host as Host });
    const dialog = await openDialog();
    expect(await within(dialog).findByText("ANTHROPIC_API_KEY")).toBeTruthy();
    expect(dialog.textContent).toContain(where);
    expect(within(dialog).getByRole("button", { name: "Start" })).toHaveProperty("disabled", true);
    expect(dialog.querySelector("input[type=password]")).toBeNull();
  });

  it("finds a running batch after a reload, stops it, and fetches the results at its end", async () => {
    const { state, transport } = server({}, BATCH);
    renderWith(<TestsScreen />, transport);
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(await screen.findByRole("button", { name: "Stopping…" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(transport.requests).toContainEqual({ method: "runs/cancel", params: { batchId: "b1" } });

    const fetched = () => transport.requests.filter((r) => r.method === "tests/get").length;
    const before = fetched();
    // No note from the server: the page asks by itself.
    state.batch = { ...BATCH, phase: "ended", ended: 2, stopped: "cancelled" };
    expect(
      await screen.findByText(/1 of 2 runs ran: cancelled/, {}, { timeout: 4_000 }),
    ).toBeTruthy();
    await waitFor(() => expect(fetched()).toBeGreaterThan(before));
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("list", { name: "Runs by scenario" })).toBeNull();
  });

  it("goes on asking when the server does not answer for a while", async () => {
    let lost = false;
    const transport = fakeTransport({
      "runs/state": () => {
        if (lost) throw new Error("The connection is lost");
        return { batch: BATCH };
      },
    });
    renderWith(<TestsScreen />, transport);
    await screen.findByRole("button", { name: "Stop" });
    lost = true;
    expect(
      await screen.findByText(/does not answer just now/, {}, { timeout: 4_000 }),
    ).toBeTruthy();
    lost = false;
    await waitFor(() => expect(screen.queryByText(/does not answer just now/)).toBeNull(), {
      timeout: 4_000,
    });
  }, 10_000);

  it("fetches only what shows runs when the server says that they changed", async () => {
    const { state, transport } = server();
    renderWith(<Listening />, transport);
    await screen.findByRole("button", { name: "Run all…" });
    state.batch = BATCH;
    const before = transport.requests.length;
    act(() => transport.notify("workspace/changed", { reason: "runs" }));
    expect(await screen.findByRole("button", { name: "Stop" })).toBeTruthy();
    const after = new Set(transport.requests.slice(before).map((r) => r.method));
    expect([...after].filter((m) => !["runs/state", "tests/get"].includes(m))).toEqual([]);
  });
});
