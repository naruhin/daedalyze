// @vitest-environment happy-dom
import type { Finding, SessionsResult } from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContextScreen } from "../src/screens/context/index.tsx";
import { resetLoadout } from "../src/screens/context/state.ts";
import { useQueueState } from "../src/shell/queueState.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

beforeEach(() => {
  localStorage.clear();
  useQueueState.setState({
    dismissed: new Set(),
    last: undefined,
    scope: "all",
    order: "tiers",
    wanted: undefined,
  });
});

afterEach(() => {
  cleanup();
  resetUi();
  resetLoadout();
});

const quiet = () => {
  const list = recorded<SessionsResult>("sessions/list");
  for (const s of list.sessions) if (s.summary) s.summary.compactions = 0;
  return list;
};
const noRules = () => ({ threshold: 1, batches: 20, runs: 0, rules: [] });
const answers = (findings: Finding[]) => ({
  "findings/list": () => ({ findings, counts: { error: 0, warn: 0, info: 0 } }),
  "sessions/list": quiet,
  "rules/get": noRules,
});
const over = (vendor: string): Finding => ({
  source: "budget",
  code: "budget/always-loaded",
  level: "warn",
  message: "context at session start is 195 tokens",
  vendor,
  agent: null,
});

const block = () => screen.findByRole("region", { name: "What matters now" });
const statements = async () => within(await within(await block()).findByRole("list"));
const press = async (name: string) =>
  fireEvent.click((await statements()).getByRole("button", { name }));

describe("What matters now", () => {
  it("lists statements above the agent, each button described by its statement", async () => {
    renderWith(<ContextScreen />);
    const list = await statements();
    const rows = list.getAllByRole("listitem");
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThanOrEqual(5);
    for (const row of rows) {
      const button = within(row).getByRole("button");
      const text = document.getElementById(button.getAttribute("aria-describedby") ?? "");
      expect(text && row.contains(text) && text.textContent).toBeTruthy();
    }
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(
      (await block()).compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The short copy of the queue is gone: one queue, at the right.
    expect(screen.queryByRole("heading", { name: "To fix" })).toBeNull();
  });

  it("offers the import when no session is there, and runs it", async () => {
    const transport = fakeTransport({
      ...answers([]),
      "sessions/list": () => ({ total: 0, sessions: [] }),
      "trace/import": () => ({ imported: 0, unchanged: 0, failed: [] }),
    });
    renderWith(<ContextScreen />, transport);
    await press("Import sessions");
    await waitFor(() =>
      expect(transport.requests.some((r) => r.method === "trace/import")).toBe(true),
    );
  });

  it("does not take a session list that failed for an empty one", async () => {
    const transport = fakeTransport({
      ...answers([]),
      "sessions/list": () => {
        throw new Error("no store");
      },
    });
    renderWith(<ContextScreen />, transport);
    expect((await statements()).getByText(/^Nothing needs your attention/)).toBeTruthy();
    expect((await statements()).queryByRole("button")).toBeNull();
  });

  it("says when nothing is wrong, also once the finding is dismissed", async () => {
    renderWith(<ContextScreen />, fakeTransport(answers([over("codex")])));
    expect((await statements()).getByText(/^Main agent \(codex\): context/)).toBeTruthy();
    const row = document.querySelector<HTMLElement>("#dz-fix-queue [data-row]") as HTMLElement;
    fireEvent.keyDown(row, { key: "d" });
    expect(
      (await statements()).getByText(/^Nothing needs your attention: .* and 3 sessions checked$/),
    ).toBeTruthy();
  });

  it("goes to the row of the queue, whatever filter hides it", async () => {
    useQueueState.setState({ scope: "agent" });
    const ghost = (name: string): Finding => ({
      source: "trace",
      code: "trace/unknown-component",
      level: "warn",
      message: `skill ${name} was used in 1 session but is not in the config`,
      vendor: "codex",
      sessions: [{ vendor: "codex", sessionId: "x" }],
    });
    renderWith(
      <ContextScreen />,
      fakeTransport(answers([over("claude-code"), ghost("a"), ghost("b")])),
    );
    const list = await statements();
    const row = list
      .getByText("2 components were used in sessions but are not in the config")
      .closest("li") as HTMLElement;
    fireEvent.click(within(row).getByRole("button"));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-row")).toContain("unknown-component"),
    );
    expect(useQueueState.getState()).toMatchObject({ scope: "all", wanted: undefined });
  });

  it("opens the agent over its budget; on its own page, its row in the queue", async () => {
    renderWith(<ContextScreen />, fakeTransport(answers([over("codex")])));
    await press("Open Main agent (Codex)");
    expect(useUi.getState().context).toEqual({ vendor: "codex", agent: null });
    await press("Show in the fix queue");
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-row")).toContain("budget/always-loaded"),
    );
  });

  it("keeps the focus in the page when the drawer closes and its statement is gone", async () => {
    renderWith(
      <main id="dz-main">
        <ContextScreen />
      </main>,
      fakeTransport(answers([over("claude-code")])),
    );
    const button = (await statements()).getByRole("button", { name: "Show in the fix queue" });
    button.focus();
    act(() => useUi.getState().setQueueOpen(true));
    const row = document.querySelector<HTMLElement>("#dz-fix-queue [data-row]") as HTMLElement;
    fireEvent.keyDown(row, { key: "d" });
    await waitFor(() => expect(button.isConnected).toBe(false));
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => useUi.getState().setQueueOpen(false));
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H1"));
  });
});
