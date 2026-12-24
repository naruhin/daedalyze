// @vitest-environment happy-dom
import type {
  LabelParams,
  SessionDetail,
  SessionLabel,
  SessionRef,
  SessionsParams,
  SessionsResult,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { sessionFacts, sessionName, sessionTitle } from "../src/labels.ts";
import { listPage } from "../src/screens/sessions/list.ts";
import { useSessionsList } from "../src/screens/sessions/state.ts";
import { useNaming } from "../src/shell/SessionName.tsx";
import { useUi } from "../src/store.ts";
import { RpcError } from "../src/transport.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

const S1 = { vendor: "claude-code", sessionId: "S1" };
const S2 = { vendor: "claude-code", sessionId: "S2" };
const AUTO_S1 = "Reads in src/api/users.ts · 1 subagent · 1 min";
const AUTO_S2 = "release-notes skill · 3 tool calls · 1 subagent";
const keyOf = (s: SessionRef) => `${s.vendor}/${s.sessionId}`;

/** A server that keeps names and pins, as the real one does. */
function server(start: Record<string, SessionLabel> = {}) {
  const labels = new Map(Object.entries(start));
  const labelled = <T extends SessionRef>(s: T) => {
    const label = labels.get(keyOf(s));
    return label ? { ...s, label } : s;
  };
  const transport = fakeTransport({
    "sessions/list": (params) =>
      listPage(
        recorded<SessionsResult>("sessions/list").sessions.map(labelled),
        params as SessionsParams | undefined,
      ),
    "sessions/get": (params) => {
      const ref = params as SessionRef;
      const label = labels.get(keyOf(ref));
      return { ...recorded<SessionDetail>("sessions/get", ref), ...(label ? { label } : {}) };
    },
    "sessions/label": (params) => {
      const { name, pinned, ...ref } = params as LabelParams;
      const { ...label } = labels.get(keyOf(ref)) ?? {};
      if (name === null) delete label.name;
      else if (name !== undefined) label.name = name;
      if (pinned === false) delete label.pinned;
      else if (pinned) label.pinned = true;
      labels.set(keyOf(ref), label);
      return label;
    },
  });
  const sent = () =>
    transport.requests.filter((r) => r.method === "sessions/label").map((r) => r.params);
  return { transport, sent };
}

const rows = () => [...document.querySelectorAll<HTMLElement>(".sx-row")];
const names = () =>
  rows()
    .sort((a, b) => Number(a.dataset.row) - Number(b.dataset.row))
    .map((r) => r.querySelector(".sx-name")?.textContent);
const rowNamed = async (name: string) => {
  await waitFor(() => expect(names()).toContain(name));
  return rows().find((r) => r.querySelector(".sx-name")?.textContent === name) as HTMLElement;
};

const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 600,
  });
});
afterAll(() => {
  if (height) Object.defineProperty(HTMLElement.prototype, "clientHeight", height);
});
beforeEach(() => {
  resetUi();
  useSessionsList.setState({
    vendor: undefined,
    outcome: "all",
    sort: "newest",
    scrollTop: 0,
    opened: undefined,
  });
  useUi.setState({ route: "sessions", placed: true });
});
afterEach(() => {
  cleanup();
  useNaming.getState().close();
  resetUi();
});

describe("names of sessions", () => {
  it("are the user's own, else automatic, else the facts", () => {
    const bare = { ...S1, startedAt: null, model: "m" };
    expect(sessionName(bare)).toBe("Claude Code · S1 · m");
    expect(sessionTitle(bare)).toBe("Claude Code · S1 · m");
    const auto = { ...bare, summary: { name: "Edits in a", branch: "main" } };
    expect(sessionName(auto)).toBe("Edits in a");
    const own = { ...auto, label: { name: "Login bug" } };
    expect(sessionName(own)).toBe("Login bug");
    expect(sessionFacts(own)).toBe("Claude Code · S1 · main · m");
    expect(sessionTitle(own)).toBe("Login bug, Claude Code · S1 · main · m");
  });

  it("F2 names the session of the row, and an empty field gives the automatic name back", async () => {
    const { transport, sent } = server();
    renderWith(<App />, transport);
    const row = await rowNamed(AUTO_S1);
    row.focus();
    fireEvent.keyDown(row, { key: "F2" });
    const dialog = await screen.findByRole("dialog", { name: "Rename session" });
    const field = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Name" });
    expect(field.value).toBe("");
    expect(field.placeholder).toBe(AUTO_S1);
    fireEvent.change(field, { target: { value: "  Login bug " } });
    fireEvent.submit(field);
    const named = await rowNamed("Login bug");
    expect(sent()).toEqual([{ ...S1, name: "Login bug" }]);
    // The facts stay under the own name.
    expect(named.textContent).toContain("Claude Code · main · claude-opus-5-5");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(named));

    fireEvent.keyDown(named, { key: "F2" });
    fireEvent.click(await screen.findByRole("button", { name: "Use automatic name" }));
    await rowNamed(AUTO_S1);
    expect(sent().at(-1)).toEqual({ ...S1, name: null });
  });

  it("P pins the row: it moves to the top and keeps the focus; P again puts it back", async () => {
    const { transport } = server();
    renderWith(<App />, transport);
    const row = await rowNamed(AUTO_S2);
    const before = names();
    expect(before.at(-1)).toBe(AUTO_S2);
    row.focus();
    fireEvent.keyDown(row, { key: "p" });
    await waitFor(() => expect(names()[0]).toBe(AUTO_S2));
    await waitFor(() => expect(document.activeElement?.getAttribute("data-row")).toBe("0"));
    expect(document.activeElement?.getAttribute("aria-label")).toContain(", pinned,");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "p" });
    await waitFor(() => expect(names()).toEqual(before));
    await waitFor(() => expect(document.activeElement?.getAttribute("data-row")).toBe("2"));
  });

  it("leaves P alone while single-key shortcuts are off", async () => {
    const { transport, sent } = server();
    useUi.setState({ shortcuts: false });
    renderWith(<App />, transport);
    fireEvent.keyDown(await rowNamed(AUTO_S2), { key: "p" });
    expect(sent()).toEqual([]);
  });

  it("says why a name was not saved and keeps the text", async () => {
    const { transport } = server();
    const request = transport.request.bind(transport);
    transport.request = (async (method: never, params: never) => {
      if (method === "sessions/label") throw new RpcError(-32603, "disk is full");
      return request(method, params);
    }) as typeof transport.request;
    renderWith(<App />, transport);
    fireEvent.keyDown(await rowNamed(AUTO_S1), { key: "F2" });
    const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "Name" });
    fireEvent.change(field, { target: { value: "Login bug" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toContain("disk is full");
    expect(field.value).toBe("Login bug");
  });

  it("are on the session page, with buttons to rename and pin", async () => {
    const { transport, sent } = server({ [keyOf(S1)]: { name: "Login bug" } });
    useUi.setState({ route: "session", session: S1 });
    renderWith(<App />, transport);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Login bug");
    fireEvent.click(screen.getByRole("button", { name: "Pin" }));
    const pinned = await screen.findByRole("button", { name: "Pinned" });
    expect(pinned.getAttribute("aria-pressed")).toBe("true");
    expect(sent()).toEqual([{ ...S1, pinned: true }]);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "Name" });
    expect(field.value).toBe("Login bug");
    expect(field.placeholder).toBe(AUTO_S1);
  });

  it("are found in the palette, pinned ones first", async () => {
    const { transport } = server({ [keyOf(S2)]: { name: "Release dry run", pinned: true } });
    renderWith(<App />, transport);
    await rowNamed("Release dry run");
    act(() => useUi.getState().openPalette("dry run"));
    const own = await screen.findByRole("option", { name: /^Release dry run/ });
    expect(own.textContent).toContain("pinned · Claude Code · ");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    const sessions = screen
      .getAllByRole("option")
      .map((o) => o.textContent ?? "")
      .filter((t) => /\d events$/.test(t));
    expect(sessions[0]).toMatch(/^Release dry run/);
  });
});

describe("names in Live", () => {
  const live = (over: object) => ({
    ...S1,
    cwd: "/w/basic",
    running: true,
    status: "busy",
    via: "registry",
    started: true,
    name: "Title from the vendor",
    ...over,
  });
  const withLive = (session: object, start: Record<string, SessionLabel> = {}) => {
    const { transport } = server(start);
    const request = transport.request.bind(transport);
    transport.request = (async (method: string, params: never) => {
      if (method === "live/list")
        return { cursor: "c", vendors: ["claude-code"], sessions: [session] };
      if (method === "live/limits") return { limits: [] };
      if (method === "live/events") {
        // Followed: the next answer waits, as on the server.
        if ((params as { cursor?: string }).cursor) return new Promise(() => {});
        return { session, cursor: "c", reset: true, events: [], more: false };
      }
      return request(method as never, params);
    }) as typeof transport.request;
    return transport;
  };

  it("an own name goes before the vendor's title, in the list and on the session", async () => {
    useUi.getState().showLive();
    renderWith(<App />, withLive(live({ label: { name: "Login bug", pinned: true } })));
    const list = await screen.findByRole("list", { name: "Running sessions" });
    fireEvent.click(await within(list).findByRole("button", { name: /^Login bug/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "Login bug" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Pinned" })).toBeTruthy();
  });

  it("a session that has ended has its automatic or own name when it is imported", async () => {
    const ended = live({ running: false, status: "unknown", via: "log", name: undefined });
    useUi.getState().showLive(S1);
    const view = renderWith(<App />, withLive(ended));
    expect(await screen.findByRole("heading", { level: 1, name: AUTO_S1 })).toBeTruthy();
    view.unmount();
    renderWith(<App />, withLive(ended, { [keyOf(S1)]: { name: "Login bug" } }));
    expect(await screen.findByRole("heading", { level: 1, name: "Login bug" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename" })).toBeTruthy();
  });
});
