// @vitest-environment happy-dom
import type {
  ContextResult,
  ImportResultMessage,
  InitializeResult,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { FirstRunScreen, importedText } from "../src/screens/firstrun/index.tsx";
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
  it("says one fact from the config and offers the import, or to go on without", async () => {
    renderWith(<FirstRunScreen />, fakeTransport(noSessions));
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe(
      "Claude Code loads ≈195 tokens before your first prompt",
    );
    expect(screen.getByText(/Plus 1 of unknown size\. Codex: \d+ tokens\./)).toBeTruthy();
    const bar = await screen.findByRole("group", { name: "Context at session start, by item" });
    expect(screen.getByText(/^This repository only/)).toBeTruthy();
    const panel = screen.getByRole("region", { name: "Which of them are used?" });
    expect(within(panel).getByText(/^Your Claude Code and Codex session logs tell/)).toBeTruthy();
    expect(within(panel).getByText(/^Everything stays on this computer/)).toBeTruthy();
    expect(within(panel).getAllByRole("button")).toHaveLength(2);
    fireEvent.click(within(bar).getByRole("button", { name: /^CLAUDE\.md, 152 tokens/ }));
    expect(useUi.getState()).toMatchObject({
      route: "item",
      nodeId: "claude-code:instruction:project:CLAUDE.md",
    });
    act(() => useUi.getState().showScreen("firstrun"));
    fireEvent.click(within(panel).getByRole("button", { name: "Skip for now" }));
    expect(useUi.getState().route).toBe("context");
  });

  it("imports with progress, stays, and leads to what stands out first", async () => {
    let finish: (r: ImportResultMessage) => void = () => {};
    let done = false;
    const transport = fakeTransport({
      "sessions/list": (params) =>
        done ? recorded("sessions/list", params) : { total: 0, sessions: [] },
      "trace/import": () => new Promise<ImportResultMessage>((r) => (finish = r)),
    });
    useUi.setState({ route: "firstrun", placed: true });
    renderWith(<App />, transport);
    const panel = await screen.findByRole("region", { name: "Which of them are used?" });
    fireEvent.click(within(panel).getByRole("button", { name: "Import sessions" }));
    expect(await within(panel).findByRole("button", { name: "Importing…" })).toBeTruthy();
    expect(within(panel).getByText("Looking for session logs…")).toBeTruthy();
    act(() => useUi.setState({ importProgress: { vendor: "codex", done: 1, total: 4 } }));
    expect(within(panel).getByText("Codex: 1 of 4 sessions")).toBeTruthy();
    expect(within(panel).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
    done = true;
    await act(async () => {
      finish({ imported: 3, unchanged: 0, failed: [] });
      transport.notify("workspace/changed", { reason: "import" });
    });
    const result = await screen.findByRole("region", {
      name: "Imported 3 sessions · Nov 1 – Dec 2",
    });
    expect(useUi.getState().route).toBe("firstrun");
    // One statement, one button for it, and the way to everything else.
    expect(await within(result).findAllByRole("listitem")).toHaveLength(1);
    expect(within(result).getAllByRole("button")).toHaveLength(2);
    expect(within(result).queryByRole("progressbar")).toBeNull();
    fireEvent.click(within(result).getAllByRole("button")[0] as HTMLElement);
    expect(useUi.getState().route).not.toBe("firstrun");
  });

  it("says so when the import finds nothing", async () => {
    renderWith(
      <FirstRunScreen />,
      fakeTransport({
        ...noSessions,
        "trace/import": () => ({ imported: 0, unchanged: 0, failed: [] }),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Import sessions" }));
    expect(await screen.findByText(/^No session of this repository found/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skip for now" })).toBeTruthy();
  });

  it("starts a repository without a harness with an example", async () => {
    const init = recorded<InitializeResult>("initialize");
    renderWith(<FirstRunScreen />, fakeTransport({ initialize: () => ({ ...init, vendors: [] }) }));
    expect(await screen.findByRole("heading", { name: "No agent setup here yet" })).toBeTruthy();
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
