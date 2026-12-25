// @vitest-environment happy-dom
import type { ImportResultMessage } from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { useUi } from "../src/store.ts";
import { type Host, RpcError } from "../src/transport.ts";
import { fakeTransport, openSettings, recorded, renderWith, resetUi } from "./fake.tsx";

const KEY = "daedalyze.import.auto";

beforeEach(() => {
  // As a link to a screen does: the first run does not open by itself.
  useUi.setState({ placed: true });
});
afterEach(() => {
  cleanup();
  resetUi();
  localStorage.removeItem(KEY);
});

function open(
  answer: () => unknown = () => ({ imported: 0, unchanged: 3, failed: [] }),
  { on = true, host = "browser" }: { on?: boolean; host?: Host } = {},
) {
  useUi.setState({ autoImport: on });
  const transport = Object.assign(fakeTransport({ "trace/import": answer }), { host });
  renderWith(<App />, transport);
  const imports = () => transport.requests.filter((r) => r.method === "trace/import").length;
  return { transport, imports };
}
const settled = () => act(() => new Promise<void>((done) => setTimeout(done, 50)));
const main = () => screen.findByRole("main", { name: "Context" });

describe("The import when the page opens", () => {
  it("does not run without consent, nor in an IDE, which has a setting of its own", async () => {
    const browser = open(undefined, { on: false });
    await main();
    await settled();
    expect(browser.imports()).toBe(0);
    cleanup();
    const ide = open(undefined, { host: "jetbrains" });
    await main();
    await settled();
    expect(ide.imports()).toBe(0);
  });

  it("runs once, leaves the screen usable and says what came in", async () => {
    let finish: (r: ImportResultMessage) => void = () => {};
    const { transport, imports } = open(
      () => new Promise<ImportResultMessage>((r) => (finish = r)),
    );
    await main();
    await waitFor(() => expect(imports()).toBe(1));
    expect(screen.queryByText(/^Importing logs/)).toBeNull();
    act(() => useUi.getState().showScreen("sessions"));
    expect(await screen.findByRole("main", { name: "Sessions" })).toBeTruthy();
    await act(async () => {
      finish({ imported: 2, unchanged: 1, failed: [{ session: "S9", error: "broken" }] });
      transport.notify("workspace/changed", { reason: "import" });
    });
    expect(await screen.findByText(/Imported 2 sessions/)).toBeTruthy();
    // A log that cannot be read would be news at every opening.
    expect(screen.queryByText(/1 session failed/)).toBeNull();
    await settled();
    expect(imports()).toBe(1);
  });

  it("says nothing when nothing is new or another window imports already", async () => {
    for (const answer of [
      () => ({ imported: 0, unchanged: 3, failed: [{ session: "S9", error: "broken" }] }),
      () => {
        throw new RpcError(-32003, "an import is already running");
      },
    ]) {
      const { imports } = open(answer);
      await main();
      await waitFor(() => expect(imports()).toBe(1));
      await settled();
      expect(screen.queryByText(/Import(ed|ing| failed)/)).toBeNull();
      cleanup();
    }
  });

  it("says when it failed as a whole, with a retry by hand", async () => {
    let fail = true;
    const { imports } = open(() => {
      if (fail) throw new RpcError(-32603, "disk full");
      return { imported: 0, unchanged: 3, failed: [] };
    });
    expect(await screen.findByText(/Import failed: disk full/)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/Imported 0 sessions/)).toBeTruthy();
    expect(imports()).toBe(2);
  });
});

describe("The consent to it", () => {
  it("is given in the settings menu, is kept, and waits for the next opening", async () => {
    const { imports } = open(undefined, { on: false });
    const menu = await openSettings();
    const item = within(menu).getByRole("menuitemcheckbox", {
      name: /^Import new sessions on opening/,
    });
    expect(item.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(item);
    expect(useUi.getState().autoImport).toBe(true);
    expect(localStorage.getItem(KEY)).toBe("on");
    await settled();
    expect(imports()).toBe(0);
  });

  it.each(["browser", "test"] as const)("is offered after the first import (%s)", async (host) => {
    let done = false;
    useUi.setState({ route: "firstrun" });
    const transport = Object.assign(
      fakeTransport({
        "sessions/list": (params) =>
          done ? recorded("sessions/list", params) : { total: 0, sessions: [] },
        "trace/import": () => {
          done = true;
          return { imported: 3, unchanged: 0, failed: [] };
        },
      }),
      { host },
    );
    renderWith(<App />, transport);
    const name = /^Import new sessions of this repository/;
    const panel = await screen.findByRole("region", { name: "Which of them are used?" });
    expect(screen.queryByRole("checkbox", { name })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Import sessions" }));
    await waitFor(() => expect(done).toBe(true));
    act(() => transport.notify("workspace/changed", { reason: "import" }));
    await screen.findByRole("region", { name: /^Imported 3 sessions/ });
    const box = screen.queryByRole("checkbox", { name }) as HTMLInputElement | null;
    // The demo and the IDEs do not keep it here.
    if (host !== "browser") return expect(box).toBeNull();
    expect(box?.checked).toBe(false);
    fireEvent.click(box as HTMLInputElement);
    expect(localStorage.getItem(KEY)).toBe("on");
  });
});
