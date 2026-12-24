// @vitest-environment happy-dom
import { matchesSearch, searchWords } from "@daedalyze/server/event-search";
import type {
  AgentRun,
  EventsResult,
  SessionsParams,
  SessionsResult,
} from "@daedalyze/server/protocol";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SessionsScreen } from "../src/screens/sessions/index.tsx";
import {
  badgesOf,
  filterSessions,
  formatDuration,
  listPage,
  outcomeOf,
  sortSessions,
} from "../src/screens/sessions/list.ts";
import {
  describe as describeEvent,
  describeMerged,
  EVENT_FAMILIES,
  flattenAgents,
  mergeCalls,
  nodeLabel,
  type TimelineEvent,
} from "../src/screens/sessions/model.ts";
import { useSessionsList } from "../src/screens/sessions/state.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

const CODEX = { vendor: "codex", sessionId: "019a0000-0000-7000-8000-000000000001" };
const S1 = { vendor: "claude-code", sessionId: "S1" };

const listed = () => recorded<SessionsResult>("sessions/list").sessions;

/** `sessions/list` as the server answers it: filtered, sorted, then paged. */
const serverList = (params: unknown): SessionsResult =>
  listPage(listed(), params as SessionsParams | undefined);

/** Many copies of the first recorded session, for paging and keys. */
function manySessions(total: number) {
  const one = listed()[0];
  if (!one) throw new Error("no recorded session");
  return (params: unknown): SessionsResult => {
    const p = params as SessionsParams;
    const offset = p.offset ?? 0;
    const count = Math.max(0, Math.min(p.limit ?? 50, total - offset));
    return {
      total,
      sessions: Array.from({ length: count }, (_, i) => ({
        ...one,
        sessionId: `s-${offset + i}`,
      })),
    };
  };
}

const rowOf = (re: RegExp) => screen.getByRole("button", { name: re });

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
  useUi.setState({ route: "sessions", placed: true });
  useSessionsList.setState({
    vendor: undefined,
    outcome: "all",
    sort: "newest",
    scrollTop: 0,
    opened: undefined,
  });
});

afterEach(() => {
  cleanup();
  resetUi();
});

describe("sessions history", () => {
  it("lists the sessions with outcome, sparkline, counts and badges, and opens one", async () => {
    const transport = fakeTransport({ "sessions/list": serverList });
    renderWith(<SessionsScreen />, transport);
    expect(await screen.findByText(/3 sessions imported/)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Sessions" })).toBeTruthy();

    const s1 = rowOf(/Claude Code.*claude-opus-5-5/);
    expect(s1.getAttribute("data-outcome")).toBe("failures");
    expect(within(s1).getByText("Failures")).toBeTruthy();
    expect(within(s1).getByText("main")).toBeTruthy();
    expect(within(s1).getByText(/claude-opus-5-5 \+1/)).toBeTruthy();
    expect(within(s1).getByText("33s · 2 prompts")).toBeTruthy();
    expect(within(s1).getByText("1,005")).toBeTruthy();
    expect(within(s1).getByText("security-checklist")).toBeTruthy();
    for (const badge of ["2 errors", "1 tool failure", "1 denied", "compacted"]) {
      expect(within(s1).getByText(badge)).toBeTruthy();
    }
    expect(s1.getAttribute("aria-label")).toContain("9 model calls, 8 tool calls, 1 subagent");
    // No prompt text is stored: the name comes from files and counts, the facts follow.
    expect(within(s1).getByText("Reads in src/api/users.ts · 1 subagent · 1 min")).toBeTruthy();
    expect(s1.getAttribute("aria-label")).toMatch(
      /^Reads in src\/api\/users\.ts · 1 subagent · 1 min, Claude Code · .* · main · claude-opus-5-5,/,
    );
    expect(s1.querySelector("svg.dz-spark")).toBeTruthy();
    // The peak is the main agent's, and says so.
    expect(within(s1).getByText("main peak")).toBeTruthy();
    expect(s1.getAttribute("aria-label")).toContain("main agent peak context 1,005 tokens");
    // Few points: dots and a baseline; compacted: a red dash at the right end.
    expect(s1.querySelectorAll(".sx-spark-dot").length).toBe(7);
    expect(s1.querySelector(".sx-spark-base")).toBeTruthy();
    expect(within(s1).getByTestId("spark-compaction")).toBeTruthy();

    const s2 = rowOf(/claude-sonnet-4-5/);
    expect(s2.getAttribute("data-outcome")).toBe("clean");
    expect(within(s2).queryByText("compacted")).toBeNull();
    expect(within(s2).queryByTestId("spark-compaction")).toBeNull();
    // One log scale for every row: S2 (peak 4) sits far below the Codex session (5,000).
    const yOf = (row: HTMLElement) =>
      Math.min(
        ...[...row.querySelectorAll(".sx-spark-dot")].map((d) => Number(d.getAttribute("cy"))),
      );
    const codex = rowOf(/Codex/);
    expect(yOf(s2)).toBeGreaterThan(yOf(codex) + 10);
    // The most used "skill" of S2 is a command: it takes the command's icon once the IR is read.
    await waitFor(() => expect(within(s2).getByTitle("Command invoked most")).toBeTruthy());
    expect(within(s1).getByTitle("Skill invoked most")).toBeTruthy();

    const list = transport.requests.find((r) => r.method === "sessions/list");
    expect(list?.params).toEqual({ limit: 100, offset: 0, pinnedFirst: true });

    fireEvent.click(s1);
    expect(useUi.getState()).toMatchObject({ route: "session", session: S1 });
  });

  it("filters by vendor on the server", async () => {
    const transport = fakeTransport({ "sessions/list": serverList });
    renderWith(<SessionsScreen />, transport);
    await screen.findByText(/3 sessions imported/);
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(await screen.findByText(/1 session imported/)).toBeTruthy();
    expect(
      transport.requests.some(
        (r) => r.method === "sessions/list" && (r.params as SessionsParams).vendor === "codex",
      ),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: /claude-opus/ })).toBeNull();
    expect(useSessionsList.getState().vendor).toBe("codex");
  });

  it("filters by outcome and sorts by the biggest context", async () => {
    const transport = fakeTransport({ "sessions/list": serverList });
    renderWith(<SessionsScreen />, transport);
    await screen.findByText(/3 sessions imported/);
    fireEvent.click(screen.getByRole("radio", { name: "With issues" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /claude-sonnet/ })).toBeNull());
    expect(await screen.findByText("2 match")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /claude-sonnet/ })).toBeNull();
    expect(screen.getByText(/2 sessions with issues/)).toBeTruthy();
    expect(
      transport.requests.some(
        (r) => r.method === "sessions/list" && (r.params as SessionsParams).outcome === "issues",
      ),
    ).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: "Any outcome" }));
    fireEvent.click(screen.getByRole("radio", { name: "Biggest context" }));
    await waitFor(() => {
      const rows = screen
        .getAllByRole("button")
        .filter((b) => b.classList.contains("sx-row"))
        .map((b) => b.getAttribute("aria-label") ?? "");
      expect(rows.map((r) => /gpt|opus|sonnet/.exec(r)?.[0])).toEqual(["gpt", "opus", "sonnet"]);
    });
  });

  it("says when no session matches an outcome", async () => {
    const clean = (params: unknown) =>
      listPage(listed().slice(2), params as SessionsParams | undefined);
    renderWith(<SessionsScreen />, fakeTransport({ "sessions/list": clean }));
    await screen.findByText(/1 session imported/);
    fireEvent.click(screen.getByRole("radio", { name: "Compacted" }));
    expect(await screen.findByText("No session matches")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show any outcome" }));
    expect(await screen.findByRole("button", { name: /claude-sonnet/ })).toBeTruthy();
  });

  it("loads the next page when the list is scrolled to its end", async () => {
    const transport = fakeTransport({ "sessions/list": manySessions(150) });
    const { container } = renderWith(<SessionsScreen />, transport);
    await screen.findByText(/150 sessions imported/);
    const scroller = container.querySelector(".dz-page");
    if (!(scroller instanceof HTMLElement)) throw new Error("no scroll container");
    scroller.scrollTop = 95 * 74;
    fireEvent.scroll(scroller);
    await waitFor(() =>
      expect(
        transport.requests.some(
          (r) => r.method === "sessions/list" && (r.params as SessionsParams).offset === 100,
        ),
      ).toBe(true),
    );
  });

  it("moves between rows with the arrow keys", async () => {
    renderWith(<SessionsScreen />, fakeTransport({ "sessions/list": manySessions(30) }));
    await screen.findByText(/30 sessions imported/);
    const row = (i: number) => {
      const el = document.querySelector<HTMLElement>(`[data-row="${i}"]`);
      if (!el) throw new Error(`no row ${i}`);
      return el;
    };
    await waitFor(() => row(0));
    row(0).focus();
    fireEvent.keyDown(row(0), { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(row(1)));
    fireEvent.keyDown(row(1), { key: "ArrowUp" });
    await waitFor(() => expect(document.activeElement).toBe(row(0)));
    fireEvent.keyDown(row(0), { key: "End" });
    // happy-dom ignores `scrollTo`: scroll as the browser would; the row takes the focus once rendered.
    const scroller = document.querySelector(".dz-page");
    if (!(scroller instanceof HTMLElement)) throw new Error("no scroll container");
    scroller.scrollTop = 30 * 74 - 600;
    fireEvent.scroll(scroller);
    await waitFor(() => expect(document.activeElement?.getAttribute("data-row")).toBe("29"));
  });

  it("offers to import logs when there are no sessions", async () => {
    const transport = fakeTransport({
      "sessions/list": () => ({ total: 0, sessions: [] }),
      "trace/import": () => ({ imported: 2, unchanged: 0, failed: [] }),
    });
    renderWith(<SessionsScreen />, transport);
    expect(await screen.findByText("No sessions imported yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import sessions" }));
    await waitFor(() =>
      expect(transport.requests.some((r) => r.method === "trace/import")).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "How it works" }));
    expect(useUi.getState().route).toBe("firstrun");
  });

  it("keeps the filter and focuses the opened row on the way back", async () => {
    const transport = fakeTransport({ "sessions/list": serverList });
    const view = renderWith(<SessionsScreen />, transport);
    await screen.findByText(/3 sessions imported/);
    fireEvent.click(screen.getByRole("radio", { name: "Claude Code" }));
    await screen.findByText(/2 sessions imported/);
    fireEvent.click(rowOf(/claude-sonnet-4-5/));
    view.unmount();
    renderWith(<SessionsScreen />, transport);
    expect(await screen.findByText(/2 sessions imported/)).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Claude Code" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await waitFor(() => expect(document.activeElement).toBe(rowOf(/claude-sonnet-4-5/)));
  });
});

describe("history helpers", () => {
  const [codex, s1, s2] = listed();

  it("tells the outcome and the badges from the totals", () => {
    expect(outcomeOf(s1?.summary)).toBe("failures");
    expect(outcomeOf(s2?.summary)).toBe("clean");
    expect(outcomeOf(undefined)).toBe("unknown");
    const denied = s2?.summary && { ...s2.summary, denied: 2 };
    expect(outcomeOf(denied)).toBe("denied");
    expect(badgesOf(codex?.summary).map((b) => [b.text, b.tone])).toEqual([
      ["1 error", "error"],
      ["1 tool failure", "error"],
      ["1 denied", "warn"],
      ["compacted", "accent"],
    ]);
  });

  it("filters, sorts and formats durations", () => {
    const all = listed();
    expect(filterSessions(all, "issues").map((s) => s.sessionId)).toEqual([CODEX.sessionId, "S1"]);
    expect(filterSessions(all, "compacted")).toHaveLength(2);
    expect(sortSessions(all, "peak").map((s) => s.sessionId)).toEqual([
      CODEX.sessionId,
      "S1",
      "S2",
    ]);
    expect(formatDuration(33_000)).toBe("33s");
    expect(formatDuration(245_000)).toBe("4m 05s");
    expect(formatDuration(2 * 3600_000 + 600_000)).toBe("2h 10m");
    expect(formatDuration(undefined)).toBeUndefined();
  });
});

describe("event descriptions", () => {
  const events = recorded<EventsResult>("sessions/events", S1).events;
  const of = (type: TimelineEvent["type"]) => {
    const e = events.find((x) => x.type === type);
    if (!e) throw new Error(`no ${type}`);
    return describeEvent(e);
  };

  it("describes each type in one line", () => {
    expect(of("model.call").text).toBe(
      "claude-opus-5-5 · in 10 · cached 0 · cache write 900 · out 40",
    );
    expect(of("tool.result").text).toBe("Read → ok · 26 B");
    expect(of("skill.invoked").text).toBe("Skill security-checklist · called by the model");
    expect(of("agent.spawned").text).toBe("Spawned agent code-reviewer");
    expect(of("mcp.call").text).toBe("MCP tracker · create_issue");
    expect(of("error")).toEqual({ text: "api: API Error: 529 overloaded", tone: "error" });
  });

  it("marks failures and compactions of unknown size", () => {
    const denied = events.find((e) => e.type === "tool.result" && e.status === "denied");
    expect(denied && describeEvent(denied).tone).toBe("warn");
    const codex = recorded<EventsResult>("sessions/events", CODEX).events;
    const compacted = codex.find((e) => e.type === "context.compacted");
    expect(compacted && describeEvent(compacted).text).toBe(
      "Context compacted · 5,000 → ? tokens (size after not logged)",
    );
  });

  it("gives each event family a fixed colour; only errors use a state colour", () => {
    const colors = new Map(EVENT_FAMILIES.map((f) => [f.id, f.color]));
    expect(colors.get("errors")).toBe("--dz-error");
    for (const f of EVENT_FAMILIES) {
      if (f.id !== "errors") expect(["--dz-error", "--dz-accent"], f.id).not.toContain(f.color);
    }
  });

  it("labels nodes and agents", () => {
    expect(nodeLabel("claude-code:hook:project:PreToolUse:Bash:0.0")).toBe(
      "Hook PreToolUse · Bash",
    );
    expect(nodeLabel("x:hook:project:Stop::0.0")).toBe("Hook Stop · any tool");
    const detail = recorded<{ agents: AgentRun }>("sessions/get", S1);
    expect(flattenAgents(detail.agents).map((r) => [r.label, r.depth])).toEqual([
      ["main", 0],
      ["code-reviewer#a1b2c3", 1],
    ]);
    const codex = recorded<{ agents: AgentRun }>("sessions/get", CODEX).agents;
    expect(flattenAgents(codex).map((r) => r.label)).toEqual(["main", "reviewer#00000002"]);
  });
});

describe("compact event rows", () => {
  const events = recorded<EventsResult>("sessions/events", S1).events;

  it("folds results and bare calls into the row of the action", () => {
    const { results, hidden } = mergeCalls(events);
    expect(results.get(4)?.index).toBe(5);
    expect(results.get(8)?.index).toBe(9);
    expect([...hidden]).toEqual(expect.arrayContaining([5, 7, 9]));
    expect(hidden.has(8)).toBe(false);
    const partial = mergeCalls(events.slice(0, 5));
    expect(partial.results.get(4)).toBeNull();
    expect(describeMerged(events[4] as TimelineEvent, null).text).toBe("Read users.ts → …");
    expect(describeMerged(events[21] as TimelineEvent, results.get(21))).toMatchObject({
      text: "MCP tracker · create_issue → denied · 225 B · 1.0s",
      tone: "warn",
    });
  });

  it("searches names, details and linked components", () => {
    const hook = events.find((e) => e.type === "hook.fired") as TimelineEvent;
    expect(matchesSearch(hook, searchWords("guard-bash"))).toBe(true);
    expect(matchesSearch(hook, searchWords("hook pretooluse"))).toBe(true);
    expect(matchesSearch(hook, searchWords("nothing-like-this"))).toBe(false);
  });

  it("finds an event by any word its row and its components show", () => {
    for (const event of events) {
      const { text, detail = "" } = describeEvent(event);
      const shown = searchWords([text, detail, ...event.refs.map(nodeLabel)].join(" "))
        // Punctuation around a word belongs to the sentence, and `k?` figures to the row.
        .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""));
      expect(shown.filter((w) => !matchesSearch(event, [w]))).toEqual([]);
    }
  });
});

describe("agent labels", () => {
  const run = (path: string[], name: string, children: AgentRun[] = []): AgentRun => ({
    path,
    name,
    events: 1,
    usage: { input: 0, cached: 0, cacheWrite: 0, output: 0, calls: 0 },
    peakContext: 0,
    children,
  });

  it("tells apart Codex subagents spawned in the same minute", () => {
    const a = "019a0000-0000-7000-8000-000000000002";
    const b = "019a0000-0000-7000-8000-000000000003";
    const tree = run(["main"], "main", [
      run(["main", `reviewer#${a}`], "reviewer"),
      run(["main", `reviewer#${b}`], "reviewer"),
    ]);
    expect(flattenAgents(tree).map((r) => r.label)).toEqual([
      "main",
      "reviewer#00000002",
      "reviewer#00000003",
    ]);
  });

  it("lengthens a slice until it differs, and numbers what cannot differ", () => {
    const tree = run(["main"], "main", [
      run(["main", "worker#abcdefgh1"], "worker"),
      run(["main", "worker#abcdefgh2"], "worker"),
      run(["main", "sidechain"], "sidechain", [run(["main", "sidechain", "x"], "sidechain")]),
    ]);
    expect(flattenAgents(tree).map((r) => r.label)).toEqual([
      "main",
      "worker#abcdefgh1",
      "worker#abcdefgh2",
      "sidechain",
      "sidechain (2)",
    ]);
  });
});
