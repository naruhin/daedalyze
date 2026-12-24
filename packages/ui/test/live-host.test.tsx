// @vitest-environment happy-dom
/** The Live screen in the frame of another page: what it is told, and what it tells. */
import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import type { FeedEvent } from "../src/screens/live/model.ts";
import { forget, hear } from "../src/shell/host.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, renderWith, resetUi } from "./fake.tsx";

const ID = "caef0bcf-cacc-4c61-a579-c59dcc5ec131";
const PAGE = "http://127.0.0.1:9000";
const T0 = Date.parse("2026-12-20T10:00:00Z");

const busy: LiveSessionInfo = {
  vendor: "claude-code",
  sessionId: ID,
  cwd: "/w/basic",
  running: true,
  status: "busy",
  startedAt: new Date(T0).toISOString(),
  via: "registry",
  started: true,
};
const events = [0, 60, 120].flatMap((at, i): FeedEvent[] => [
  {
    seq: i + 1,
    event: {
      ts: new Date(T0 + at * 1000).toISOString(),
      sessionId: ID,
      agentPath: ["main"],
      vendor: "claude-code",
      origin: "observed",
      refs: [],
      type: "prompt.submitted",
      bytes: 10,
    } as unknown as FeedEvent["event"],
  },
]);
const work = {
  id: "build:shop-api",
  kind: "build",
  label: "shop-api",
  state: "running",
  note: "#12",
  opens: "CI",
  after: [],
};
const works = { type: "live:works", groups: [{ sessions: [ID], title: "T", works: [work] }] };

describe("In the frame of another page", () => {
  const parent = { postMessage: vi.fn() };
  const say = (data: unknown, source: unknown = parent, origin = PAGE) =>
    act(() => {
      const event = new MessageEvent("message", { data, origin });
      Object.defineProperty(event, "source", { value: source });
      window.dispatchEvent(event);
    });
  const told = (type: string) =>
    parent.postMessage.mock.calls.filter(([m]) => m.type === type).map(([m, to]) => [m, to]);
  const open = (session = busy) => {
    const fake = fakeTransport({
      "live/limits": () => ({ limits: [] }),
      "live/list": () => ({ cursor: "1", vendors: ["claude-code"], sessions: [session] }),
      "live/events": (p) =>
        (p as { cursor?: string }).cursor
          ? new Promise(() => {})
          : { session, cursor: "c", reset: true, events, more: false },
    });
    renderWith(<App />, fake);
  };

  beforeEach(() => {
    resetUi();
    parent.postMessage.mockClear();
    vi.spyOn(window, "parent", "get").mockReturnValue(parent as unknown as Window);
  });
  afterEach(() => {
    cleanup();
    forget();
    vi.restoreAllMocks();
  });

  it("says that it is ready, and hears only the page around it", async () => {
    open();
    await waitFor(() => expect(told("live:ready")).toEqual([[{ type: "live:ready" }, "*"]]));
    say({ type: "live:show", session: ID, at: null }, window, "https://evil.example");
    expect(useUi.getState().live).toBeUndefined();
    say({ type: "live:show", session: "../../etc", at: null });
    expect(useUi.getState().live).toBeUndefined();
    say({ type: "live:show", session: ID, at: null });
    expect(useUi.getState().live).toEqual({ vendor: "claude-code", sessionId: ID });
  });

  it("shows a session at the moment asked for", async () => {
    open();
    say({ type: "live:show", session: ID, at: new Date(T0 + 60_000).toISOString() });
    // Two of the three prompts had been sent by then.
    await waitFor(() => {
      const feed = screen.getByRole("list", { name: "Feed, newest first" });
      expect(feed.querySelectorAll('[data-kind="prompt"]')).toHaveLength(2);
    });
  });

  it("shows the works of the session, and tells which one was opened", async () => {
    open();
    say({ type: "live:host", terminal: true });
    say(works);
    say({ type: "live:show", session: ID, at: null });
    await screen.findByText("Click a building with an arrow: it opens CI");
    fireEvent.click(screen.getByRole("button", { name: "shop-api: running, open CI" }));
    expect(told("live:open")).toEqual([[{ type: "live:open", id: work.id }, PAGE]]);
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    expect(told("live:terminal")).toEqual([[{ type: "live:terminal", session: ID }, PAGE]]);
  });

  it("says what needs the user in which session, and takes it back when that is left", async () => {
    open({ ...busy, status: "waiting", waitingFor: "permission" });
    say({ type: "live:host", terminal: false });
    say({ type: "live:show", session: ID, at: null });
    const wait = { id: "wait:", level: "wait", text: "Needs your permission" };
    await waitFor(() =>
      expect(told("live:alerts").at(-1)).toEqual([
        { type: "live:alerts", session: ID, alerts: [wait] },
        PAGE,
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Running sessions" }));
    expect(told("live:alerts").at(-1)).toEqual([
      { type: "live:alerts", session: ID, alerts: [] },
      PAGE,
    ]);
  });

  it("has no word of links and terminals without such a page", async () => {
    open();
    act(() => hear({ type: "live:works", groups: "all" }));
    act(() => useUi.getState().showLive({ vendor: "claude-code", sessionId: ID }));
    await screen.findByRole("list", { name: "Feed, newest first" });
    expect(screen.queryByText(/with an arrow/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Terminal" })).toBeNull();
    expect(told("live:open")).toEqual([]);
  });
});
