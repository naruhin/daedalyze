// @vitest-environment happy-dom
import type {
  ComponentResult,
  ContextListResult,
  ContextResult,
  UsageMapResult,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MapScreen } from "../src/screens/map/index.tsx";
import {
  buildModel,
  carryWidth,
  filterModel,
  layoutMap,
  neighbours,
  statusOf,
  wireWidth,
} from "../src/screens/map/model.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

afterEach(() => {
  cleanup();
  resetUi();
});

const CC_SKILL = "claude-code:skill:project:security-checklist";

function model(perVendor?: number) {
  const map = recorded<UsageMapResult>("usage/map");
  const contexts = recorded<ContextListResult>("context/list").contexts;
  const reports = contexts.map((c) =>
    recorded<ContextResult>("context/get", { vendor: c.vendor, agent: c.agent }),
  );
  const components = new Map(
    map.items.map((i) => [
      i.nodeId,
      recorded<ComponentResult>("component/get", { nodeId: i.nodeId }),
    ]),
  );
  return buildModel({ map, contexts, reports, components, perVendor });
}

describe("Usage map model", () => {
  it("joins agents, items, wires and sessions", () => {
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
    expect(m.agents.find((a) => a.key === "claude-code:main")).toMatchObject({
      inConfig: true,
      total: 195,
    });
    expect(m.agents.find((a) => a.key === "claude-code:agent:agent")?.inConfig).toBe(false);
    // The skill costs 25 tok at the main agent's start and 34 at code-reviewer's.
    const wire = (agent: string) => m.wires.find((w) => w.agent === agent && w.nodeId === CC_SKILL);
    expect(wire("claude-code:main")).toMatchObject({ uses: 1, atStart: true, tokens: 25 });
    expect(wire("claude-code:agent:code-reviewer")).toMatchObject({ uses: 0, tokens: 34 });
    expect(m.items.find((i) => i.nodeId === CC_SKILL)).toMatchObject({
      status: "used",
      uses: 1,
      body: 34,
    });
    expect(
      m.items.find((i) => i.nodeId === "claude-code:instruction:project:CLAUDE.md")?.status,
    ).toBe("hidden");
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
    const usage = (u: Partial<ComponentResult["usage"]>): ComponentResult["usage"] => ({
      observable: true,
      uses: 0,
      sessions: 0,
      vendorSessions: 3,
      byAgent: [],
      bySession: [],
      ...u,
    });
    expect(statusOf(undefined, true)).toBe("unknown");
    expect(statusOf(usage({ vendorSessions: 0, observable: false }), true)).toBe("nosessions");
    expect(statusOf(usage({ observable: false }), true)).toBe("hidden");
    expect(statusOf(usage({}), true)).toBe("dead");
    expect(statusOf(usage({}), false)).toBe("never");
    expect(statusOf(usage({ uses: 2 }), true)).toBe("used");
    expect(wireWidth(0)).toBeLessThan(wireWidth(1));
    expect(wireWidth(1000)).toBe(7);
    expect(carryWidth(null)).toBe(1.5);
    expect(carryWidth(25)).toBeLessThan(carryWidth(152));
    expect(carryWidth(1e9)).toBe(7);
  });

  it("filters by vendor and kind, and lays out three columns per vendor band", () => {
    const m = model();
    const codexSkills = filterModel(m, new Set(["codex"]), new Set(["skill"]));
    expect(codexSkills.items.map((i) => i.nodeId)).toEqual([
      "codex:skill:project:security-checklist",
    ]);
    expect(codexSkills.agents.every((a) => a.vendor === "codex")).toBe(true);
    expect(codexSkills.sessions).toHaveLength(1);
    const layout = layoutMap(m, 1200);
    expect(layout.bands.map((b) => b.vendor)).toEqual(["claude-code", "codex"]);
    const a = layout.agents.get("claude-code:main");
    const i = layout.items.get(CC_SKILL);
    const s = layout.sessions.get("claude-code/S1");
    expect(a && i && s && a.x < i.x && i.x + i.w < s.x).toBe(true);
    // Sessions spread over their vendor band instead of stacking at its top.
    const band = layout.bands[0];
    const s1 = layout.sessions.get("claude-code/S1");
    const s2 = layout.sessions.get("claude-code/S2");
    expect(band && s1 && s2 && Math.abs(s1.y - s2.y)).toBeGreaterThanOrEqual(
      (band?.h ?? 0) / 2 - 1,
    );
    expect(neighbours(m, `i:${CC_SKILL}`)).toEqual(
      new Set([
        `i:${CC_SKILL}`,
        "a:claude-code:main",
        "a:claude-code:agent:code-reviewer",
        "s:claude-code/S1",
      ]),
    );
  });
});

describe("Usage map screen", () => {
  it("draws agents, items and sessions as buttons that lead to their pages", async () => {
    renderWith(<MapScreen />);
    const map = await screen.findByRole("group", { name: /^Usage map: 6 agents, 14 items/ });
    const skill = await within(map).findByRole("button", {
      name: /^Skill security-checklist, Claude Code, carried at start by Main agent, code-reviewer; Used 1 time in 1 session/,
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
  });

  it("draws carried wires by tokens, one label for equal sizes, and names logged-only agents", async () => {
    renderWith(<MapScreen />);
    const map = await screen.findByRole("group", { name: /^Usage map: 6 agents, 14 items/ });
    // Carried wires are solid; only dead weight is dashed (none in the recorded data).
    const carried = map.querySelectorAll(".dz-wire[data-carry]");
    expect(carried.length).toBeGreaterThan(0);
    expect(map.querySelectorAll(".dz-wire[stroke-dasharray]").length).toBe(0);
    // CLAUDE.md is 152 tok at both Claude Code starts: one label, not two.
    const labels = [...map.querySelectorAll(".dz-wlab")].map((t) => t.textContent);
    expect(labels.filter((t) => t === "152")).toHaveLength(1);
    // Runs the config does not define are named so.
    expect(within(map).getAllByText("(not in config)").length).toBeGreaterThanOrEqual(1);
    const ghost = within(map).getByRole("button", {
      name: /^agent, Claude Code, ran in 1 session/,
    });
    expect(ghost.hasAttribute("data-ghost")).toBe(true);
    expect(within(map).getAllByText(/^(Claude Code|CC) · 195 tok( \+ 1 unknown)?$/).length).toBe(1);
  });

  it("traces the wires of a focused node and moves along them with the arrows", async () => {
    renderWith(<MapScreen />);
    const map = await screen.findByRole("group", { name: /^Usage map/ });
    const skill = await within(map).findByRole("button", {
      name: /^Skill security-checklist, Claude Code/,
    });
    act(() => skill.focus());
    expect(map.hasAttribute("data-hot")).toBe(true);
    expect(skill.hasAttribute("data-lit")).toBe(true);
    const main = within(map).getAllByRole("button", { name: /^Main agent, Claude Code/ })[0];
    expect(main?.hasAttribute("data-lit")).toBe(true);
    const codex = within(map).getByRole("button", { name: /^Main agent, Codex/ });
    expect(codex.hasAttribute("data-lit")).toBe(false);
    expect(map.querySelectorAll(".dz-wire[data-on]").length).toBe(3);
    fireEvent.keyDown(skill, { key: "ArrowRight" });
    expect(document.activeElement?.getAttribute("data-node")).toBe("s:claude-code/S1");
    // Sessions sit near the items they used: S2 (release-notes, near the top) above S1.
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowUp" });
    expect(document.activeElement?.getAttribute("data-node")).toBe("s:claude-code/S2");
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowLeft" });
    expect(document.activeElement?.getAttribute("data-node")).toBe(
      "i:claude-code:command:project:release-notes",
    );
  });

  it("marks dead weight in red and lists the same facts in the table", async () => {
    const dead = (params: unknown) => {
      const r = recorded<ComponentResult>("component/get", params);
      if (r.node.id === CC_SKILL) {
        r.usage = { ...r.usage, uses: 0, sessions: 0, bySession: [], byAgent: [] };
      }
      return r;
    };
    renderWith(<MapScreen />, fakeTransport({ "component/get": dead }));
    const map = await screen.findByRole("group", { name: /^Usage map/ });
    await waitFor(() =>
      expect(
        within(map).getByRole("button", {
          name: /^Skill security-checklist, Claude Code.*Dead weight/,
        }),
      ).toBeTruthy(),
    );
    expect(within(map).getAllByText("DEAD")).toHaveLength(1);
    fireEvent.click(screen.getByRole("radio", { name: "Table" }));
    const table = screen.getByRole("table");
    const row = within(table)
      .getAllByRole("row")
      .find((r) => r.textContent?.includes("Main agent: 25"));
    expect(row?.textContent).toContain("Dead weight");
    expect(row?.textContent).toContain("code-reviewer: 34");
  });

  it("filters by kind and vendor", async () => {
    renderWith(<MapScreen />);
    await screen.findByRole("group", { name: /^Usage map: 6 agents, 14 items/ });
    fireEvent.click(screen.getByRole("button", { name: /Skills/ }));
    expect(
      await screen.findByRole("group", { name: /^Usage map: 6 agents, 2 items/ }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(
      await screen.findByRole("group", { name: /^Usage map: 2 agents, 1 item,/ }),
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
    fireEvent.click(screen.getByRole("button", { name: "Import logs" }));
    await waitFor(() =>
      expect(transport.requests.some((r) => r.method === "trace/import")).toBe(true),
    );
  });
});
