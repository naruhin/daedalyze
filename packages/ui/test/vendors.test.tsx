// @vitest-environment happy-dom
import type { DriftResult } from "@daedalyze/server/protocol";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { VendorsScreen } from "../src/screens/vendors/index.tsx";
import {
  countStatuses,
  groupRows,
  pairRows,
  statusOf,
  vendorPairs,
} from "../src/screens/vendors/model.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

afterEach(() => {
  cleanup();
  resetUi();
});

const drift = () => recorded<DriftResult>("drift/get");

describe("Vendors model", () => {
  it("pairs the rows of two vendors and counts them", () => {
    const rows = pairRows(drift(), "claude-code", "codex");
    expect(rows).toHaveLength(13);
    expect(countStatuses(rows)).toEqual({
      same: 8,
      diverged: 2,
      only: 3,
      intended: 0,
      noCounterpart: 0,
    });
    const claude = rows.find((r) => r.a?.nodeId === "claude-code:instruction:project:CLAUDE.md");
    expect(claude?.b?.nodeId).toBe("codex:instruction:project:AGENTS.md");
    expect(claude?.status).toBe("diverged");
    // A Claude Code command has no Codex counterpart: an empty slot on the Codex side.
    const notes = rows.find((r) => r.a?.nodeId === "claude-code:command:project:release-notes");
    expect(notes?.b).toBeUndefined();
    expect(notes?.status).toBe("only");
  });

  it("orders families and puts differences first, or hides the matches", () => {
    const rows = pairRows(drift(), "claude-code", "codex");
    const first = groupRows(rows, "first");
    expect(first.map((g) => g.title)).toEqual([
      "Instructions",
      "Rules",
      "Skills & commands",
      "Subagents",
      "Hooks",
      "MCP servers",
    ]);
    expect(first[0]?.rows[0]?.status).toBe("diverged");
    expect(first[1]?.rows[0]?.status).toBe("only");
    const diff = groupRows(rows, "diff");
    expect(diff.flatMap((g) => g.rows).every((r) => r.status !== "same")).toBe(true);
    expect(diff.map((g) => g.family)).not.toContain("mcpServer");
  });

  it("maps intended and no-counterpart items and lists every vendor pair", () => {
    expect(statusOf({ family: "rule", status: "only", intended: true, sides: [] })).toBe(
      "intended",
    );
    expect(statusOf({ family: "hook", status: "no-counterpart", sides: [] })).toBe("noCounterpart");
    expect(vendorPairs(["a", "b", "c"])).toEqual([
      ["a", "b"],
      ["a", "c"],
      ["b", "c"],
    ]);
  });
});

describe("Vendors screen", () => {
  it("shows the two loadouts side by side with counts and status connectors", async () => {
    renderWith(<VendorsScreen />);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Claude Code" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Codex" })).toBeTruthy();
    expect(screen.getByText("= 8 identical")).toBeTruthy();
    expect(screen.getByText("≠ 2 out of sync")).toBeTruthy();
    expect(screen.getByText("○ 3 in one vendor only")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText("152").length).toBeGreaterThan(0));
    expect(screen.getByText("≠ 96%")).toBeTruthy();
    expect(screen.getAllByText("missing").length).toBe(3);
    expect(screen.getAllByText(/Empty slot: no counterpart in Codex/).length).toBe(3);
    // Each row is labelled for screen readers by its name and status.
    expect(
      screen.getByRole("listitem", { name: "CLAUDE.md: out of sync, 96% alike" }),
    ).toBeTruthy();
  });

  it("leads each side to its component page and its file", async () => {
    const transport = fakeTransport();
    renderWith(<VendorsScreen />, transport);
    const row = await screen.findByRole("listitem", { name: "CLAUDE.md: out of sync, 96% alike" });
    fireEvent.click(within(row).getByRole("button", { name: "AGENTS.md" }));
    expect(useUi.getState()).toMatchObject({
      route: "item",
      nodeId: "codex:instruction:project:AGENTS.md",
    });
    fireEvent.click(within(row).getByRole("button", { name: "CLAUDE.md:1" }));
    expect(transport.opened.at(-1)).toEqual({ file: "CLAUDE.md", line: 1 });
  });

  it("hides the matches with Only differences", async () => {
    renderWith(<VendorsScreen />);
    await screen.findByText("≠ 96%");
    expect(screen.getAllByText("= same").length).toBe(8);
    fireEvent.click(screen.getByRole("radio", { name: "Only differences" }));
    expect(screen.queryAllByText("= same")).toHaveLength(0);
    expect(screen.queryByRole("heading", { name: "MCP servers" })).toBeNull();
  });

  it("explains a vendor alone and suggests the next step", async () => {
    const one: DriftResult = { vendors: ["claude-code"], items: [], findings: [] };
    renderWith(<VendorsScreen />, fakeTransport({ "drift/get": () => one }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Only Claude Code here" }),
    ).toBeTruthy();
    expect(screen.getByText(/add AGENTS.md/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload config" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open the Claude Code context" }));
    expect(useUi.getState().route).toBe("context");
  });
});
