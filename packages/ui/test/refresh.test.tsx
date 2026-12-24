// @vitest-environment happy-dom
import type { StructureResult } from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { App } from "../src/App.tsx";
import { changeNote, watchProblem } from "../src/shell/changes.ts";
import { useUi } from "../src/store.ts";
import { type FakeTransport, fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

const CHANGE = {
  reason: "files",
  files: [{ file: "CLAUDE.md", change: "changed" }],
  tokens: [{ vendor: "claude-code", before: 1000, after: 1320 }],
} as const;

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetUi();
  useUi.setState({ filesChanged: undefined });
});

const asked = (t: FakeTransport) => t.requests.length;

/** Reports a change and waits until the screen has asked for everything again. */
async function refresh(transport: FakeTransport) {
  const before = asked(transport);
  act(() => transport.notify("workspace/changed", CHANGE));
  await waitFor(() => expect(asked(transport)).toBeGreaterThan(before));
  await act(() => new Promise((done) => setTimeout(done, 50)));
}

describe("the note about a change", () => {
  it("names the file and the change of tokens", () => {
    expect(changeNote({ ...CHANGE, files: [...CHANGE.files], tokens: [...CHANGE.tokens] })).toBe(
      "CLAUDE.md changed, +320 tokens at start",
    );
  });

  it("says less when less is known", () => {
    const file = (name: string, change: "added" | "removed" | "changed") => ({
      file: name,
      change,
    });
    expect(changeNote({ reason: "files" })).toBe("The harness changed");
    expect(changeNote({ reason: "files", files: [file("a.md", "added")] })).toBe("a.md added");
    expect(
      changeNote({ reason: "files", files: [file("a.md", "removed"), file("b.md", "removed")] }),
    ).toBe("a.md and 1 more removed");
    expect(
      changeNote({ reason: "files", files: [file("a.md", "removed"), file("b.md", "added")] }),
    ).toBe("a.md and 1 more changed");
  });

  it("names the vendors when there are several, and says when nothing moved", () => {
    const tokens = [
      { vendor: "claude-code", before: 2000, after: 500 },
      { vendor: "codex", before: null, after: 40 },
    ];
    const files = [{ file: "AGENTS.md", change: "changed" as const }];
    expect(changeNote({ reason: "files", files, tokens })).toBe(
      "AGENTS.md changed, −1,500 Claude Code, +40 Codex tokens at start",
    );
    expect(
      changeNote({ reason: "files", files, tokens: [{ vendor: "codex", before: 4, after: 4 }] }),
    ).toBe("AGENTS.md changed, same tokens at start");
  });

  it("is shown for a while", async () => {
    const transport = fakeTransport();
    renderWith(<App />, transport);
    await screen.findByText("/w/basic");
    vi.useFakeTimers();
    act(() => transport.notify("workspace/changed", CHANGE));
    expect(screen.getByText("CLAUDE.md changed, +320 tokens at start")).toBeTruthy();
    act(() => vi.advanceTimersByTime(7000));
    expect(screen.queryByText(/CLAUDE\.md changed/)).toBeNull();
  });
});

describe("the state of watching", () => {
  it("has a text for a problem only", () => {
    expect(watchProblem(undefined)).toBeUndefined();
    expect(watchProblem({ state: "off" })).toBeUndefined();
    expect(watchProblem({ state: "on" })).toBeUndefined();
  });

  it("says that the files cannot be watched, until it is dismissed", async () => {
    const transport = fakeTransport({
      initialize: () => ({
        ...recorded<object>("initialize"),
        watch: { state: "failed", message: "ENOSPC" },
      }),
    });
    renderWith(<App />, transport);
    await screen.findByText(/cannot be watched \(ENOSPC\)\. Press Reload/);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/cannot be watched/)).toBeNull();
  });

  it("says that the config is broken, until it is not", async () => {
    const transport = fakeTransport();
    renderWith(<App />, transport);
    await screen.findByText("/w/basic");
    act(() =>
      transport.notify("workspace/watch", {
        state: "on",
        message: "config.yaml: bad:\n\nlint: [\n",
      }),
    );
    await screen.findByText(/cannot be read: config\.yaml: bad\. The last good state is shown/);
    act(() => transport.notify("workspace/watch", { state: "on" }));
    await waitFor(() => expect(screen.queryByText(/cannot be read/)).toBeNull());
  });
});

describe("a refresh keeps the place", () => {
  it.each(["context", "sessions", "vendors", "map", "structure", "tests", "rules"] as const)(
    "%s: the same elements, scrolled as they were, with the same toggles",
    async (route) => {
      const transport = fakeTransport();
      renderWith(<App />, transport);
      await screen.findByText("/w/basic");
      act(() => useUi.getState().showScreen(route));
      const main = screen.getByRole("main");
      await waitFor(() => expect(main.textContent).not.toMatch(/Loading/));
      await act(() => new Promise((done) => setTimeout(done, 50)));

      const toggle = main.querySelector<HTMLElement>('button[aria-pressed="false"]');
      if (toggle) fireEvent.click(toggle);
      const field = main.querySelector<HTMLInputElement>(
        'input[type="search"], input[type="text"]',
      );
      if (field) fireEvent.change(field, { target: { value: "e" } });
      await act(() => new Promise((done) => setTimeout(done, 300)));
      const boxes = [...main.querySelectorAll<HTMLElement>("div, section, aside, ul")];
      for (const box of boxes) box.scrollTop = 7;
      const pressed = () =>
        [...main.querySelectorAll("[aria-pressed]")].map((b) => b.getAttribute("aria-pressed"));
      const was = pressed();
      const place = useUi.getState().context;

      await refresh(transport);

      expect(boxes.filter((box) => !box.isConnected || box.scrollTop !== 7)).toEqual([]);
      expect(pressed()).toEqual(was);
      if (field) expect(field.value).toBe("e");
      expect(useUi.getState()).toMatchObject({ route, context: place });
    },
  );

  it("Structure: the graph keeps the zoom, also when a component is new", async () => {
    // The canvas draws the dot grid in pixels first, then the graph with the view.
    const drawn: number[][] = [];
    const context = new Proxy(
      {},
      {
        get: (_t, name) =>
          name === "setTransform"
            ? (...args: number[]) => drawn.push(args)
            : name === "measureText"
              ? () => ({ width: 10 })
              : () => ({ addColorStop: () => {} }),
        set: () => true,
      },
    );
    const stub = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(context as never);
    vi.stubGlobal("Path2D", class {});
    onTestFinished(() => {
      stub.mockRestore();
      vi.unstubAllGlobals();
    });
    const zoom = () => drawn.at(-1)?.[0];

    let result = recorded<StructureResult>("structure/get");
    const transport = fakeTransport({ "structure/get": () => structuredClone(result) });
    renderWith(<App />, transport);
    await screen.findByText("/w/basic");
    act(() => useUi.getState().showScreen("structure"));
    const canvas = await waitFor(() => {
      const found = document.querySelector("main canvas");
      if (!found) throw new Error("no canvas yet");
      return found;
    });
    const rest = () => act(() => new Promise((done) => setTimeout(done, 400)));
    await rest();
    const fitted = zoom();
    fireEvent.wheel(canvas, { deltaY: -700 });
    await rest();
    const zoomed = zoom();
    expect(zoomed).toBeGreaterThan(fitted as number);

    const [first, ...others] = result.items;
    if (!first) throw new Error("no items");
    result = { ...result, items: [{ ...first, tokens: 9999 }, ...others] };
    await refresh(transport);
    await rest();
    expect(zoom()).toBe(zoomed);

    result = { ...result, items: [...result.items, { ...first, nodeId: `${first.nodeId}-2` }] };
    await refresh(transport);
    await rest();
    expect(zoom()).toBe(zoomed);
  });
});
