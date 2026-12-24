// @vitest-environment happy-dom
import type { ComponentUsage, StructureResult, UsageMapResult } from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { type GroupKey, initialExpansion } from "../src/screens/graph/hierarchy.ts";
import { MapScreen } from "../src/screens/map/index.tsx";
import {
  buildModel,
  carrierOf,
  filterModel,
  HEAT,
  heatColor,
  heatOf,
  heatWidth,
  layoutMap,
  mapTree,
  neighbours,
  rowsOf,
  statusOf,
  wiring,
} from "../src/screens/map/model.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

afterEach(() => {
  cleanup();
  resetUi();
});

const CC_SKILL = "claude-code:skill:project:security-checklist";
const CC_MD = "claude-code:instruction:project:CLAUDE.md";
const CC_REVIEWER = "claude-code:agent:project:code-reviewer";

const structure = () => recorded<StructureResult>("structure/get");
const model = (perVendor?: number) =>
  buildModel({
    map: recorded<UsageMapResult>("usage/map"),
    structure: structure(),
    ...(perVendor ? { perVendor } : {}),
  });
const treeOf = (m = model()) => mapTree(m, structure(), (i) => i.name);

const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(" ")})`;

describe("Usage map model", () => {
  it("knows an agent of the vendor's CLI from one missing in the config", () => {
    const map = recorded<UsageMapResult>("usage/map");
    const agent = map.agents.find((a) => a.agent === "agent");
    if (!agent) throw new Error("no logged agent");
    agent.builtin = true;
    const agents = buildModel({ map, structure: structure() }).agents;
    expect(agents.find((a) => a.key === agent.key)).toMatchObject({
      inConfig: false,
      builtin: true,
    });
    expect(agents.find((a) => a.agent === "sidechain")?.builtin).toBeUndefined();
  });

  it("joins agents, items, wires and sessions from the usage map and the structure", () => {
    const m = model();
    expect(m.vendors).toEqual(["claude-code", "codex"]);
    // Main agent first, config subagents next, agents only seen in the logs last.
    expect(m.agents.map((a) => a.key)).toEqual([
      "claude-code:main",
      "claude-code:agent:code-reviewer",
      "claude-code:agent:agent",
      "claude-code:agent:sidechain",
      "codex:main",
      "codex:agent:reviewer",
    ]);
    expect(m.agents[0]).toMatchObject({ inConfig: true, total: 195, sessions: 2 });
    expect(m.agents.find((a) => a.key === "claude-code:agent:agent")?.inConfig).toBe(false);
    const item = (id: string) => m.items.find((i) => i.nodeId === id);
    // A text: its size per use, and whether it is in the context whole already.
    expect(item(CC_SKILL)).toMatchObject({ status: "used", uses: 1, body: 34, whole: true });
    expect(item(CC_MD)).toMatchObject({ status: "hidden", body: 152, whole: true });
    // A subagent: one use starts it, so it costs its start context.
    expect(item(CC_REVIEWER)).toMatchObject({
      file: ".claude/agents/code-reviewer.md",
      body: 208,
      whole: false,
    });
    const wire = (agent: string, id: string) =>
      m.wires.find((w) => w.agent === agent && w.nodeId === id);
    expect(wire("claude-code:main", CC_SKILL)).toMatchObject({
      uses: 1,
      atStart: true,
      tokens: 25,
    });
    expect(wire("claude-code:agent:code-reviewer", CC_SKILL)).toMatchObject({ tokens: 34 });
    expect(wire("claude-code:main", CC_REVIEWER)).toMatchObject({ uses: 2, tokens: 18 });
    expect(m.sessions.map((s) => s.key)).toEqual([
      "claude-code/S1",
      "claude-code/S2",
      "codex/019a0000-0000-7000-8000-000000000001",
    ]);
    expect(m.uses).toContainEqual({ nodeId: CC_SKILL, session: "claude-code/S1", uses: 1 });
  });

  it("folds older sessions into one node per vendor", () => {
    const m = model(1);
    expect(m.sessions.map((s) => s.key)).toEqual([
      "more:claude-code",
      "codex/019a0000-0000-7000-8000-000000000001",
    ]);
    expect(m.sessions[0]?.more).toBe(2);
    expect(m.uses.filter((u) => u.session === "more:claude-code").length).toBeGreaterThan(0);
  });

  it("judges items by what the logs can show", () => {
    const usage = (u: Partial<ComponentUsage>): ComponentUsage => ({
      observable: true,
      uses: 0,
      sessions: 0,
      vendorSessions: 3,
      bySession: [],
      ...u,
    });
    expect(statusOf(undefined, true)).toBe("unknown");
    expect(statusOf(usage({ vendorSessions: 0, observable: false }), true)).toBe("nosessions");
    expect(statusOf(usage({ observable: false }), true)).toBe("hidden");
    expect(statusOf(usage({}), true)).toBe("dead");
    expect(statusOf(usage({}), false)).toBe("never");
    expect(statusOf(usage({ uses: 2 }), true)).toBe("used");
  });

  it("groups the components by vendor and kind and lists the rows of the open groups", () => {
    const tree = treeOf();
    const closed = rowsOf(tree, new Set());
    expect(closed.map((r) => r.key)).toEqual(["g:claude-code", "g:codex"]);
    expect(closed[0]?.group).toMatchObject({ leaves: 8, uses: 8, dead: 0 });
    const one = rowsOf(tree, new Set<GroupKey>(["g:claude-code"]));
    expect(one.map((r) => [r.key, r.depth])).toEqual([
      ["g:claude-code", 0],
      ["g:claude-code/agent", 1],
      ["g:claude-code/command", 1],
      ["g:claude-code/skill", 1],
      ["g:claude-code/instruction", 1],
      ["g:claude-code/mcpServer", 1],
      ["g:claude-code/hook", 1],
      ["g:codex", 0],
    ]);
    // A component's wires go to the outermost closed group around it.
    expect(carrierOf(tree, new Set(), CC_SKILL)).toBe("g:claude-code");
    expect(carrierOf(tree, new Set<GroupKey>(["g:claude-code"]), CC_SKILL)).toBe(
      "g:claude-code/skill",
    );
    expect(carrierOf(tree, new Set(tree.groups.keys()), CC_SKILL)).toBe(`n:${CC_SKILL}`);
    // Small harnesses start with everything open.
    expect(rowsOf(tree, initialExpansion(tree, 24))).toHaveLength(27);
  });

  it("estimates the tokens each wire puts into contexts and sums them up in closed groups", () => {
    const m = model();
    const tree = treeOf(m);
    const all = new Set(tree.groups.keys());
    const w = wiring(m, tree, all, "tokens");
    const left = (agent: string, id: string) =>
      w.left.find((x) => x.agent === agent && x.row === `n:${id}`);
    // Carried at start: 152 tokens in each of the two sessions of the main agent.
    expect(left("claude-code:main", CC_MD)).toMatchObject({ cost: 304, tokens: 152, uses: 0 });
    // Two delegations, each starting a 208-token context, on top of 18 at start twice.
    expect(left("claude-code:main", CC_REVIEWER)).toMatchObject({ cost: 452, uses: 2 });
    // Loaded whole at start: a use loads nothing more.
    expect(left("claude-code:main", CC_SKILL)?.cost).toBe(50);
    const right = w.right.find((x) => x.row === `n:${CC_REVIEWER}`);
    expect(right).toMatchObject({ session: "claude-code/S1", uses: 2, cost: 416 });
    expect(w.value.get(`n:${CC_MD}`)).toBe(456);
    // Closed: one wire per agent and vendor group, with the sum of what is inside.
    const closed = wiring(m, tree, new Set(), "tokens");
    expect(
      closed.left.find((x) => x.agent === "claude-code:main" && x.row === "g:claude-code"),
    ).toMatchObject({ cost: 842, count: 7 });
    // By uses, a row counts the uses of its components.
    const uses = wiring(m, tree, new Set(), "uses");
    expect(uses.value.get("g:claude-code")).toBe(8);
    expect(neighbours(w, `r:n:${CC_SKILL}`)).toEqual(
      new Set([
        `r:n:${CC_SKILL}`,
        "a:claude-code:main",
        "a:claude-code:agent:code-reviewer",
        "s:claude-code/S1",
      ]),
    );
  });

  it("colours from blue over green and yellow to red on a log scale", () => {
    expect(heatOf(0, 100)).toBe(0);
    expect(heatOf(5, 0)).toBe(0);
    expect(heatOf(100, 100)).toBe(1);
    expect(heatOf(10, 100)).toBeGreaterThan(0.5);
    expect(heatOf(10, 100)).toBeLessThan(heatOf(50, 100));
    expect(heatColor(0)).toBe(rgb(HEAT[0]));
    expect(heatColor(1 / 3)).toBe(rgb(HEAT[1]));
    expect(heatColor(2 / 3)).toBe(rgb(HEAT[2]));
    expect(heatColor(1)).toBe(rgb(HEAT[3]));
    expect(heatColor(7)).toBe(rgb(HEAT[3]));
    expect(heatWidth(0)).toBeLessThan(heatWidth(1));
  });

  it("filters by vendor and kind, and lays out three columns per vendor band", () => {
    const m = model();
    const codexSkills = filterModel(m, new Set(["codex"]), new Set(["skill"]));
    expect(codexSkills.items.map((i) => i.nodeId)).toEqual([
      "codex:skill:project:security-checklist",
    ]);
    expect(codexSkills.agents.every((a) => a.vendor === "codex")).toBe(true);
    expect(codexSkills.sessions).toHaveLength(1);
    const tree = treeOf(m);
    const open = new Set(tree.groups.keys());
    const rows = rowsOf(tree, open);
    const layout = layoutMap(m, rows, wiring(m, tree, open, "tokens"), 1200);
    expect(layout.bands.map((b) => b.vendor)).toEqual(["claude-code", "codex"]);
    const a = layout.agents.get("claude-code:main");
    const i = layout.rows.get(`n:${CC_SKILL}`);
    const g = layout.rows.get("g:claude-code/skill");
    const s = layout.sessions.get("claude-code/S1");
    expect(a && i && s && a.x < i.x && i.x + i.w < s.x).toBe(true);
    // Rows are indented by their depth in the tree.
    expect(g && i && i.x > g.x).toBe(true);
  });
});

describe("Usage map screen", () => {
  it("draws agents, components and sessions as buttons that lead to their pages", async () => {
    renderWith(<MapScreen />);
    const map = await screen.findByRole("group", {
      name: /^Usage map: 6 agents, 14 items in 27 rows, 3 sessions/,
    });
    const skill = within(map).getByRole("button", {
      name: /^Skill security-checklist, Claude Code; Used 1 time in 1 session; 84 tok\. Open its page/,
    });
    fireEvent.click(skill);
    expect(useUi.getState()).toMatchObject({ route: "item", nodeId: CC_SKILL });
    fireEvent.click(
      within(map).getByRole("button", { name: /^Session of Claude Code.*S1: open it/ }),
    );
    expect(useUi.getState()).toMatchObject({
      route: "session",
      session: { vendor: "claude-code", sessionId: "S1" },
    });
    fireEvent.click(within(map).getByRole("button", { name: /^code-reviewer, Claude Code/ }));
    expect(useUi.getState()).toMatchObject({
      route: "context",
      context: { vendor: "claude-code", agent: "code-reviewer" },
    });
    // Runs the config does not define are named so and lead to Sessions.
    const ghost = within(map).getByRole("button", {
      name: /^agent, Claude Code, ran in 1 session/,
    });
    expect(ghost.hasAttribute("data-ghost")).toBe(true);
    fireEvent.click(ghost);
    expect(useUi.getState().route).toBe("sessions");
  });

  it("opens and closes groups; a closed group carries the wires of its parts", async () => {
    renderWith(<MapScreen />);
    const map = await screen.findByRole("group", { name: /^Usage map: .* in 27 rows/ });
    const skills = within(map).getAllByRole("button", { name: /^Skills, 1 item/ })[0] as Element;
    expect(skills.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(skills);
    expect(skills.getAttribute("aria-expanded")).toBe("false");
    expect(
      within(map).queryByRole("button", { name: /^Skill security-checklist, Claude Code/ }),
    ).toBeNull();
    expect(map.querySelector('[data-wire="claude-code:main>g:claude-code/skill"]')).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close all" }));
    expect(await screen.findByRole("group", { name: /^Usage map: .* in 2 rows/ })).toBeTruthy();
    const cc = within(map).getByRole("button", { name: /^Claude Code, 8 items, 1,028 tok/ });
    expect(cc.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Open all" }));
    expect(await screen.findByRole("group", { name: /^Usage map: .* in 27 rows/ })).toBeTruthy();
  });

  it("colours the wires by heat, by tokens or by uses", async () => {
    renderWith(<MapScreen />);
    const map = await screen.findByRole("group", { name: /^Usage map/ });
    const wire = (from: string, id: string) =>
      map.querySelector(`[data-wire="${from}>n:${id}"]`) as Element;
    // The hottest wire of the left side: delegations to code-reviewer.
    expect(wire("claude-code:main", CC_REVIEWER).getAttribute("stroke")).toBe(rgb(HEAT[3]));
    expect(wire("claude-code:main", CC_MD).hasAttribute("data-cold")).toBe(false);
    // Hot wires are drawn over the cool ones.
    const paths = [...map.querySelectorAll("[data-wire]")].map((p) => p.getAttribute("data-wire"));
    expect(paths.indexOf(`claude-code:main>n:${CC_REVIEWER}`)).toBeGreaterThan(
      paths.indexOf(`claude-code:main>n:${CC_MD}`),
    );
    fireEvent.click(screen.getByRole("radio", { name: "Uses" }));
    // CLAUDE.md is carried but never used: no heat by uses.
    expect(wire("claude-code:main", CC_MD).hasAttribute("data-cold")).toBe(true);
    expect(wire("claude-code:main", CC_MD).getAttribute("stroke")).toBe("var(--dz-muted)");
    expect(
      within(map).getByRole("button", { name: /^Command release-notes, Claude Code; .*; 2×\./ }),
    ).toBeTruthy();
  });

  it("traces the wires of a focused node and moves along them with the arrows", async () => {
    renderWith(<MapScreen />);
    const map = await screen.findByRole("group", { name: /^Usage map/ });
    const skill = within(map).getByRole("button", {
      name: /^Skill security-checklist, Claude Code/,
    });
    act(() => skill.focus());
    expect(map.hasAttribute("data-hot")).toBe(true);
    expect(skill.hasAttribute("data-lit")).toBe(true);
    const main = within(map).getByRole("button", { name: /^Main agent, Claude Code/ });
    expect(main.hasAttribute("data-lit")).toBe(true);
    const codex = within(map).getByRole("button", { name: /^Main agent, Codex/ });
    expect(codex.hasAttribute("data-lit")).toBe(false);
    expect(map.querySelectorAll(".dz-wire[data-on]").length).toBe(3);
    fireEvent.keyDown(skill, { key: "ArrowRight" });
    expect(document.activeElement?.getAttribute("data-node")).toBe("s:claude-code/S1");
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowLeft" });
    expect(document.activeElement?.getAttribute("data-node")).toMatch(/^r:n:claude-code:/);
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowLeft" });
    expect(document.activeElement?.getAttribute("data-node")).toMatch(/^a:claude-code:/);
    // Up and down move within a column, over the group rows too.
    act(() => skill.focus());
    fireEvent.keyDown(skill, { key: "ArrowUp" });
    expect(document.activeElement?.getAttribute("data-node")).toBe("r:g:claude-code/skill");
  });

  it("marks dead weight and lists the same facts in the table", async () => {
    const dead = () => {
      const r = recorded<UsageMapResult>("usage/map");
      for (const i of r.items) {
        if (i.nodeId === CC_SKILL && i.usage) {
          i.usage = { ...i.usage, uses: 0, sessions: 0, bySession: [] };
        }
      }
      for (const e of r.edges) if (e.nodeId === CC_SKILL) e.uses = 0;
      return r;
    };
    renderWith(<MapScreen />, fakeTransport({ "usage/map": dead }));
    const map = await screen.findByRole("group", { name: /^Usage map/ });
    await waitFor(() =>
      expect(
        within(map).getByRole("button", {
          name: /^Skill security-checklist, Claude Code; Dead weight/,
        }),
      ).toBeTruthy(),
    );
    expect(within(map).getAllByText("DEAD")).toHaveLength(1);
    expect(within(map).getAllByText("1 DEAD").length).toBeGreaterThan(0);
    const wire = map.querySelector(`[data-wire="claude-code:main>n:${CC_SKILL}"]`);
    expect(wire?.getAttribute("stroke-dasharray")).toBe("6 4");
    fireEvent.click(screen.getByRole("radio", { name: "Table" }));
    const table = screen.getByRole("table");
    const row = within(table)
      .getAllByRole("row")
      .find((r) => r.textContent?.includes("Main agent: 25"));
    expect(row?.textContent).toContain("Dead weight");
    expect(row?.textContent).toContain("code-reviewer: 34");
    expect(row?.textContent).toContain("Skills");
    expect(within(table).getAllByRole("row")).toHaveLength(15);
  });

  it("filters by kind and vendor", async () => {
    renderWith(<MapScreen />);
    await screen.findByRole("group", { name: /^Usage map: 6 agents, 14 items/ });
    fireEvent.click(screen.getByRole("button", { name: /^Skills$/ }));
    expect(
      await screen.findByRole("group", { name: /^Usage map: 6 agents, 2 items/ }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(
      await screen.findByRole("group", { name: /^Usage map: 2 agents, 1 item in/ }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "All kinds" }));
    expect(
      await screen.findByRole("group", { name: /^Usage map: 2 agents, 6 items/ }),
    ).toBeTruthy();
  });

  it("suggests an import when no session is imported", async () => {
    const transport = fakeTransport({ "sessions/list": () => ({ total: 0, sessions: [] }) });
    renderWith(<MapScreen />, transport);
    expect(await screen.findByText("No session imported.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import sessions" }));
    await waitFor(() =>
      expect(transport.requests.some((r) => r.method === "trace/import")).toBe(true),
    );
  });
});
