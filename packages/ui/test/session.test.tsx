// @vitest-environment happy-dom
import { matchesSearch, searchWords } from "@daedalyze/server/event-search";
import type {
  EventsParams,
  EventsResult,
  HintsResult,
  MarksResult,
  SessionDetail,
  SessionHint,
  SessionsParams,
  SessionsResult,
} from "@daedalyze/server/protocol";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { compactTokens } from "../src/format.ts";
import { EVENTS_PAGE, markText } from "../src/screens/session/events.ts";
import { SessionScreen } from "../src/screens/session/index.tsx";
import {
  buildTimeline,
  cursorFigure,
  defaultEvent,
  momentsOf,
  nearestMark,
  niceStep,
  shareOf,
  summaryOf,
  totalsOf,
} from "../src/screens/session/timeline.ts";
import { useSessionsList } from "../src/screens/sessions/state.ts";
import { useUi } from "../src/store.ts";
import { RpcError } from "../src/transport.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

const CODEX = { vendor: "codex", sessionId: "019a0000-0000-7000-8000-000000000001" };
const S1 = { vendor: "claude-code", sessionId: "S1" };
const S2 = { vendor: "claude-code", sessionId: "S2" };

/** `sessions/events` as the server answers it: filtered by agent and type, then paged. */
function serverEvents(params: unknown): EventsResult {
  const p = params as EventsParams;
  const all = recorded<EventsResult>("sessions/events", {
    vendor: p.vendor,
    sessionId: p.sessionId,
  }).events.filter(
    (e) =>
      (!p.agentPath || e.agentPath.join("/") === p.agentPath.join("/")) &&
      (!p.types || p.types.includes(e.type)) &&
      matchesSearch(e, searchWords(p.text ?? "")),
  );
  const offset = p.offset ?? 0;
  return { total: all.length, events: all.slice(offset, offset + (p.limit ?? 1000)) };
}

function serverList(params: unknown): SessionsResult {
  const p = (params ?? {}) as SessionsParams;
  const all = recorded<SessionsResult>("sessions/list").sessions.filter(
    (s) => !p.vendor || s.vendor === p.vendor,
  );
  return { total: all.length, sessions: all };
}

/** `sessions/get` of a session the recording lacks fails as the server does. */
function serverGet(params: unknown): SessionDetail {
  const p = params as { vendor: string; sessionId: string };
  const known = recorded<SessionsResult>("sessions/list").sessions.some(
    (s) => s.vendor === p.vendor && s.sessionId === p.sessionId,
  );
  if (!known) throw new RpcError(-32002, "unknown session");
  return recorded<SessionDetail>("sessions/get", p);
}

const transport = () =>
  fakeTransport({
    "sessions/events": serverEvents,
    "sessions/list": serverList,
    "sessions/get": serverGet,
  });

const eventRequests = (t: ReturnType<typeof fakeTransport>) =>
  t.requests.filter((r) => r.method === "sessions/events").map((r) => r.params as EventsParams);

function open(session: typeof S1, event?: number) {
  useUi.getState().showSession(session, event);
  const t = transport();
  return { t, ...renderWith(<SessionScreen />, t) };
}

const detailOf = (s: typeof S1) => recorded<SessionDetail>("sessions/get", s);
const marksOf = (s: typeof S1) => recorded<MarksResult>("sessions/marks", s);

// happy-dom has no layout: give scroll containers a height so the virtualizers render rows.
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
  useSessionsList.setState({ vendor: undefined, outcome: "all", sort: "newest", scrollTop: 0 });
});
afterEach(() => {
  cleanup();
  resetUi();
});

describe("session page", () => {
  it("shows the scoreboard: outcome, title, one sentence and the stat plate", async () => {
    open(S1);
    const h1 = await screen.findByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Reads in src/api/users.ts · 1 subagent · 1 min");
    expect(screen.getByTitle("Vendor and start").textContent).toMatch(
      /^Claude Code · Dec 1, \d\d:00$/,
    );
    expect(screen.getByText("Failures")).toBeTruthy();
    // Branch and models from the history's totals; the session id as a chip.
    expect(await screen.findByText("claude-haiku-5-5")).toBeTruthy();
    expect(screen.getByText("#S1")).toBeTruthy();
    const story = document.querySelector(".ss-story")?.textContent ?? "";
    expect(story).toBe(
      "claude-opus-5-5 ran 33s on 2 prompts: 9 model calls and 8 tool calls (1 failed, 1 denied, 1 blocked by a hook); spawned code-reviewer; 2 errors; the context was compacted once, the log reports 160k → 9.0k; peak context per call 3,003 (code-reviewer#a1b2c3).",
    );
    const stats = [...document.querySelectorAll(".ss-stat")].map((el) => [
      el.querySelector("b")?.textContent,
      el.querySelector("span")?.textContent,
    ]);
    expect(stats).toEqual([
      ["33s", "Duration"],
      ["2", "Prompts"],
      ["9", "Model calls"],
      ["8", "Tool calls"],
      ["1", "Subagents"],
      ["3,003tk", "Peak context"],
      ["1", "Compactions"],
      ["2", "Errors"],
    ]);
    // Every number here is from the logs.
    expect(screen.getAllByTitle(/comes from the session log/).length).toBe(1);
  });

  it("rests the cursor on the compaction and shows it in the event pane", async () => {
    open(S1);
    const pane = await screen.findByRole("region", { name: "Event" });
    expect(
      await within(pane).findByText("▲ Context compacted (auto) · 160,000 → 9,000 tokens"),
    ).toBeTruthy();
    expect(within(pane).getByText("S1.jsonl:20")).toBeTruthy();
    expect(within(pane).getByText("tokensBefore")).toBeTruthy();
    // The timeline draws the cut with the sizes the log reports, off the calls' scale.
    expect(screen.getByText("▲ Compacted · log 160k → 9.0k · off-scale")).toBeTruthy();
    // The cursor shows the compaction's own figure (the context after it), above the scale.
    expect(screen.getByTestId("cursor-figure").textContent).toContain("▲ 9.0k tk");
  });

  it("jumps to a key moment, steps with the keys and follows a ref to its item", async () => {
    open(S1);
    const moments = await screen.findByRole("list", { name: "Key moments" });
    const chips = within(moments).getAllByRole("button");
    expect(chips.map((c) => c.getAttribute("data-kind")).slice(0, 6)).toEqual([
      "spawn",
      "denied",
      "blocked",
      "failure",
      "compaction",
      "error",
    ]);
    fireEvent.click(within(moments).getByText("Spawned code-reviewer"));
    expect(useUi.getState().event).toBe(16);
    const pane = screen.getByRole("region", { name: "Event" });
    expect(await within(pane).findByText("Spawned agent code-reviewer")).toBeTruthy();
    fireEvent.click(within(pane).getByRole("button", { name: /code-reviewer/ }));
    expect(useUi.getState()).toMatchObject({
      route: "item",
      nodeId: "claude-code:agent:project:code-reviewer",
    });
  });

  it("puts the stepper in the key moments header and keeps the stat sub-lines short", async () => {
    open(S1);
    const head = (await screen.findByText("Key moments")).parentElement as HTMLElement;
    expect(within(head).getByRole("button", { name: "Previous moment to check" })).toBeTruthy();
    expect(within(head).getByRole("button", { name: /6 to check/ })).toBeTruthy();
    const subs = [...document.querySelectorAll(".ss-stat-sub")].map((el) => el.textContent);
    expect(subs).toContain("in code-reviewer");
    expect(subs).toContain("▲ off-scale");
  });

  it("moves the cursor on the timeline with the arrow keys", async () => {
    open(S1, 3);
    const timeline = await screen.findByRole("group", { name: /^Timeline, 41 events/ });
    fireEvent.keyDown(timeline, { key: "ArrowRight" });
    expect(useUi.getState().event).toBe(4);
    fireEvent.keyDown(timeline, { key: "ArrowRight", shiftKey: true });
    // The next moment to check: the denied MCP call.
    expect(useUi.getState().event).toBe(22);
    fireEvent.keyDown(timeline, { key: "End" });
    expect(useUi.getState().event).toBe(40);
    fireEvent.keyDown(timeline, { key: "Home" });
    expect(useUi.getState().event).toBe(0);
    // One lane per agent, a cut per compaction.
    expect(timeline.querySelectorAll(".tl-stripe")).toHaveLength(2);
    expect(timeline.querySelectorAll(".tl-cut")).toHaveLength(1);
  });

  it("offers the timeline as a table", async () => {
    open(S1);
    fireEvent.click(await screen.findByRole("radio", { name: "Table" }));
    const table = await screen.findByRole("table", { name: /Events of the session/ });
    expect(within(table).getByRole("columnheader", { name: "Tokens" })).toBeTruthy();
    const row = within(table).getByRole("button", {
      name: "Show event 22 at +14s on the timeline",
    });
    expect(row.closest("tr")?.textContent).toContain("denied");
    fireEvent.click(row);
    expect(useUi.getState().event).toBe(22);
  });

  it("pages the events, filters them by kind and searches their names", async () => {
    const { t } = open(S1);
    const list = await screen.findByLabelText(/^Events, 41 in time order/);
    expect(eventRequests(t)[0]).toEqual({ ...S1, offset: 0, limit: EVENTS_PAGE });
    // Compact: a tool call with its result is one row.
    expect(
      await within(list).findByText("MCP tracker · create_issue → denied · 225 B · 1.0s"),
    ).toBeTruthy();
    fireEvent.click(within(list).getByText(/API Error: 529 overloaded/));
    expect(useUi.getState().event).toBe(30);

    fireEvent.click(screen.getByRole("button", { name: /^Errors\s*2$/ }));
    await waitFor(() =>
      expect(eventRequests(t).some((p) => p.types?.join() === "error")).toBe(true),
    );
    await waitFor(() => expect(screen.getByLabelText(/^Events, 2 in time order/)).toBeTruthy());

    // A component missing from the config searches the events for it.
    fireEvent.click(screen.getByRole("button", { name: /^deploy-prod/ }));
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("deploy-prod");
    expect(await screen.findByText(/1 event match “deploy-prod”/)).toBeTruthy();
  });

  it("lists what the session touched and what the main agent carried", async () => {
    open(S1);
    const used = await screen.findByText("Components used");
    const block = used.closest("section");
    if (!block) throw new Error("no block");
    expect(await within(block).findByText("security-checklist")).toBeTruthy();
    expect(screen.getByText("S1.jsonl")).toBeTruthy();
    expect(screen.getByText("agent-a1b2c3.jsonl")).toBeTruthy();
    const carried = await screen.findByRole("region", { name: /Loaded at start/ });
    const claude = within(carried).getByRole("button", { name: /CLAUDE\.md/ });
    // Always loaded: the logs cannot show its use.
    expect(within(claude).getByText("n/a")).toBeTruthy();
    expect(within(carried).getByRole("button", { name: /code-reviewer/ }).textContent).toContain(
      "✓ 2×",
    );
    fireEvent.click(within(block).getByRole("button", { name: /tracker/ }));
    expect(useUi.getState().nodeId).toBe("claude-code:mcpServer:project:tracker");
  });

  it("goes to the newer and older sessions of the history", async () => {
    open(S1);
    const older = await screen.findByRole("button", { name: "Older ›" });
    await waitFor(() => expect(older.hasAttribute("disabled")).toBe(false));
    fireEvent.click(older);
    expect(useUi.getState().session).toEqual(S2);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Older ›" }).hasAttribute("disabled")).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "‹ Newer" }));
    expect(useUi.getState().session).toEqual(S1);
    const newer = screen.getByRole("button", { name: "‹ Newer" });
    await waitFor(() => expect(newer.hasAttribute("disabled")).toBe(false));
    fireEvent.click(newer);
    expect(useUi.getState().session).toEqual(CODEX);
    fireEvent.click(await screen.findByRole("button", { name: /Sessions/ }));
    expect(useUi.getState().route).toBe("sessions");
  });

  it("says a session that is not in the data is not found", async () => {
    open({ vendor: "claude-code", sessionId: "gone" });
    expect(await screen.findByText(/session is not in the current data/i)).toBeTruthy();
  });
});

describe("timeline model", () => {
  it("builds a lane per agent, pairs tools and finds the off-scale compaction", () => {
    const m = buildTimeline(detailOf(S1), marksOf(S1).marks, marksOf(S1).total);
    expect(m.lanes.map((l) => [l.name, l.depth, l.runId, l.calls])).toEqual([
      ["main", 0, undefined, 7],
      ["code-reviewer", 1, "a1b2c3", 2],
    ]);
    expect(m.series[0]?.map((p) => p.tokens)).toEqual([910, 905, 925, 945, 965, 985, 1005]);
    expect(m.peak).toEqual({ tokens: 3003, lane: 1 });
    // Each call runs to the next result of its agent.
    expect(m.spans.map((s) => [s.from.i, s.to?.i, s.to?.status])).toContainEqual([
      20,
      22,
      "denied",
    ]);
    expect(m.compactions).toEqual([
      { i: 27, t: 18000, lane: 0, before: 160000, after: 9000, offScale: true },
    ]);
    // The spawn leads to the code-reviewer lane.
    expect(m.spawns.map((s) => s.child)).toEqual([1]);
    expect(m.duration).toBe(33000);
  });

  it("keeps an unlogged size after a compaction unknown, never 0", () => {
    const m = buildTimeline(detailOf(CODEX), marksOf(CODEX).marks);
    expect(m.compactions[0]).toMatchObject({ before: 5000, after: null, offScale: false });
  });

  it("labels the cursor with the event's own figure, else the context near it", () => {
    const m = buildTimeline(detailOf(S1), marksOf(S1).marks, marksOf(S1).total);
    const at = (i: number) => {
      const mark = m.marks.find((x) => x.i === i);
      if (!mark) throw new Error(`no mark ${i}`);
      return cursorFigure(m, mark);
    };
    expect(at(27)).toMatchObject({ text: "9.0k tk", at: 9000 });
    const call = m.marks.find((x) => x.type === "model.call" && x.tokens != null);
    expect(call && cursorFigure(m, call)?.text).toBe(`${compactTokens(call?.tokens ?? 0)} tk`);
    const sized = m.marks.find(
      (x) => x.type !== "model.call" && x.type !== "context.compacted" && x.tokens != null,
    );
    expect(sized && cursorFigure(m, sized)?.text).toMatch(/^size .* tk$/);
    const bare = m.marks.find((x) => x.i > 3 && x.tokens === undefined);
    expect(bare && cursorFigure(m, bare)).toMatchObject({
      near: true,
      text: expect.stringMatching(/^context ≈ /),
    });
    // A compaction whose size after is not logged: "?", never 0.
    const codex = buildTimeline(detailOf(CODEX), marksOf(CODEX).marks);
    const cut = codex.marks.find((x) => x.type === "context.compacted");
    expect(cut && cursorFigure(codex, cut)).toEqual({ text: "? tk" });
  });

  it("collects the key moments and starts the cursor on the first compaction", () => {
    const m = buildTimeline(detailOf(S1), marksOf(S1).marks);
    const moments = momentsOf(m);
    expect(moments.map((x) => [x.i, x.kind])).toEqual([
      [16, "spawn"],
      [22, "denied"],
      [25, "blocked"],
      [26, "failure"],
      [27, "compaction"],
      [30, "error"],
      [31, "error"],
    ]);
    expect(defaultEvent(m, moments)).toBe(27);
    const clean = buildTimeline(detailOf(S2), marksOf(S2).marks);
    expect(defaultEvent(clean, momentsOf(clean))).toBe(0);
  });

  it("finds the nearest mark on both axes and picks tidy steps", () => {
    const m = buildTimeline(detailOf(S1), marksOf(S1).marks);
    const time = shareOf(m, "time");
    expect(nearestMark(m.marks, time, 18000 / 33000)?.i).toBe(27);
    const seq = shareOf(m, "sequence");
    expect(nearestMark(m.marks, seq, 22 / 40)?.i).toBe(22);
    expect(niceStep(3003)).toBe(1000);
    expect(niceStep(160000)).toBe(50000);
    expect(niceStep(0)).toBe(1);
  });

  it("counts the session and words one sentence from the numbers", () => {
    const detail = detailOf(CODEX);
    const m = buildTimeline(detail, marksOf(CODEX).marks);
    const totals = totalsOf(detail, m);
    expect(totals).toMatchObject({
      prompts: 2,
      modelCalls: 3,
      toolCalls: 9,
      subagents: 1,
      errors: 1,
      toolFailures: 1,
      denied: 1,
      compactions: 1,
      partial: false,
    });
    const text = summaryOf({
      model: "gpt-5.1-codex",
      duration: "32s",
      totals,
      subagentNames: ["reviewer"],
      compactions: m.compactions,
    })
      .map((p) => p.text)
      .join("");
    expect(text).toBe(
      "gpt-5.1-codex ran 32s on 2 prompts: 3 model calls and 9 tool calls (1 failed, 1 denied); spawned reviewer; 1 error; the context was compacted once, the log reports 5.0k → ?.",
    );
  });

  it("words a mark from what it carries when its event is not loaded", () => {
    const names = (id: string) => (id.endsWith("tracker") ? "tracker" : undefined);
    expect(
      markText(
        { i: 1, t: 0, agentPath: ["main"], type: "mcp.call", nodeId: "x:mcpServer:p:tracker" },
        names,
      ),
    ).toBe("MCP tracker");
    expect(
      markText({ i: 2, t: 0, agentPath: ["main"], type: "model.call", tokens: 9100 }, names),
    ).toBe("Model call · 9.1k tok");
    expect(
      markText({ i: 3, t: 0, agentPath: ["main"], type: "tool.result", status: "denied" }, names),
    ).toBe("Tool result · denied");
    expect(
      markText({ i: 4, t: 0, agentPath: ["main"], type: "context.compacted", tokens: null }, names),
    ).toBe("Compacted → ? (not logged)");
  });
});

const START = detailOf(S1).session.startedAt as string;

describe("Hints on the session page", () => {
  const hint: SessionHint = {
    kind: "same-failure",
    title: "Bash failed 3 times with the same input",
    advice: "Say it in the instructions.",
    ts: new Date(Date.parse(START) + 65_000).toISOString(),
    lastAt: START,
    event: 4,
    agentPath: ["main"],
    count: 3,
  };
  const page = (answer: () => HintsResult) => {
    useUi.getState().showSession(S1);
    const t = fakeTransport({
      "sessions/events": serverEvents,
      "sessions/list": serverList,
      "sessions/get": serverGet,
      "sessions/hints": answer,
    });
    return renderWith(<SessionScreen />, t);
  };

  it("lists them with their time, and a click shows the event", async () => {
    page(() => ({ hints: [hint] }));
    const row = await screen.findByRole("button", { name: /Bash failed 3 times/ });
    expect(row.textContent).toContain("+1m 05s");
    expect(row.textContent).toContain("Say it in the instructions.");
    fireEvent.click(row);
    expect(useUi.getState().event).toBe(4);
    expect(row.getAttribute("aria-current")).toBe("true");
  });

  it("says nothing without any, and shows a wrong threshold without hiding the session", async () => {
    page(() => ({ hints: [] }));
    await screen.findByRole("heading", { name: "Timeline" });
    expect(screen.queryByText("Worth a second look")).toBeNull();
    cleanup();
    page(() => {
      throw new RpcError(-32001, ".daedalyze/config.yaml: hints.heavy.share: Too big");
    });
    expect(await screen.findByText(/hints\.heavy\.share/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Timeline" })).toBeTruthy();
  });
});
