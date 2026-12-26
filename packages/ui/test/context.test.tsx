// @vitest-environment happy-dom
import type {
  ContextListResult,
  ContextResult,
  InitializeResult,
  SessionDetail,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { ContextScreen } from "../src/screens/context/index.tsx";
import {
  firstCallOf,
  firstCallStats,
  sortLines,
  squarify,
  suggestedThreshold,
  thresholdSnippet,
  usageText,
} from "../src/screens/context/model.ts";
import { resetLoadout, useLoadout } from "../src/screens/context/state.ts";
import { useSessionsList } from "../src/screens/sessions/state.ts";
import { useQueueState } from "../src/shell/queueState.ts";
import { useUi } from "../src/store.ts";
import { RpcError } from "../src/transport.ts";
import { type FakeTransport, fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

beforeEach(() => {
  localStorage.clear();
  useQueueState.setState({ dismissed: new Set(), last: undefined, scope: "all", order: "tiers" });
});

afterEach(() => {
  cleanup();
  resetUi();
  resetLoadout();
  useSessionsList.setState({ vendor: undefined, scrollTop: 0 });
});

const MAIN = { vendor: "claude-code", agent: null };
const SKILL = "claude-code:skill:project:security-checklist";

const contextGets = (transport: ReturnType<typeof fakeTransport>) =>
  transport.requests.filter((r) => r.method === "context/get").map((r) => r.params);

/** The main agent of Claude Code with the skill never used in the two sessions. */
function withDeadSkill() {
  const report = recorded<ContextResult>("context/get", MAIN);
  for (const line of report.report.lines) {
    if (line.nodeId === SKILL && line.usage) line.usage = { ...line.usage, uses: 0, sessions: 0 };
  }
  const list = recorded<ContextListResult>("context/list");
  const main = list.contexts[0];
  if (main) main.deadWeight = { tokens: 25, items: 1 };
  return fakeTransport({
    "context/get": (p) =>
      (p as { agent: string | null }).agent === null
        ? report
        : recorded("context/get", p as Record<string, unknown>),
    "context/list": () => list,
  });
}

/** The page header of the screen (title and the big total). */
const hero = () => screen.getByRole("heading", { level: 1 }).closest("header") as HTMLElement;

const items = () => screen.findByRole("list", { name: "Items loaded at session start" });

describe("Context screen", () => {
  it("says what is in no file, and asks for no sessions it cannot read", async () => {
    const init = recorded<InitializeResult>("initialize");
    const vendors = init.vendors.map((v) => ({
      ...v,
      traces: false,
      notInFiles: "Rules of your team are not counted here.",
    }));
    const transport = fakeTransport({
      initialize: () => ({ ...init, vendors }),
      "sessions/list": () => ({ total: 0, sessions: [] }),
      "context/get": (p) => ({
        ...recorded<ContextResult>("context/get", p as Record<string, unknown>),
        sessions: 0,
      }),
    });
    renderWith(<ContextScreen />, transport);
    expect(await screen.findByText("Rules of your team are not counted here.")).toBeTruthy();
    expect(screen.getByText(/its session logs are not read/)).toBeTruthy();
    expect(screen.queryByText(/import sessions/)).toBeNull();
  });

  it("shows the loadout of the first agent: header, total, bar and cards", async () => {
    const transport = fakeTransport();
    renderWith(<ContextScreen />, transport);
    expect(await screen.findByRole("heading", { level: 1, name: "Main agent" })).toBeTruthy();
    expect(screen.getByText("Claude Code · main agent")).toBeTruthy();
    expect(within(hero()).getByText("195")).toBeTruthy();
    expect(screen.getByText(/your items at session start · \+1 of unknown size/)).toBeTruthy();
    expect(contextGets(transport)).toContainEqual(MAIN);

    // The capacity bar: one button per item, the unknown size as a `?` slot.
    const bar = screen.getByRole("group", {
      name: "Context of Main agent at session start, by item",
    });
    const seg = within(bar).getByRole("button", { name: /^CLAUDE\.md, 152 tokens/ });
    expect(seg).toBeTruthy();
    expect(within(bar).getByRole("button", { name: /^tracker, size unknown/ })).toBeTruthy();

    // Cards: largest first, with tokens at start, findings and use.
    const cards = within(await items()).getAllByRole("button");
    expect(cards.map((c) => c.getAttribute("aria-label")?.split(",")[0])).toEqual([
      "Instruction CLAUDE.md",
      "Skill security-checklist",
      "Agent code-reviewer",
      "MCP server tracker",
    ]);
    expect(cards[0]?.getAttribute("aria-label")).toContain(
      "152 tokens at start, 78% of all, place 1, 1 finding",
    );
    expect(
      within(cards[0] as HTMLElement).getByText("Always on · logs can't show use"),
    ).toBeTruthy();
    expect(within(cards[1] as HTMLElement).getByText("Used 1× · 1/2 sessions")).toBeTruthy();
    expect(within(cards[1] as HTMLElement).getByText(/body 34 tok · loads on invoke/)).toBeTruthy();
    expect(within(cards[3] as HTMLElement).getByText("size ?")).toBeTruthy();

    fireEvent.click(cards[1] as HTMLElement);
    expect(useUi.getState().route).toBe("item");
    expect(useUi.getState().nodeId).toBe(SKILL);
  });

  it("shows the stat tiles with the origin of each number", async () => {
    renderWith(<ContextScreen />);
    await screen.findByRole("heading", { level: 1, name: "Main agent" });
    const tile = (label: string) =>
      screen
        .getAllByText(label)
        .find((el) => el.closest(".dz-tile"))
        ?.closest(".dz-tile") as HTMLElement | undefined;
    expect(within(tile("Loaded") as HTMLElement).getByText("4")).toBeTruthy();
    expect(within(tile("Loaded") as HTMLElement).getByText("◆ config")).toBeTruthy();
    expect(within(tile("Dead weight") as HTMLElement).getByText("0")).toBeTruthy();
    expect(
      within(tile("Dead weight") as HTMLElement).getByText(
        /none: every item the logs can show was used/,
      ),
    ).toBeTruthy();
    await waitFor(() => expect(within(tile("To fix") as HTMLElement).getByText("2")).toBeTruthy());
    expect(within(tile("Sessions") as HTMLElement).getByText("2")).toBeTruthy();
    useSessionsList.setState({ scrollTop: 300 });
    fireEvent.click(
      within(tile("Sessions") as HTMLElement).getByRole("button", { name: "history" }),
    );
    expect(useUi.getState().route).toBe("sessions");
    // The list opens on the vendor the tile counts.
    expect(useSessionsList.getState().vendor).toBe("claude-code");
    expect(useSessionsList.getState().scrollTop).toBe(0);
  });

  it("lists what is left to set up, and hides on request", async () => {
    renderWith(<ContextScreen />);
    const guide = await screen.findByRole("region", { name: "Getting started" });
    expect(within(guide).getByText("0 of 3 done")).toBeTruthy();
    // One line with the next step; the others unfold.
    expect(within(guide).getByText(/Next: set a token limit/)).toBeTruthy();
    expect(within(guide).queryByText(/^2 to fix/)).toBeNull();
    fireEvent.click(within(guide).getByRole("button", { name: "All steps" }));
    expect(within(guide).getByText(/^2 to fix/)).toBeTruthy();
    fireEvent.click(within(guide).getByRole("button", { name: "Show the setting" }));
    const snippet = await screen.findByText(/^budgets:/);
    await waitFor(() => expect(document.activeElement?.contains(snippet)).toBe(true));
    fireEvent.click(within(guide).getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("region", { name: "Getting started" })).toBeNull();
    expect(localStorage.getItem("daedalyze.guide")).toBe("off");
    act(() => useUi.getState().setGuide(true));
    expect(screen.getByRole("region", { name: "Getting started" })).toBeTruthy();
  });

  it("ticks a step by the data, and has nothing to say before the import", async () => {
    const list = recorded<ContextListResult>("context/list");
    if (list.contexts[0]) list.contexts[0].threshold = { warn: 1000 };
    const { unmount } = renderWith(
      <ContextScreen />,
      fakeTransport({ "context/list": () => list }),
    );
    const guide = await screen.findByRole("region", { name: "Getting started" });
    expect(within(guide).getByText("1 of 3 done")).toBeTruthy();
    expect(within(guide).queryByRole("button", { name: "Show the setting" })).toBeNull();
    unmount();
    renderWith(
      <ContextScreen />,
      fakeTransport({ "sessions/list": () => ({ total: 0, sessions: [] }) }),
    );
    expect(await screen.findByRole("heading", { level: 1, name: "Main agent" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Getting started" })).toBeNull();
  });

  it("claims no dead weight check when the logs can show nothing", async () => {
    const report = recorded<ContextResult>("context/get", MAIN);
    for (const line of report.report.lines) delete line.usage;
    renderWith(<ContextScreen />, fakeTransport({ "context/get": () => report }));
    expect(await screen.findByText(/the logs cannot show the use of these items/)).toBeTruthy();
    expect(screen.queryByText(/none: every item/)).toBeNull();
  });

  it("shows files that are read only when a link is followed, apart from the total", async () => {
    const report = recorded<ContextResult>("context/get", MAIN);
    const [line] = report.report.lines;
    if (!line) throw new Error("no line");
    report.report.linked = [
      { ...line, nodeId: "team:x", name: "style", tokens: 1200, reason: "linked from CLAUDE.md" },
    ];
    renderWith(<ContextScreen />, fakeTransport({ "context/get": () => report }));
    const shelf = await screen.findByRole("region", { name: /Read when a link is followed/ });
    expect(shelf.textContent).toContain("linked from CLAUDE.md");
    expect(shelf.textContent).toContain("not counted at start");
  });

  it("says that personal settings are not counted, and counts them on request", async () => {
    const init = recorded<InitializeResult>("initialize");
    let user = false;
    const transport: FakeTransport = fakeTransport({
      initialize: () => ({ ...init, layers: user ? [...init.layers, "user"] : init.layers }),
      "workspace/layers": (params) => {
        user = (params as { user: boolean }).user;
        // The server says so once it has read the files again.
        queueMicrotask(() => transport.notify("workspace/changed", { reason: "reload" }));
        return init;
      },
    });
    renderWith(<App />, transport);
    expect(await screen.findByText(/^This repository only/)).toBeTruthy();
    const note = document.querySelector(".dz-layernote") as HTMLElement;
    fireEvent.click(within(note).getByRole("button", { name: "Count personal settings" }));
    await waitFor(() => expect(screen.queryByText(/^This repository only/)).toBeNull());
    expect(transport.requests).toContainEqual({
      method: "workspace/layers",
      params: { user: true },
    });
  });

  it("starts a repository without a harness with an example", async () => {
    const init = recorded<InitializeResult>("initialize");
    renderWith(<ContextScreen />, fakeTransport({ initialize: () => ({ ...init, vendors: [] }) }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "No agent setup here yet" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(screen.queryByText(/Nothing needs your attention/)).toBeNull();
  });

  it("suggests a limit with a snippet to copy when none is set", async () => {
    renderWith(<ContextScreen />);
    const set = await screen.findByRole("button", { name: "Set one" });
    expect(screen.getByRole("button", { name: "token limit" })).toBeTruthy();
    expect(set.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(set);
    expect(set.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getByText(
        (_, el) => el?.tagName === "PRE" && el.textContent === thresholdSnippet(null, 195),
      ),
    ).toBeTruthy();
  });

  it("draws the limits and says when the total is over one", async () => {
    const report = recorded<ContextResult>("context/get", MAIN);
    report.report.threshold = { warn: 150, fail: 180 };
    renderWith(<ContextScreen />, fakeTransport({ "context/get": () => report }));
    expect(await screen.findByText(/over the fail limit/)).toBeTruthy();
    // The tick on the bar and the line under it.
    expect(screen.getAllByText("warn 150")).toHaveLength(2);
    expect(screen.getAllByText("fail 180")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Set one" })).toBeNull();
  });

  it("marks dead weight on the card, the tile and the rail", async () => {
    renderWith(<ContextScreen />, withDeadSkill());
    const card = within(await items()).getByRole("button", { name: /^Skill security-checklist/ });
    expect(card.getAttribute("aria-label")).toContain("dead weight");
    expect(within(card).getByText("Dead weight · 0 / 2 sessions")).toBeTruthy();
    expect(screen.getByText(/1 item never used/)).toBeTruthy();
    const rail = screen.getByRole("navigation", { name: "Agents" });
    expect(within(rail).getByText("25 dead")).toBeTruthy();
    expect(screen.getByText("Dead weight (never used)")).toBeTruthy();
  });

  it("does not call dead weight of unknown size 0 tokens", async () => {
    const report = recorded<ContextResult>("context/get", MAIN);
    const unknown = report.report.lines.find((l) => l.tokens === null);
    if (!unknown) throw new Error("the recorded report has no line of unknown size");
    unknown.usage = { uses: 0, sessions: 0, observable: true };
    const list = recorded<ContextListResult>("context/list");
    const main = list.contexts[0];
    if (main) main.deadWeight = { tokens: 0, items: 1 };
    renderWith(
      <ContextScreen />,
      fakeTransport({
        "context/get": (p) =>
          (p as { agent: string | null }).agent === null
            ? report
            : recorded("context/get", p as Record<string, unknown>),
        "context/list": () => list,
      }),
    );
    await screen.findByRole("heading", { level: 1, name: "Main agent" });
    const tile = screen
      .getAllByText("Dead weight")
      .find((el) => el.closest(".dz-tile"))
      ?.closest(".dz-tile") as HTMLElement;
    expect(within(tile).getByText("?")).toBeTruthy();
    expect(within(tile).getByText(/1 item never used, 1 of unknown size/)).toBeTruthy();
  });

  it("switches items off in the list and shows what a start would save", async () => {
    renderWith(<ContextScreen />, withDeadSkill());
    await items();
    fireEvent.click(screen.getByRole("radio", { name: "What-if" }));
    const list = screen.getByRole("list", { name: "Items by tokens at start" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    // The unknown size cannot be switched off: there is no saving to show.
    const tracker = within(list).getByRole("button", { name: /^tracker: loaded/ });
    expect((tracker as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /Switch off all dead weight \(−25 tok\)/ }));
    expect(useLoadout.getState().off.has(SKILL)).toBe(true);
    expect(screen.getByText("−25 tok per start · ≈50 over the last 2 sessions")).toBeTruthy();
    expect(within(hero()).getByText("170")).toBeTruthy();
    expect(screen.getByRole("status", { name: "What-if" }).textContent).toContain("1 item off");
    const skill = within(list).getByRole("button", { name: /^security-checklist: off/ });
    expect(skill.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(skill);
    expect(useLoadout.getState().off.size).toBe(0);
    expect(within(hero()).getByText("195")).toBeTruthy();
    expect(screen.queryByRole("status", { name: "What-if" })).toBeNull();
  });

  it("shows the items as a treemap whose tiles open the item", async () => {
    renderWith(<ContextScreen />);
    await items();
    fireEvent.click(screen.getByRole("radio", { name: "Treemap" }));
    const map = screen.getByRole("group", { name: "Items by tokens at start, as areas" });
    const tile = within(map).getByRole("button", { name: /^CLAUDE\.md, 152 tokens, 78%/ });
    fireEvent.click(tile);
    expect(useUi.getState().nodeId).toBe("claude-code:instruction:project:CLAUDE.md");
  });

  it("compares the items with the first model call of the latest sessions", async () => {
    const transport = fakeTransport();
    renderWith(<ContextScreen />, transport);
    await items();
    fireEvent.click(screen.getByRole("radio", { name: "vs first call" }));
    expect(await screen.findByText(/median of 2 sessions, range 4–910/)).toBeTruthy();
    expect(screen.getByText("≈457")).toBeTruthy();
    expect(screen.getByText("≈262")).toBeTruthy();
    expect(screen.getByText("Vendor base + first prompt")).toBeTruthy();
    // S2's first call (4 tok) is below the items: a check, with a link to that call.
    const s2 = screen.getByRole("button", { name: "S2: 4" });
    fireEvent.click(s2);
    expect(useUi.getState().session).toEqual({ vendor: "claude-code", sessionId: "S2" });
    expect(useUi.getState().event).toBe(2);
    const gets = transport.requests.filter((r) => r.method === "sessions/get");
    expect(gets.map((g) => (g.params as { sessionId: string }).sessionId).sort()).toEqual([
      "S1",
      "S2",
    ]);
  });

  it("switches agent from the rail and with ] and keeps the view", async () => {
    const transport = fakeTransport();
    renderWith(<ContextScreen />, transport);
    await items();
    fireEvent.click(screen.getByRole("radio", { name: "What-if" }));
    const rail = screen.getByRole("navigation", { name: "Agents" });
    fireEvent.click(within(rail).getByRole("button", { name: /^code-reviewer, Claude Code/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "code-reviewer" })).toBeTruthy();
    expect(screen.getByText("Claude Code · subagent")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Items by tokens at start" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "]" });
    expect(await screen.findByRole("heading", { level: 1, name: "Main agent" })).toBeTruthy();
    expect(useUi.getState().context).toEqual({ vendor: "codex", agent: null });
    expect(contextGets(transport)).toContainEqual({ vendor: "codex", agent: null });
  });

  it("shows growth in the vendor's sessions and the shelves", async () => {
    renderWith(<ContextScreen />);
    const growth = await screen.findByRole("table");
    const rows = within(growth).getAllByRole("row");
    // Header + the two Claude Code sessions (the Codex one is left out).
    expect(rows).toHaveLength(3);
    expect(within(rows[1] as HTMLElement).getByText("1,005")).toBeTruthy();
    expect(within(growth).queryByText(/Codex/)).toBeNull();

    const bench = screen.getByRole("region", { name: "Not loaded at start" });
    expect(within(bench).getByText("release-notes")).toBeTruthy();
    const hooks = screen.getByRole("region", { name: "Hooks" });
    expect(within(hooks).getByText("PreToolUse · Bash")).toBeTruthy();
    const ghosts = screen.getByRole("region", { name: "Used, not in config" });
    fireEvent.click(
      within(ghosts).getByRole("button", { name: /^skill deploy-prod, not in config/ }),
    );
    expect(useUi.getState().route).toBe("session");
    expect(useUi.getState().session).toEqual({ vendor: "claude-code", sessionId: "S1" });
  });

  it("opens the not-found page for an agent the data lacks", async () => {
    useUi.getState().showContext({ vendor: "codex", agent: "ghost" });
    renderWith(<ContextScreen />);
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "This agent is not in the current data",
      }),
    ).toBeTruthy();
    expect(screen.getByText("codex/ghost")).toBeTruthy();
    // The way out leads to a real agent, not back to the stale one.
    fireEvent.click(screen.getByRole("button", { name: "Open Main agent (Claude Code)" }));
    expect(useUi.getState().context).toEqual({ vendor: "claude-code", agent: null });
    expect(await screen.findByRole("heading", { level: 1, name: "Main agent" })).toBeTruthy();
  });

  it("opens the not-found page when the server no longer knows the agent", async () => {
    useUi.getState().showContext({ vendor: "claude-code", agent: "code-reviewer" });
    renderWith(
      <ContextScreen />,
      fakeTransport({
        "context/get": () => {
          throw new RpcError(-32002, "unknown agent");
        },
      }),
    );
    expect(await screen.findByText("This agent is not in the current data")).toBeTruthy();
    expect(screen.getByText("claude-code/code-reviewer")).toBeTruthy();
  });

  it("says what to do when the harness has no agent", async () => {
    renderWith(
      <ContextScreen />,
      fakeTransport({ "context/list": () => ({ counter: null, contexts: [] }) }),
    );
    expect(await screen.findByText("No agent found")).toBeTruthy();
  });
});

describe("Context model", () => {
  it("suggests limits 25 % and 50 % above the size, rounded up to 500", () => {
    expect(suggestedThreshold(195)).toEqual({ warn: 500, fail: 1000 });
    expect(suggestedThreshold(10_000)).toEqual({ warn: 12_500, fail: 15_000 });
    expect(thresholdSnippet("code reviewer", 195)).toBe(
      'budgets:\n  per_agent:\n    "code reviewer":\n      always_loaded_tokens: { warn: 500, fail: 1000 }',
    );
  });

  it("sorts lines largest first with unknown sizes last", () => {
    const lines = sortLines([
      { name: "b", tokens: null },
      { name: "a", tokens: 5 },
      { name: "c", tokens: 50 },
    ]);
    expect(lines.map((l) => l.name)).toEqual(["c", "a", "b"]);
  });

  it("words the use of a line", () => {
    const line = recorded<ContextResult>("context/get", MAIN).report.lines[0];
    if (!line) throw new Error("no line");
    expect(usageText({ ...line, usage: undefined }, 0, "agent").text).toBe(
      "Usage unknown: import sessions",
    );
    expect(usageText({ ...line, usage: undefined }, 0, "agent", false).text).toBe("Usage unknown");
    expect(
      usageText({ ...line, usage: { uses: 0, sessions: 0, observable: true } }, 3, "hook").text,
    ).toBe("Never fired · 0 / 3 sessions");
    expect(
      usageText(
        { ...line, usage: { uses: 4, sessions: 2, observable: true, partial: true } },
        3,
        "agent",
      ).text,
    ).toBe("Used ≥4× · 2/3 sessions");
  });

  it("finds the first model call of an agent and the median of several", () => {
    const s1 = recorded<SessionDetail>("sessions/get", { vendor: "claude-code", sessionId: "S1" });
    expect(firstCallOf(s1, null)?.context).toBe(910);
    expect(firstCallOf(s1, "code-reviewer")).toMatchObject({ context: 2003, index: 36 });
    expect(firstCallOf(s1, "nobody")).toBeUndefined();
    const stats = firstCallStats([
      { context: 4, index: 2, sessionId: "S2", startedAt: null },
      { context: 910, index: 3, sessionId: "S1", startedAt: null },
      { context: 100, index: 1, sessionId: "S0", startedAt: null },
    ]);
    expect(stats).toMatchObject({ median: 100, min: 4, max: 910, n: 3 });
    expect(stats?.latest.sessionId).toBe("S2");
  });

  it("lays out a treemap that fills the box", () => {
    const rects = squarify(
      [60, 30, 10].map((value) => ({ value, item: value })),
      1000,
      360,
    );
    expect(rects).toHaveLength(3);
    const area = rects.reduce((s, r) => s + r.w * r.h, 0);
    expect(area).toBeCloseTo(360_000);
    expect((rects[0]?.w ?? 0) * (rects[0]?.h ?? 0)).toBeCloseTo(216_000);
  });
});
