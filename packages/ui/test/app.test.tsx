// @vitest-environment happy-dom
import type {
  ContextListResult,
  ContextResult,
  Finding,
  FindingsResult,
  InitializeResult,
  Method,
  UsageMapResult,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { ErrorView, SourceLink } from "../src/components.tsx";
import { DEAD_NODE, DEAD_THRESHOLD, type DemoMode, demoAnswer } from "../src/demoData.ts";
import { syncBrowserHistory } from "../src/history.ts";
import { formatPlace, formatPlaceQuery, parsePlace } from "../src/location.ts";
import { FixQueue } from "../src/shell/FixQueue.tsx";
import { matchEntries, type PaletteEntry } from "../src/shell/Palette.tsx";
import { buildQueue, countToFix, rowConcerns, sortQueue } from "../src/shell/queueModel.ts";
import { DISMISSED_KEY, dismissalKey, useQueueState } from "../src/shell/queueState.ts";
import { applyFocus, type Place, useUi } from "../src/store.ts";
import { RpcError } from "../src/transport.ts";
import { fakeTransport, openSettings, recorded, renderWith, resetUi } from "./fake.tsx";

beforeEach(() => {
  localStorage.clear();
  useQueueState.setState({
    dismissed: new Set(),
    last: undefined,
    scope: "all",
    order: "tiers",
    notes: false,
  });
});

afterEach(() => {
  cleanup();
  resetUi();
  useUi.getState().setTheme("ide");
});

const nav = (name: string) => screen.getByRole("link", { name });

describe("App shell", () => {
  it("shows the repository and the four groups of screens with their counts", async () => {
    renderWith(<App />);
    expect(await screen.findByText("/w/basic")).toBeTruthy();
    const groups = within(screen.getByRole("navigation", { name: "Screens" }));
    expect(groups.getAllByRole("link").map((a) => a.title)).toEqual([
      "Context (Alt+1)",
      "Structure (Alt+2)",
      "Sessions (Alt+3)",
      "Tests (Alt+6)",
    ]);
    // Context is one screen: no row under the bar.
    expect(screen.queryByRole("navigation", { name: /: screens$/ })).toBeNull();
    const describedBy = (el: HTMLElement) =>
      document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent;
    await waitFor(() => expect(describedBy(nav("Context"))).toBe("Fix queue: 2 warnings"));
    await waitFor(() => expect(describedBy(nav("Sessions"))).toBe("3 sessions imported"));
    expect(nav("Structure").getAttribute("aria-describedby")).toBeNull();
    expect(nav("Context").getAttribute("aria-current")).toBe("page");
    expect(screen.getAllByText("≈ est").length).toBeGreaterThan(0);
  });

  it("shows the screens of a group under the bar, and marks both", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    fireEvent.click(nav("Structure"));
    const row = screen.getByRole("navigation", { name: "Structure: screens" });
    expect(
      within(row)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["Graph", "Usage map", "Vendors"]);
    fireEvent.click(within(row).getByRole("link", { name: "Usage map" }));
    expect(useUi.getState().route).toBe("map");
    expect(nav("Usage map").getAttribute("aria-current")).toBe("page");
    expect(nav("Structure").getAttribute("aria-current")).toBe("true");
    // The page of a session is under Sessions, without the row.
    act(() => useUi.getState().showSession({ vendor: "codex", sessionId: "x" }));
    expect(nav("Sessions").getAttribute("aria-current")).toBe("true");
    expect(screen.queryByRole("navigation", { name: /: screens$/ })).toBeNull();
  });

  it("leaves Vendors out where there is one, unless it is open", async () => {
    const init = recorded<InitializeResult>("initialize");
    init.vendors = init.vendors.filter((v) => v.adapter === "codex");
    renderWith(<App />, fakeTransport({ initialize: () => init }));
    await screen.findByText("/w/basic");
    fireEvent.click(nav("Structure"));
    expect(screen.queryByRole("link", { name: "Vendors" })).toBeNull();
    act(() => useUi.getState().showScreen("vendors"));
    expect(nav("Vendors").getAttribute("aria-current")).toBe("page");
  });

  it("marks Sessions while one runs", async () => {
    const running = { vendor: "codex", sessionId: "x", status: "busy", via: "log", started: true };
    renderWith(
      <App />,
      fakeTransport({
        "live/list": () => ({ cursor: "1", sessions: [running], vendors: ["codex"] }),
      }),
    );
    await screen.findByText("/w/basic");
    const describedBy = () =>
      document.getElementById(nav("Sessions").getAttribute("aria-describedby") ?? "")?.textContent;
    await waitFor(() => expect(describedBy()).toBe("3 sessions imported, 1 session running now"));
    expect(nav("Sessions").querySelector(".dz-livedot")).toBeTruthy();
  });

  it("moves between screens with the nav, Alt+1…9, Back and Alt+Left", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    fireEvent.click(nav("Sessions"));
    expect(useUi.getState().route).toBe("sessions");
    expect(nav("Sessions").getAttribute("aria-current")).toBe("page");
    act(() => {
      fireEvent.keyDown(window, { key: "5", code: "Digit5", altKey: true });
    });
    expect(useUi.getState().route).toBe("map");
    act(() => {
      fireEvent.keyDown(window, { key: "7", code: "Digit7", altKey: true });
    });
    expect(useUi.getState().route).toBe("rules");
    act(() => {
      fireEvent.keyDown(window, { key: "5", code: "Digit5", altKey: true });
    });
    act(() => useUi.getState().showNode("claude-code:agent:project:code-reviewer"));
    // A component is under no nav entry.
    expect(screen.queryByRole("link", { current: "page" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Usage map" }));
    expect(useUi.getState().route).toBe("map");
    fireEvent.keyDown(window, { key: "ArrowLeft", code: "ArrowLeft", altKey: true });
    expect(useUi.getState().route).toBe("rules");
  });

  it("keeps the agent of Context across screens", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    act(() => useUi.getState().showContext({ vendor: "codex", agent: "reviewer" }));
    act(() => useUi.getState().showScreen("vendors"));
    expect(nav("Context").getAttribute("href")).toBe("#/context/codex/reviewer");
    fireEvent.click(nav("Context"));
    expect(useUi.getState()).toMatchObject({
      route: "context",
      context: { vendor: "codex", agent: "reviewer" },
    });
  });

  it("refetches after the server reports a change", async () => {
    const transport = fakeTransport();
    renderWith(<App />, transport);
    await screen.findByText("/w/basic");
    const before = transport.requests.filter((r) => r.method === "initialize").length;
    transport.notify("workspace/changed", { reason: "reload" });
    await waitFor(() =>
      expect(transport.requests.filter((r) => r.method === "initialize").length).toBeGreaterThan(
        before,
      ),
    );
  });

  it("imports logs from the top bar and reports progress and the result", async () => {
    let finish: (value: unknown) => void = () => {};
    const transport = fakeTransport({
      "trace/import": () => new Promise((resolve) => (finish = resolve)),
    });
    renderWith(<App />, transport);
    fireEvent.click(await screen.findByRole("button", { name: "Import sessions" }));
    await waitFor(() =>
      expect(transport.requests.some((r) => r.method === "trace/import")).toBe(true),
    );
    const status = () => screen.getAllByRole("status").find((s) => s.textContent) as HTMLElement;
    expect(screen.getByRole("button", { name: "Importing…" })).toHaveProperty("disabled", true);
    act(() => transport.notify("trace/progress", { vendor: "claude-code", done: 2, total: 5 }));
    expect(status().textContent).toBe("Importing claude-code logs… 2 / 5");
    await act(async () =>
      finish({ imported: 3, unchanged: 1, failed: [{ session: "x.jsonl", error: "bad line" }] }),
    );
    await waitFor(() =>
      expect(status().textContent).toContain("Imported 3 sessions · 1 unchanged"),
    );
    expect(within(status()).getByText(/1 session failed/)).toBeTruthy();
    expect(within(status()).getByText(/bad line/)).toBeTruthy();
  });

  it("names the IDE theme after the editor in VS Code and links to the setting that keeps it", async () => {
    renderWith(<App />, { ...fakeTransport(), host: "vscode" });
    await openSettings();
    expect(screen.getByRole("menuitemradio", { name: "Follow editor" })).toBeTruthy();
    const keep = screen.getByRole("menuitem", { name: /Keep it in settings/ });
    expect(keep.getAttribute("href")).toBe(
      "command:workbench.action.openSettings?%5B%22daedalyze.theme%22%5D",
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Daedalyze" }));
    expect(useUi.getState().theme).toBe("daedalyze");
  });

  it("asks the JetBrains plugin to open its settings", async () => {
    let opened = 0;
    renderWith(<App />, {
      ...fakeTransport(),
      host: "jetbrains",
      openSettings: () => opened++,
    });
    await openSettings();
    expect(screen.getByRole("menuitemradio", { name: "Follow editor" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /Keep it in settings/ }));
    expect(opened).toBe(1);
  });

  it("opens First run at start when no session is imported, unless a place was chosen", async () => {
    const empty = { "sessions/list": () => ({ total: 0, sessions: [] }) };
    renderWith(<App />, fakeTransport(empty));
    await waitFor(() => expect(useUi.getState().route).toBe("firstrun"));
    cleanup();
    resetUi();
    useUi.getState().restore({ route: "vendors" });
    renderWith(<App />, fakeTransport(empty));
    await screen.findByText("/w/basic");
    await new Promise((r) => setTimeout(r, 20));
    expect(useUi.getState().route).toBe("vendors");
  });
});

describe("command palette", () => {
  it("opens with Ctrl+K and /, finds a component and opens its page", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    act(() => {
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    });
    const field = await screen.findByRole("combobox", { name: /Find a component/ });
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.change(field, { target: { value: "security checklist codex" } });
    const option = await screen.findByRole("option", { name: /security-checklist.*Codex/ });
    expect(option.getAttribute("aria-selected")).toBe("true");
    expect(field.getAttribute("aria-activedescendant")).toBe(option.id);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(useUi.getState()).toMatchObject({
      route: "item",
      nodeId: "codex:skill:project:security-checklist",
      palette: { open: false },
    });
    act(() => {
      fireEvent.keyDown(document.body, { key: "/" });
    });
    expect(useUi.getState().palette.open).toBe(true);
  });

  it("lists sessions by vendor, start and model, and runs actions", async () => {
    const transport = fakeTransport({ "workspace/reload": () => recorded("initialize") });
    renderWith(<App />, transport);
    await screen.findByText("/w/basic");
    act(() => useUi.getState().openPalette("codex gpt"));
    const session = await screen.findByRole("option", { name: /Codex · Dec 2.*gpt-5\.1-codex/ });
    expect(session).toBeTruthy();
    const field = screen.getByRole("combobox");
    fireEvent.change(field, { target: { value: "reload" } });
    fireEvent.click(await screen.findByRole("option", { name: /Reload the harness files/ }));
    await waitFor(() =>
      expect(transport.requests.some((r) => r.method === "workspace/reload")).toBe(true),
    );
  });

  it("matches every word and puts title hits first", () => {
    const entry = (title: string, sub?: string): PaletteEntry => ({
      id: title,
      group: "Components",
      title,
      sub,
      icon: "skill",
      run: () => {},
    });
    const entries = [
      entry("deploy notes", "skill"),
      entry("security", "skill deploy"),
      entry("deploy"),
    ];
    expect(matchEntries(entries, "deploy").map((e) => e.title)).toEqual([
      "deploy notes",
      "deploy",
      "security",
    ]);
    expect(matchEntries(entries, "deploy skill").map((e) => e.title)).toEqual([
      "deploy notes",
      "security",
    ]);
  });
});

describe("fix queue", () => {
  const findings = () => recorded<{ findings: Finding[] }>("findings/list").findings;

  it("ranks never-used items of unknown size as a token cost, after the known ones", () => {
    const unknown: Finding = {
      code: "trace/never-used",
      level: "warn",
      source: "trace",
      message:
        "mcpServer github was not used in any of 8 sessions, but is in context at every start",
      nodeId: "claude-code:mcpServer:project:github",
    };
    const known: Finding = {
      ...unknown,
      message: "rule x is also written in CLAUDE.md",
      code: "context/duplicate-rule",
      nodeId: "claude-code:rule:project:x",
      impact: { tokens: 22, per: "session" },
    } as Finding;
    const rows = buildQueue([unknown, known]).filter((r) => r.tier === "tokens");
    expect(rows.map((r) => r.impact)).toEqual(["−22 tok", "? tok"]);
    expect(rows[1]?.reason).toMatch(/size unknown/);
  });

  it("groups the same ghost of two vendors and ranks rows by impact inside the tiers", () => {
    const rows = buildQueue(findings());
    const ghost = rows.filter((r) => r.title === "Not in config: skill deploy-prod");
    expect(ghost).toHaveLength(1);
    expect(ghost[0]?.sessions).toHaveLength(2);
    expect(ghost[0]?.vendors.sort()).toEqual(["claude-code", "codex"]);
    // One sentence for the merged row, from both findings, in plain English.
    expect(ghost[0]?.detail).toMatch(
      /^Used in 2 sessions \((Codex, Claude Code|Claude Code, Codex)\) but not in your config\.$/,
    );
    const single = rows.find((r) => r.title.startsWith("Not in config: hook"));
    expect(single?.detail).toBe("Used in 1 session (Claude Code) but not in your config.");
    expect(rows.every((r) => !r.detail.includes("(s)"))).toBe(true);
    expect(rows.map((r) => r.tier)).toEqual(
      [...rows.map((r) => r.tier)].sort(
        (a, b) =>
          ["tokens", "broken", "drift", "notes"].indexOf(a) -
          ["tokens", "broken", "drift", "notes"].indexOf(b),
      ),
    );
    const costly: Finding[] = [
      {
        source: "trace",
        code: "trace/never-used",
        level: "warn",
        message: "skill a was never used",
        nodeId: "claude-code:skill:project:a",
        impact: { tokens: 100, per: "session", sessions: 30 },
      },
      {
        source: "trace",
        code: "trace/never-used",
        level: "warn",
        message: "skill b was never used",
        nodeId: "claude-code:skill:project:b",
        impact: { tokens: 2000, per: "session", sessions: 4 },
      },
    ];
    const ranked = buildQueue([...findings(), ...costly]);
    expect(ranked.slice(0, 2).map((r) => r.nodeId)).toEqual([
      "claude-code:skill:project:b",
      "claude-code:skill:project:a",
    ]);
    expect(ranked[0]).toMatchObject({
      tier: "tokens",
      impact: "−2,000 tok",
      reason: "2,000 tok × 4 starts = 8,000",
      origin: "est",
    });
    expect(sortQueue(ranked, "severity")[0]?.level).toBe("warn");
  });

  it("puts what needs no fix after what does, whatever it is about", () => {
    const at = (level: "warn" | "info", name: string): Finding => ({
      source: "trace",
      code: "trace/never-used",
      level,
      message: `skill ${name} was never used`,
      nodeId: `claude-code:skill:project:${name}`,
      impact: { tokens: level === "info" ? 2000 : 10, per: "session", sessions: 4 },
    });
    const rows = buildQueue([at("info", "big"), at("warn", "small")]);
    expect(rows.map((r) => r.tier)).toEqual(["tokens", "notes"]);
    // The note keeps the figure of what it is about.
    expect(rows[1]).toMatchObject({ topic: "tokens", impact: "−2,000 tok" });
    expect(countToFix(rows)).toEqual({ toFix: 1, notes: 1 });
  });

  it("shows the copies of one duplicated rule as one row", () => {
    const ids = ["a", "b", "c"].map((n) => `claude-code:rule:project:${n}`);
    const copy = (id: string): Finding => ({
      source: "lint",
      code: "context/duplicate-rule",
      level: "info",
      message: `rule ${id} is written in 3 files`,
      nodeId: id,
      related: ids.filter((other) => other !== id),
      location: { file: `${id.at(-1)}.md`, range: [1, 1] },
    });
    const rows = buildQueue(ids.map(copy));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.findings).toHaveLength(3);
  });

  it("keeps a dismissal when only the counts of its message change", () => {
    const never = (sessions: string, name = "deploy-2") =>
      dismissalKey(
        buildQueue([
          {
            source: "trace",
            code: "trace/never-used",
            level: "info",
            message: `skill ${name} was not used in any of ${sessions}`,
            nodeId: `claude-code:skill:project:${name}`,
            location: { file: `.claude/skills/${name}/SKILL.md`, range: [1, 9] },
          },
        ])[0]?.id ?? "",
      );
    expect(never("24 sessions")).toBe(never("1,025 sessions"));
    expect(never("1 session")).toBe(never("2 sessions"));
    expect(never("24 sessions")).not.toBe(never("24 sessions", "deploy-3"));
    // Kept from before the counts were left out: the same key again.
    const key = never("24 sessions");
    expect(dismissalKey(key)).toBe(key);
    expect(key).toContain("deploy-2/SKILL.md:1|");
  });

  it("filters rows by agent", () => {
    const rows = buildQueue(findings());
    const main = { vendor: "claude-code", agent: null };
    const reviewer = { vendor: "codex", agent: "reviewer" };
    const drift = rows.find((r) => r.nodeId === "claude-code:instruction:project:CLAUDE.md");
    if (!drift) throw new Error("no drift row");
    expect(rowConcerns(drift, main)).toBe(true);
    expect(rowConcerns(drift, reviewer)).toBe(false);
    const ghost = rows.find((r) => r.title === "Not in config: skill deploy-prod");
    if (!ghost) throw new Error("no ghost row");
    expect(rowConcerns(ghost, { vendor: "codex", agent: null })).toBe(true);
    expect(rowConcerns(ghost, reviewer)).toBe(false);
  });

  it("moves with J/K, inspects with C, opens with O and dismisses with D", async () => {
    const transport = fakeTransport();
    renderWith(<FixQueue agent={{ vendor: "claude-code", agent: null }} />, transport);
    const tiers = await screen.findAllByRole("heading", { level: 3 });
    expect(tiers.map((h) => h.textContent)).toEqual(["Broken or not in config", "Drift", "Notes"]);
    const rows = () => screen.getAllByRole("article");
    const first = rows()[0] as HTMLElement;
    expect(first.tabIndex).toBe(0);
    expect(within(first).getByText("Not in config: instruction src/api/CLAUDE.md")).toBeTruthy();
    first.focus();
    fireEvent.keyDown(first, { key: "j" });
    await waitFor(() => expect(document.activeElement).toBe(rows()[1]));
    // The drift row of CLAUDE.md has a file: O opens it.
    const drift = rows().find((r) => r.textContent?.includes("Diverged: CLAUDE.md")) as HTMLElement;
    drift.focus();
    fireEvent.focus(drift);
    fireEvent.keyDown(drift, { key: "o" });
    expect(transport.opened).toEqual([{ file: "CLAUDE.md", line: 1 }]);
    const at = rows().indexOf(drift);
    const after = (rows()[at + 1] ?? rows()[at - 1]) as HTMLElement;
    fireEvent.keyDown(drift, { key: "d" });
    await waitFor(() => expect(screen.queryByText("Diverged: CLAUDE.md")).toBeNull());
    // The focus goes on to the next row (or the one before the last), so J/K/O/C/D keep working.
    await waitFor(() => expect(document.activeElement).toBe(after));
    expect(JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]")).toHaveLength(1);
    expect(screen.getByText("1 dismissed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo (U)" }));
    expect(await screen.findByText("Diverged: CLAUDE.md")).toBeTruthy();
    const again = rows().find((r) => r.textContent?.includes("Diverged: CLAUDE.md")) as HTMLElement;
    fireEvent.focus(again);
    fireEvent.keyDown(again, { key: "c" });
    expect(useUi.getState()).toMatchObject({
      route: "item",
      nodeId: "claude-code:instruction:project:CLAUDE.md",
    });
  });

  it("folds the notes until asked for, or until a statement leads to one", async () => {
    renderWith(<FixQueue />);
    const show = await screen.findByRole("button", { name: "Show the notes" });
    expect(screen.queryByText("Not in config: skill deploy-prod")).toBeNull();
    fireEvent.click(show);
    expect(await screen.findByText("Not in config: skill deploy-prod")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide the notes" }));
    expect(screen.queryByText("Not in config: skill deploy-prod")).toBeNull();
    act(() =>
      useQueueState.setState({ wanted: { codes: ["trace/unknown-component"], level: "info" } }),
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain("Not in config: hook PostToolUse"),
    );
  });

  it("shows the notes at once when there is nothing else", async () => {
    const all = recorded<FindingsResult>("findings/list");
    const findings = all.findings.filter((f) => f.level === "info");
    renderWith(<FixQueue />, fakeTransport({ "findings/list": () => ({ ...all, findings }) }));
    expect(await screen.findByText("Not in config: skill deploy-prod")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /the notes$/ })).toBeNull();
  });

  it("filters by the agent", async () => {
    renderWith(<FixQueue agent={{ vendor: "codex", agent: "reviewer" }} />);
    const reviewer = await screen.findByRole("button", { name: /^reviewer \d+$/ });
    await waitFor(() => expect(reviewer.textContent).toBe("reviewer 0"));
    expect(screen.getByRole("button", { name: "Whole harness 2" })).toBeTruthy();
    expect(screen.getByText(/^2 to fix · \d+ notes$/)).toBeTruthy();
    fireEvent.click(reviewer);
    expect(await screen.findByText("Nothing in this filter")).toBeTruthy();
  });
});

describe("focus and counts", () => {
  it("counts the same queue rows in the nav badge, the filters and the bar, dismissals out", async () => {
    renderWith(
      <>
        <App />
        <FixQueue />
      </>,
    );
    const describedBy = (el: HTMLElement) =>
      document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent;
    await waitFor(() => expect(describedBy(nav("Context"))).toBe("Fix queue: 2 warnings"));
    const whole = await screen.findAllByRole("button", { name: "Whole harness 2" });
    expect(whole.length).toBeGreaterThan(0);
    act(() =>
      useQueueState
        .getState()
        .dismiss(
          buildQueue(recorded<{ findings: Finding[] }>("findings/list").findings)[0]?.id ?? "",
        ),
    );
    await waitFor(() => expect(describedBy(nav("Context"))).toBe("Fix queue: 1 warning"));
  });

  it("moves the focus to the heading of the new screen, not on the first render", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    expect(document.activeElement?.tagName).not.toBe("H1");
    const link = nav("Structure");
    link.focus();
    fireEvent.click(link);
    await waitFor(() => {
      const active = document.activeElement as HTMLElement;
      expect(active.tagName).toBe("H1");
      expect(document.getElementById("dz-main")?.contains(active)).toBe(true);
    });
    // A change of the selected event only is not a move.
    const h1 = document.activeElement;
    act(() => useUi.getState().selectEvent(3));
    expect(document.activeElement).toBe(h1);
  });

  it("opens the fix queue from the palette: Context first, then its row takes the focus", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    act(() => useUi.getState().showScreen("vendors"));
    act(() => useUi.getState().openPalette("open the fix queue"));
    fireEvent.click(await screen.findByRole("option", { name: /Open the fix queue/ }));
    await waitFor(() => expect(useUi.getState().route).toBe("context"));
    await waitFor(() => {
      const active = document.activeElement as HTMLElement;
      expect(document.getElementById("dz-fix-queue")?.contains(active)).toBe(true);
    });
    expect(useUi.getState().queueOpen).toBe(false);
  });
});

describe("narrow panel", () => {
  // happy-dom loads no CSS: every control is in the tree; the tests check what they do.
  const toggleOf = (name: RegExp) => screen.findByRole("button", { name });

  it("opens the agent drawer from its bar; Esc, Close and a pick close it", async () => {
    renderWith(<App />);
    const toggle = await toggleOf(/^Switch agent: Main agent, Claude Code \(1 of 4\)$/);
    const rail = document.getElementById("dz-agent-rail") as HTMLElement;
    expect(toggle.getAttribute("aria-controls")).toBe("dz-agent-rail");
    expect(rail.getAttribute("aria-label")).toBe("Agents");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(rail.closest(".dz-frame")?.hasAttribute("data-rail-open")).toBe(true);
    fireEvent.keyDown(rail, { key: "Escape" });
    expect(useUi.getState().railOpen).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    fireEvent.click(within(rail).getByRole("button", { name: "Close the agent list" }));
    expect(useUi.getState().railOpen).toBe(false);

    // One drawer at a time: the fix queue closes the agent drawer and the other way round.
    fireEvent.click(toggle);
    act(() => useUi.getState().setQueueOpen(true));
    expect(useUi.getState().railOpen).toBe(false);
    fireEvent.click(toggle);
    expect(useUi.getState().queueOpen).toBe(false);

    // A pick switches the agent and closes the drawer.
    fireEvent.click(within(rail).getByRole("button", { name: /^reviewer, Codex,/ }));
    expect(useUi.getState().railOpen).toBe(false);
    expect(useUi.getState().context).toEqual({ vendor: "codex", agent: "reviewer" });
    expect(await toggleOf(/^Switch agent: reviewer, Codex \(4 of 4\)$/)).toBeTruthy();
  });

  it("folds the nine screens into one menu named after the current screen", async () => {
    renderWith(<App />);
    const trigger = await screen.findByRole("button", { name: /^Screens: Context/ });
    await waitFor(() =>
      expect(trigger.getAttribute("aria-label")).toBe("Screens: Context, Fix queue: 2 warnings"),
    );
    fireEvent.keyDown(trigger, { key: "Enter" });
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((i) => i.getAttribute("aria-keyshortcuts"))).toEqual([
      "Alt+1",
      "Alt+2",
      "Alt+5",
      "Alt+4",
      "Alt+3",
      "Alt+8",
      "Alt+9",
      "Alt+6",
      "Alt+7",
    ]);
    expect(items[0]?.getAttribute("aria-checked")).toBe("true");
    expect(items[4]?.textContent).toContain("3 sessions imported");
    fireEvent.click(items[4] as HTMLElement);
    expect(useUi.getState().route).toBe("sessions");
    expect(await screen.findByRole("button", { name: /^Screens: Sessions/ })).toBeTruthy();
  });
});

describe("demo modes", () => {
  const lookup = (method: Method, params?: unknown) => recorded(method, params);
  const answer = <T,>(mode: DemoMode, method: Method, params?: unknown) =>
    demoAnswer(mode, method, params, recorded(method, params), lookup) as T;
  const MAIN = { vendor: "claude-code", agent: null };

  it("empty: no sessions, no use, no findings from the logs", () => {
    expect(answer<{ total: number }>("empty", "sessions/list").total).toBe(0);
    const report = answer<ContextResult>("empty", "context/get", MAIN);
    expect(report.sessions).toBe(0);
    expect(report.report.lines.every((l) => l.usage === undefined)).toBe(true);
    const list = answer<ContextListResult>("empty", "context/list");
    expect(list.contexts.every((c) => c.deadWeight === undefined)).toBe(true);
    const findings = answer<FindingsResult>("empty", "findings/list");
    expect(findings.findings.some((f) => f.source === "trace")).toBe(false);
    expect(findings.counts.warn).toBe(findings.findings.filter((f) => f.level === "warn").length);
    const map = answer<UsageMapResult>("empty", "usage/map");
    expect(map.edges.every((e) => e.atStart && e.uses === 0)).toBe(true);
    expect(map.agents.every((a) => a.sessions === 0)).toBe(true);
  });

  it("dead: a sample with dead weight, a crossed budget and findings with impact", () => {
    const report = answer<ContextResult>("dead", "context/get", MAIN);
    expect(report.report.threshold).toEqual(DEAD_THRESHOLD);
    expect(report.report.lines.find((l) => l.nodeId === DEAD_NODE)?.usage).toMatchObject({
      uses: 0,
      observable: true,
    });
    const main = answer<ContextListResult>("dead", "context/list").contexts[0];
    expect(main?.deadWeight).toEqual({ tokens: 25, items: 1 });
    const rows = buildQueue(answer<FindingsResult>("dead", "findings/list").findings);
    expect(rows.slice(0, 2).map((r) => [r.tier, r.impact])).toEqual([
      ["tokens", "−25 tok"],
      ["tokens", "+15 tok"],
    ]);
    const item = answer<UsageMapResult>("dead", "usage/map").items.find(
      (i) => i.nodeId === DEAD_NODE,
    );
    expect(item?.usage).toMatchObject({ uses: 0, sessions: 0, bySession: [] });
  });
});

describe("places", () => {
  it("round-trips the place of each route through the hash and the demo query", () => {
    const places: Place[] = [
      { route: "context" },
      { route: "context", context: { vendor: "codex", agent: "reviewer" } },
      { route: "context", context: { vendor: "codex", agent: null } },
      { route: "item", nodeId: "claude-code:instruction:project:src/api/CLAUDE.md" },
      { route: "item", nodeId: "codex:hook:project:PreToolUse:^Bash$:0.0" },
      { route: "sessions" },
      { route: "session", session: { vendor: "codex", sessionId: "019a" } },
      { route: "session", session: { vendor: "codex", sessionId: "019a" }, event: 12 },
      { route: "vendors" },
      { route: "map" },
      { route: "structure" },
      { route: "live" },
      { route: "live", live: "new" },
      { route: "live", live: "new", since: 1_766_750_400_000 },
      { route: "live", live: { vendor: "claude-code", sessionId: "S1" } },
      { route: "firstrun" },
      { route: "notfound", missing: "item/x" },
    ];
    for (const place of places) {
      expect(parsePlace(`#${formatPlace(place)}`)).toEqual(place);
      expect(parsePlace(`?${formatPlaceQuery(place)}`)).toEqual(place);
    }
  });

  it("opens the links of the four-tab UI and names what is missing", () => {
    expect(parsePlace("#tab=overview")).toEqual({ route: "context" });
    expect(parsePlace("#tab=graph")).toEqual({ route: "structure" });
    expect(parsePlace("#tab=graph&node=n1")).toEqual({ route: "item", nodeId: "n1" });
    expect(parsePlace("#tab=sessions&vendor=codex&session=S1")).toEqual({
      route: "session",
      session: { vendor: "codex", sessionId: "S1" },
    });
    expect(parsePlace("#tab=context&vendor=codex")).toEqual({
      route: "context",
      context: { vendor: "codex", agent: null },
    });
    expect(parsePlace("#/nope")).toEqual({ route: "notfound", missing: "/nope" });
    expect(parsePlace("#/item")).toEqual({ route: "notfound", missing: "/item" });
    expect(parsePlace("?route=nope")).toEqual({ route: "notfound", missing: "nope" });
    expect(parsePlace("")).toBeUndefined();
  });

  it("maps the focus messages of the VS Code shell to routes", () => {
    applyFocus({ tab: "graph" });
    expect(useUi.getState().route).toBe("structure");
    applyFocus({ tab: "overview" });
    expect(useUi.getState().route).toBe("context");
    applyFocus({ route: "vendors" });
    expect(useUi.getState().route).toBe("vendors");
    const session = { vendor: "claude-code", sessionId: "s1" };
    applyFocus({ route: "live", session });
    expect(useUi.getState()).toMatchObject({ route: "live", live: session });
    applyFocus({ session });
    expect(useUi.getState().route).toBe("session");
    applyFocus({ tab: "graph", nodeId: "claude-code:skill:project:security-checklist" });
    expect(useUi.getState()).toMatchObject({
      route: "item",
      nodeId: "claude-code:skill:project:security-checklist",
    });
    applyFocus({ session: { vendor: "codex", sessionId: "S1" } });
    expect(useUi.getState()).toMatchObject({
      route: "session",
      session: { vendor: "codex", sessionId: "S1" },
    });
  });

  it("records a move to another subject, not a change within one", () => {
    const ui = useUi.getState();
    ui.showContext({ vendor: "codex", agent: null });
    ui.showContext({ vendor: "codex", agent: "reviewer" });
    expect(useUi.getState().history).toHaveLength(0);
    ui.showNode("a");
    ui.showNode("b");
    ui.showSession({ vendor: "codex", sessionId: "S1" });
    ui.selectEvent(3);
    expect(useUi.getState().history.map((p) => p.route)).toEqual(["context", "item", "item"]);
    expect(useUi.getState().event).toBe(3);
    ui.back();
    expect(useUi.getState()).toMatchObject({ route: "item", nodeId: "b", event: undefined });
  });
});

/** A browser window with a session history the test steps through by hand, like a user would. */
function fakeWindow(hash: string) {
  const target = new EventTarget();
  const entries: { state: unknown; hash: string }[] = [{ state: null, hash }];
  let index = 0;
  const win = Object.assign(target, {
    entries,
    backs: 0,
    location: {
      get hash() {
        return entries[index]?.hash ?? "";
      },
    },
    history: {
      get state() {
        return entries[index]?.state;
      },
      pushState(state: unknown, _title: string, url: string) {
        entries.splice(index + 1);
        entries.push({ state, hash: url });
        index += 1;
      },
      replaceState(state: unknown, _title: string, url: string) {
        entries[index] = { state, hash: url };
      },
      back() {
        win.backs += 1;
      },
    },
    get index() {
      return index;
    },
    /** The browser moves `step` entries and tells the page. */
    pop(step: number) {
      index += step;
      target.dispatchEvent(Object.assign(new Event("popstate"), { state: entries[index]?.state }));
    },
    altLeft() {
      const event = new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        altKey: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      return event;
    },
  });
  return win;
}

describe("browser history", () => {
  it("opens the place of the hash and makes a move to another subject a browser entry", () => {
    const win = fakeWindow("#/item/n1");
    const stop = syncBrowserHistory(win as unknown as Window);
    try {
      expect(useUi.getState()).toMatchObject({ route: "item", nodeId: "n1", placed: true });
      useUi.getState().showSession({ vendor: "codex", sessionId: "S1" });
      useUi.getState().selectEvent(4);
      expect(win.entries.map((e) => e.hash)).toEqual(["#/item/n1", "#/session/codex/S1?e=4"]);
      // Browser Back (or the mouse button): the place before, as the in-app Back would.
      win.pop(-1);
      expect(useUi.getState()).toMatchObject({ route: "item", nodeId: "n1", history: [] });
      // Forward again.
      win.pop(1);
      expect(useUi.getState()).toMatchObject({
        route: "session",
        session: { vendor: "codex", sessionId: "S1" },
        event: 4,
      });
    } finally {
      stop();
    }
  });

  it("leaves an empty hash to the start rule", () => {
    const win = fakeWindow("");
    const stop = syncBrowserHistory(win as unknown as Window);
    try {
      expect(useUi.getState().placed).toBe(false);
      useUi.getState().restore({ route: "firstrun" });
      expect(win.entries.at(-1)?.hash).toBe("#/firstrun");
    } finally {
      stop();
    }
  });

  it("steps the browser back with the in-app Back and keeps Alt+Left in the app", () => {
    const win = fakeWindow("#/context");
    let stop = syncBrowserHistory(win as unknown as Window);
    try {
      expect(win.altLeft().defaultPrevented).toBe(true);
      expect(win.backs).toBe(0);
      useUi.getState().showScreen("sessions");
      useUi.getState().back();
      expect(win.backs).toBe(1);
      win.pop(-1);
      expect(useUi.getState().route).toBe("context");
      expect(win.index).toBe(0);
      // A reload empties the in-app history, but the browser entries stay the app's.
      useUi.getState().showScreen("map");
      stop();
      useUi.setState({ history: [] });
      stop = syncBrowserHistory(win as unknown as Window);
      expect(win.altLeft().defaultPrevented).toBe(true);
      expect(win.backs).toBe(2);
      win.pop(-1);
      expect(useUi.getState().route).toBe("context");
    } finally {
      stop();
    }
  });
});

describe("shared components", () => {
  it("copies a path where the shell cannot open files", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    const transport = { ...fakeTransport(), open: undefined };
    renderWith(<SourceLink location={{ file: "CLAUDE.md", line: 3 }} />, transport);
    const button = screen.getByRole("button", { name: /CLAUDE\.md:3/ });
    expect(button.title).toBe("Copy CLAUDE.md:3 (to open files, choose an editor in Settings)");
    await act(async () => fireEvent.click(button));
    expect(copied).toEqual(["CLAUDE.md:3"]);
    expect(screen.getByRole("status").textContent).toBe("Copied CLAUDE.md:3");
  });

  it("offers one recovery action when the hint has its own", async () => {
    let retried = 0;
    const transport = fakeTransport({ "workspace/reload": () => null });
    renderWith(
      <ErrorView error={new RpcError(-32002, "no session S9")} retry={() => retried++} />,
      transport,
    );
    const alert = screen.getByRole("alert");
    expect(within(alert).queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(within(alert).getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(retried).toBe(1));
    expect(transport.requests.some((r) => r.method === "workspace/reload")).toBe(true);
  });

  it("says what to do about a config error", () => {
    renderWith(<ErrorView error={new RpcError(-32001, "bad yaml")} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("bad yaml");
    expect(alert.textContent).toContain("The config could not be read.");
    expect(within(alert).getByTitle("Open .daedalyze/config.yaml")).toBeTruthy();
  });
});
