// @vitest-environment happy-dom
import type { LiveListParams, LiveSessionInfo, StructureResult } from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import type { Alert } from "../src/screens/live/alerts.ts";
import { LiveFeed } from "../src/screens/live/feed.ts";
import type { FeedEvent } from "../src/screens/live/model.ts";
import {
  noticeOf,
  noticesBetween,
  useSlowNotice,
  watchRoom,
  watchStuck,
} from "../src/shell/notices.ts";
import { storedNotices, useUi } from "../src/store.ts";
import { browserNotices, type Notice } from "../src/transport.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

afterEach(() => {
  cleanup();
  resetUi();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const session = (more: Partial<LiveSessionInfo> = {}): LiveSessionInfo => ({
  vendor: "claude-code",
  sessionId: "L1",
  cwd: "/w/basic",
  running: true,
  status: "busy",
  name: "Secret plan",
  via: "registry",
  started: true,
  ...more,
});

describe("noticesBetween", () => {
  const texts = (before: LiveSessionInfo[], after: LiveSessionInfo[]) =>
    noticesBetween(before, after).map((n) => noticeOf(n.session, n.what).text);

  it("tells of a finished turn and of an end in the middle of the work", () => {
    const other = session({ sessionId: "L2" });
    expect(texts([session(), other], [session({ status: "idle" }), other])).toEqual([
      "Claude Code session L1 waits for you.",
    ]);
    expect(texts([session(), other], [other])).toEqual([
      "Claude Code session L1 ended while it was working.",
    ]);
  });

  it("tells once that a permission or an answer is needed", () => {
    const asks = (waitingFor: LiveSessionInfo["waitingFor"]) =>
      session({ status: "waiting", waitingFor });
    expect(texts([session()], [asks("permission")])).toEqual([
      "Claude Code session L1 needs your permission.",
    ]);
    expect(texts([session({ status: "idle" })], [asks("answer")])).toEqual([
      "Claude Code session L1 needs your answer.",
    ]);
    expect(texts([asks("permission")], [asks("permission")])).toEqual([]);
    expect(texts([asks("permission")], [session()])).toEqual([]);
    expect(texts([session()], [asks("other")])).toEqual([]);
  });

  it("is quiet about everything else", () => {
    const idle = session({ status: "idle" });
    expect(texts([], [idle])).toEqual([]);
    expect(texts([idle], [session()])).toEqual([]);
    expect(texts([idle], [])).toEqual([]);
    expect(texts([session()], [session({ status: "unknown" })])).toEqual([]);
    // /clear: the next session takes its place.
    expect(texts([session()], [session({ sessionId: "L2", status: "idle" })])).toEqual([]);
  });
});

describe("watchStuck", () => {
  /** Three calls that fail the same way, and the reply after each. */
  const failures = (from: number): FeedEvent[] =>
    [0, 1, 2].flatMap((i) => {
      const at = from + i * 3;
      const callId = `c${at}`;
      const steps = [
        { type: "tool.call", callId, tool: "Bash", inputDigest: `d${from}` },
        { type: "tool.result", callId, tool: "Bash", status: "error", resultBytes: 10 },
        { type: "model.call", model: "m", inputTokens: 5, outputTokens: 5, cachedTokens: 100 },
      ];
      return steps.map((step, j) => ({
        seq: at + j,
        event: {
          ts: new Date(1_800_000_000_000 + (at + j) * 1000).toISOString(),
          sessionId: "L1",
          agentPath: ["main"],
          vendor: "claude-code",
          origin: "observed",
          refs: [],
          ...step,
        } as unknown as FeedEvent["event"],
      }));
    });

  it("tells once of new trouble, not of trouble in the history", () => {
    const feed = new LiveFeed(
      fakeTransport(),
      { vendor: "claude-code", sessionId: "L1" },
      recorded<StructureResult>("structure/get"),
    );
    const tell = vi.fn();
    const stop = watchStuck(feed, tell);
    const take = (events: FeedEvent[], reset = false) =>
      feed.take({ session: session(), cursor: "c", reset, events, more: false });
    take(failures(1), true);
    expect(feed.model.hints.list.length).toBeGreaterThan(0);
    expect(tell).not.toHaveBeenCalled();
    // One by one: the hint of the failures and that of the replies are one notice.
    for (const e of failures(20)) take([e]);
    expect(tell).toHaveBeenCalledTimes(1);
    // The same events sent again are no news.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_000);
    take([...failures(1), ...failures(20)], true);
    expect(tell).toHaveBeenCalledTimes(1);
    for (const e of failures(40)) take([e]);
    expect(tell).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe("watchRoom", () => {
  const step = (seq: number, more: Record<string, unknown>): FeedEvent => ({
    seq,
    event: {
      ts: new Date(1_800_000_000_000 + seq * 1000).toISOString(),
      sessionId: "L1",
      agentPath: ["main"],
      vendor: "claude-code",
      origin: "observed",
      refs: [],
      ...more,
    } as unknown as FeedEvent["event"],
  });
  const reply = (seq: number, context: number) =>
    step(seq, { type: "model.call", model: "m", inputTokens: context, outputTokens: 5 });
  const cut = (seq: number, tokensBefore: number) =>
    step(seq, { type: "context.compacted", tokensBefore, trigger: "auto" });

  function setup(limits = [{ model: "m", tokens: 100_000, compactions: 7 }]) {
    const feed = new LiveFeed(
      fakeTransport(),
      { vendor: "claude-code", sessionId: "L1" },
      recorded<StructureResult>("structure/get"),
    );
    const tell = vi.fn();
    const stop = watchRoom(feed, limits, tell);
    const take = (events: FeedEvent[], reset = false) =>
      feed.take({ session: session(), cursor: "c", reset, events, more: false });
    return { tell, take, stop };
  }

  it("tells once when the context comes close, and again after a compaction", () => {
    const { tell, take, stop } = setup();
    take([reply(1, 50_000)], true);
    take([reply(2, 89_000)]);
    expect(tell).not.toHaveBeenCalled();
    take([reply(3, 90_000)]);
    expect(tell).toHaveBeenCalledTimes(1);
    // Fuller, or a little less full: the same news.
    take([reply(4, 95_000)]);
    take([reply(5, 85_000)]);
    take([reply(6, 96_000)]);
    expect(tell).toHaveBeenCalledTimes(1);
    take([cut(7, 100_000)]);
    take([reply(8, 20_000)]);
    take([reply(9, 92_000)]);
    expect(tell).toHaveBeenCalledTimes(2);
    stop();
  });

  it("is quiet about a context that was full before it was looked at", () => {
    const { tell, take } = setup();
    take([reply(1, 95_000)], true);
    take([reply(2, 97_000)]);
    expect(tell).not.toHaveBeenCalled();
  });

  it("is quiet when too few compactions of the model are known", () => {
    const { tell, take } = setup([]);
    take([reply(1, 50_000)], true);
    take([reply(2, 900_000)]);
    expect(tell).not.toHaveBeenCalled();
  });
});

describe("The choice of notices", () => {
  it("is remembered by event, and an old switch stands for the events it had", () => {
    localStorage.setItem("daedalyze.live.notices", "on");
    expect(storedNotices()).toEqual(["turn", "asks", "ended", "stuck"]);
    localStorage.setItem("daedalyze.live.notices", "off");
    expect(storedNotices()).toEqual([]);
    useUi.getState().setLiveNotice("compaction", true);
    useUi.getState().setLiveNotice("turn", true);
    expect(localStorage.getItem("daedalyze.live.notices")).toBe("turn,compaction");
    expect(storedNotices()).toEqual(["turn", "compaction"]);
    useUi.getState().setLiveNotice("compaction", false);
    useUi.getState().setLiveNotice("turn", false);
    expect(localStorage.getItem("daedalyze.live.notices")).toBe("off");
  });
});

describe("useSlowNotice", () => {
  it("tells of every slow call once, also while an earlier one is still open", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    act(() => useUi.setState({ liveNotices: ["stuck"] }));
    const show = vi.fn();
    const slow = (id: string): Alert => ({ id, level: "stuck", key: "t:Bash", text: id });
    let alerts = [slow("a")];
    // biome-ignore lint/correctness/noComponentHookFactories: only for this test
    function Probe() {
      const [, again] = useState(0);
      useSlowNotice({ vendor: "claude-code", sessionId: "L1" }, alerts);
      return (
        <button type="button" onClick={() => again((n) => n + 1)}>
          again
        </button>
      );
    }
    const notices = { show, allowed: () => true, allow: async () => true };
    renderWith(<Probe />, Object.assign(fakeTransport(), { notices }));
    const next = (list: Alert[]) => {
      alerts = list;
      fireEvent.click(screen.getByRole("button", { name: "again" }));
    };
    expect(show).toHaveBeenCalledTimes(1);
    next([slow("a"), slow("b")]);
    expect(show).toHaveBeenCalledTimes(2);
    next([slow("b")]);
    next([slow("a"), slow("b")]);
    expect(show).toHaveBeenCalledTimes(2);
  });
});

describe("Notify me", () => {
  function setup(allowed: boolean) {
    const shown: Notice[] = [];
    const state = { sessions: [session()], cursor: "1", changed: () => {} };
    const fake = Object.assign(
      fakeTransport({
        "live/list": async (p) => {
          if ((p as LiveListParams | undefined)?.cursor === state.cursor)
            await new Promise<void>((done) => {
              state.changed = done;
            });
          return { cursor: state.cursor, vendors: ["claude-code"], sessions: state.sessions };
        },
      }),
      {
        notices: {
          show: (n: Notice) => shown.push(n),
          allowed: () => allowed,
          allow: async () => allowed,
        },
      },
    );
    const change = (status: LiveSessionInfo["status"]) => {
      state.sessions = [session({ status })];
      state.cursor = String(Number(state.cursor) + 1);
      state.changed();
    };
    const waits = () =>
      fake.requests.filter(
        (r) => r.method === "live/list" && (r.params as LiveListParams | undefined)?.waitMs,
      ).length;
    return { fake, shown, change, waits };
  }

  it("is off at first, then tells on every screen unless the page has the focus", async () => {
    const { fake, shown, change, waits } = setup(true);
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    act(() => useUi.getState().showLive());
    renderWith(<App />, fake);
    const button = await screen.findByRole("button", { name: "Notify me" });
    expect(waits()).toBe(0);
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(await screen.findByRole("checkbox", { name: "Finished its turn" }));
    await screen.findByText("Notify me: 1 on");
    expect(localStorage.getItem("daedalyze.live.notices")).toBe("turn");
    act(() => useUi.getState().showScreen("rules"));
    await waitFor(() => expect(waits()).toBe(1));
    change("idle");
    await waitFor(() => expect(shown).toHaveLength(1));
    expect(shown[0]?.session).toEqual({ vendor: "claude-code", sessionId: "L1" });
    expect(JSON.stringify(shown)).not.toContain("Secret plan");

    focus.mockReturnValue(true);
    await waitFor(() => expect(waits()).toBe(2));
    change("busy");
    await waitFor(() => expect(waits()).toBe(3));
    change("idle");
    await waitFor(() => expect(waits()).toBe(4));
    expect(shown).toHaveLength(1);

    act(() => useUi.getState().showLive());
    fireEvent.click(await screen.findByRole("button", { name: "Notify me: 1 on" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Finished its turn" }));
    await waitFor(() => expect(useUi.getState().liveNotices).toEqual([]));
    expect(localStorage.getItem("daedalyze.live.notices")).toBe("off");
  });

  it("tells only of the events that are switched on", async () => {
    const { fake, shown, change, waits } = setup(true);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    act(() => useUi.setState({ liveNotices: ["ended"] }));
    renderWith(<App />, fake);
    await waitFor(() => expect(waits()).toBe(1));
    change("idle");
    await waitFor(() => expect(waits()).toBe(2));
    expect(shown).toHaveLength(0);
  });

  it("does not watch the list for the events of the open session", async () => {
    const { fake, waits } = setup(true);
    act(() => useUi.setState({ liveNotices: ["stuck", "compaction"] }));
    renderWith(<App />, fake);
    await screen.findByRole("link", { name: "Sessions" });
    expect(waits()).toBe(0);
  });

  it("says when the browser does not allow them", async () => {
    const { fake, waits } = setup(false);
    act(() => useUi.getState().showLive());
    renderWith(<App />, fake);
    fireEvent.click(await screen.findByRole("button", { name: "Notify me" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Finished its turn" }));
    expect((await screen.findByRole("alert")).textContent).toContain("does not let this page");
    expect(useUi.getState().liveNotices).toEqual([]);
    expect(waits()).toBe(0);
  });

  it("is not offered where the shell has no notices", async () => {
    act(() => useUi.getState().showLive());
    const { fake } = setup(true);
    renderWith(<App />, Object.assign(fake, { notices: undefined }));
    await screen.findByRole("button", { name: "Wait for a new session" });
    expect(screen.queryByRole("button", { name: "Notify me" })).toBeNull();
  });

  it("leads from a browser notification to the session", () => {
    const made: { body?: string; onclick?: () => void; close: () => void }[] = [];
    class FakeNotification {
      static permission = "denied";
      onclick?: () => void;
      close = vi.fn();
      constructor(
        _title: string,
        readonly options: { body: string },
      ) {
        made.push(this);
      }
    }
    vi.stubGlobal("Notification", FakeNotification);
    const post = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    const notice = { text: "It waits.", session: { vendor: "claude-code", sessionId: "L1" } };
    const notices = browserNotices();
    notices.show(notice);
    expect(made).toHaveLength(0);
    FakeNotification.permission = "granted";
    notices.show(notice);
    made[0]?.onclick?.();
    expect(post.mock.calls[0]?.[0]).toEqual({
      type: "focus",
      route: "live",
      session: notice.session,
    });
  });
});
