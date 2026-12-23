// @vitest-environment happy-dom
import type {
  ContextResult,
  ContextSummary,
  ImportResultMessage,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  budgetSnippet,
  FirstRunScreen,
  importedText,
  suggestLimit,
} from "../src/screens/firstrun/index.tsx";
import { guessOf, NotFoundScreen, whatIsMissing } from "../src/screens/notfound/index.tsx";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

afterEach(() => {
  cleanup();
  resetUi();
});

/** As before the first import: no session, so no line of a context has a use. */
const noSessions = {
  "sessions/list": () => ({ total: 0, sessions: [] }),
  "context/get": (params: unknown) => {
    const r = recorded<ContextResult>("context/get", params);
    return {
      ...r,
      sessions: 0,
      report: { ...r.report, lines: r.report.lines.map(({ usage: _, ...line }) => line) },
    };
  },
};

describe("First run", () => {
  it("shows the steps next to a live preview of the config", async () => {
    renderWith(<FirstRunScreen />, fakeTransport(noSessions));
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Config scanned.Session history missing.",
    );
    const steps = screen.getByRole("region", { name: "Getting started" });
    expect(
      await within(steps).findByText(/14 items and 9 rules from Claude Code and Codex/),
    ).toBeTruthy();
    expect(within(steps).getByText(".codex/config.toml")).toBeTruthy();
    expect(within(steps).getByRole("listitem", { current: "step" }).textContent).toContain(
      "Import session history",
    );
    // The budget snippet is suggested from the largest agent (209 tok): 1,000 / 2,000.
    expect(await within(steps).findByText(/warn: 1000, fail: 2000/)).toBeTruthy();
    expect(within(steps).getByText(/reviewer of Codex, 209 tok/)).toBeTruthy();
    expect(
      await within(steps).findByText(/2 pairs out of sync, 3 components in one vendor only/),
    ).toBeTruthy();

    const preview = screen.getByRole("region", { name: "Context preview" });
    expect(within(preview).getByRole("heading", { level: 2, name: "Main agent" })).toBeTruthy();
    expect(
      await within(preview).findByRole("group", { name: "Context at session start, by item" }),
    ).toBeTruthy();
    expect(within(preview).getAllByText("Usage unknown: import sessions").length).toBe(4);
    fireEvent.click(within(preview).getByRole("button", { name: "Codex · reviewer" }));
    expect(
      await within(preview).findByText("Codex · reviewer", { selector: ".dz-eyebrow" }),
    ).toBeTruthy();
    fireEvent.click(
      await within(preview).findByRole("button", { name: /^Instruction AGENTS.md, 144 tokens/ }),
    );
    expect(useUi.getState()).toMatchObject({
      route: "item",
      nodeId: "codex:instruction:project:AGENTS.md",
    });
  });

  it("imports with progress and opens Context when sessions arrive", async () => {
    let finish: (r: ImportResultMessage) => void = () => {};
    const transport = fakeTransport({
      ...noSessions,
      "trace/import": () => new Promise<ImportResultMessage>((r) => (finish = r)),
    });
    renderWith(<FirstRunScreen />, transport);
    fireEvent.click(await screen.findByRole("button", { name: "Import sessions" }));
    expect(await screen.findByRole("button", { name: "Importing…" })).toBeTruthy();
    expect(screen.getByText("Looking for session logs…")).toBeTruthy();
    act(() => useUi.setState({ importProgress: { vendor: "codex", done: 1, total: 4 } }));
    expect(screen.getByText("Codex: 1 of 4 sessions")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
    useUi.setState({ placed: false, route: "firstrun" });
    await act(async () => finish({ imported: 3, unchanged: 0, failed: [] }));
    await waitFor(() => expect(useUi.getState().route).toBe("context"));
  });

  it("says so when the import finds nothing new", async () => {
    renderWith(
      <FirstRunScreen />,
      fakeTransport({
        ...noSessions,
        "trace/import": () => ({ imported: 0, unchanged: 0, failed: [] }),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Import sessions" }));
    expect(await screen.findByText(/No new session found/)).toBeTruthy();
    expect(useUi.getState().route).toBe("context");
  });

  it("marks the import done with what was imported, and counts the queue as the queue does", async () => {
    renderWith(<FirstRunScreen />);
    const steps = screen.getByRole("region", { name: "Getting started" });
    const step = (await within(steps).findByText(/^3 sessions · /)).closest("li");
    expect(step?.textContent).toMatch(
      /^✓Import session history \(done\)3 sessions · Nov 1 – Dec 2/,
    );
    expect(within(step as HTMLElement).queryByRole("progressbar")).toBeNull();
    // The To fix tile counts the queue rows (a ghost of two vendors is one row), not the findings.
    const preview = screen.getByRole("region", { name: "Context preview" });
    const tile = (await within(preview).findByText("To fix")).closest(".dz-tile");
    // 10 findings (6 warnings, 4 info); the queue merges one ghost of two vendors: 9 rows.
    await waitFor(() => expect(tile?.textContent).toMatch(/9\s*in queue.*5 warnings · 4 info/));
    fireEvent.click(within(step as HTMLElement).getByRole("button", { name: "Open Sessions" }));
    expect(useUi.getState().route).toBe("sessions");
  });

  it("writes the imported sessions and their dates", () => {
    const at = (d: string) => ({ startedAt: d });
    expect(importedText(undefined)).toBe("");
    expect(
      importedText({
        total: 2,
        sessions: [at("2026-12-02T10:00:00Z"), at("2026-11-01T10:00:00Z")],
      }),
    ).toBe("2 sessions · Nov 1 – Dec 2");
    expect(importedText({ total: 9, sessions: [at("2026-12-02T10:00:00Z")] })).toBe(
      "9 sessions · Dec 2",
    );
    expect(
      importedText({
        total: 9,
        sessions: [at("2026-12-02T10:00:00Z"), at("2026-11-01T10:00:00Z")],
      }),
    ).toBe("9 sessions · latest Dec 2");
  });

  it("leads to the vendors and suggests a limit with room", async () => {
    renderWith(<FirstRunScreen />, fakeTransport(noSessions));
    fireEvent.click(await screen.findByRole("button", { name: "Compare vendors" }));
    expect(useUi.getState().route).toBe("vendors");
    const agent = (total: number) => ({ total }) as ContextSummary;
    expect(suggestLimit([])).toBe(1000);
    expect(suggestLimit([agent(209), agent(3200)])).toBe(6500);
    expect(budgetSnippet(6500)).toBe(
      "budgets:\n  always_loaded_tokens: { warn: 6500, fail: 13000 }",
    );
  });
});

describe("Not found", () => {
  it("names what is missing and searches for its name", async () => {
    useUi.getState().showContext();
    useUi.getState().showMissing("claude-code:skill:project:security");
    renderWith(<NotFoundScreen />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "This item is not in the current data",
    );
    expect(screen.getByText("claude-code:skill:project:security")).toBeTruthy();
    const field = screen.getByRole("searchbox");
    expect((field as HTMLInputElement).value).toBe("security");
    expect(field.getAttribute("placeholder")).toBe("Type a name…");
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    const list = screen.getByRole("list", { name: "Matches" });
    await waitFor(() => expect(within(list).getAllByRole("button").length).toBe(2));
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useUi.getState()).toMatchObject({
      route: "item",
      nodeId: "claude-code:skill:project:security-checklist",
    });
  });

  it("says when nothing matches and goes back or home", async () => {
    useUi.getState().showScreen("map");
    useUi.getState().showMissing("/nope");
    renderWith(<NotFoundScreen />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "This page is not in the current data",
    );
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz-nothing" } });
    expect(await screen.findByText("No match in the current data.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(useUi.getState().route).toBe("map");
  });

  it("guesses the kind and the name of an id", () => {
    expect(whatIsMissing("codex:agent:project:x")).toBe("Item");
    expect(whatIsMissing("/item/x")).toBe("Item");
    expect(whatIsMissing("session/codex/1")).toBe("Session");
    expect(whatIsMissing("/nope")).toBe("Page");
    expect(guessOf("claude-code:skill:project:security")).toBe("security");
    expect(guessOf("/nope")).toBe("nope");
  });
});
