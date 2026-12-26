// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetLoadout, useLoadout } from "../src/screens/context/state.ts";
import { ItemScreen } from "../src/screens/item/index.tsx";
import { useQueueState } from "../src/shell/queueState.ts";
import { useUi } from "../src/store.ts";
import { RpcError } from "../src/transport.ts";
import { fakeTransport, renderWith, resetUi } from "./fake.tsx";

const SKILL = "claude-code:skill:project:security-checklist";
const CLAUDE_MD = "claude-code:instruction:project:CLAUDE.md";

beforeEach(() => {
  localStorage.clear();
  useQueueState.setState({ dismissed: new Set(), last: undefined, scope: "all", order: "tiers" });
});

afterEach(() => {
  cleanup();
  resetUi();
  resetLoadout();
});

function open(nodeId: string, transport = fakeTransport()) {
  useUi.getState().showNode(nodeId);
  renderWith(<ItemScreen />, transport);
  return { transport };
}

const region = (name: string) => screen.getByRole("region", { name });

describe("Item page", () => {
  it("names the component, its kind and vendor, and opens its file", async () => {
    const { transport } = open(SKILL);
    expect(
      await screen.findByRole("heading", { level: 1, name: "security-checklist" }),
    ).toBeTruthy();
    expect(screen.getByText("Skill · Claude Code")).toBeTruthy();
    expect(screen.getByText(/Checks a change against the team security checklist/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "layer" }).parentElement?.textContent).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: /Open \.claude\/skills\/security-checklist\/SKILL\.md:1/,
      }),
    );
    expect(transport.opened).toEqual([
      { file: ".claude/skills/security-checklist/SKILL.md", line: 1 },
    ]);
  });

  it("shows the cost at start per agent, the body, the uses and the status", async () => {
    open(SKILL);
    await screen.findByRole("heading", { level: 1 });
    const tile = (label: string) => screen.getByText(label).closest(".dz-tile") as HTMLElement;
    const cost = tile("Cost at start");
    expect(within(cost).getByText("Main agent").parentElement?.textContent).toBe(
      "25tok13%Main agent",
    );
    expect(within(cost).getByText("code-reviewer").parentElement?.textContent).toBe(
      "34tok16%code-reviewer",
    );
    expect(within(tile("Body")).getByText("34")).toBeTruthy();
    expect(within(tile("Body")).getByText(/whole file, loaded on invoke/)).toBeTruthy();
    expect(within(tile("Uses")).getByText("1")).toBeTruthy();
    expect(within(tile("Uses")).getByText("● logs")).toBeTruthy();
    expect(within(tile("Status")).getByText("Active")).toBeTruthy();
    expect(within(tile("Status")).getByText("Used in 1 of 2 sessions")).toBeTruthy();
  });

  it("shows the use by session, oldest first, and opens a session at its first use", async () => {
    const { transport } = open(SKILL);
    const strip = await screen.findByRole("list", { name: "Uses per session" });
    const cells = within(strip).getAllByRole("button");
    expect(cells.map((c) => c.textContent)).toEqual(["0×S2Nov 1", "1×S1Dec 1"]);
    // Only Claude Code sessions: the Codex one is left out.
    fireEvent.click(cells[1] as HTMLElement);
    await waitFor(() => expect(useUi.getState().route).toBe("session"));
    expect(useUi.getState().session).toEqual({ vendor: "claude-code", sessionId: "S1" });
    expect(useUi.getState().event).toBe(8);
    expect(transport.requests.some((r) => r.method === "sessions/marks")).toBe(true);
  });

  it("lists who uses it and who carries it; a carrier opens that agent's context", async () => {
    open(SKILL);
    await screen.findByRole("heading", { level: 1 });
    expect(within(region("Used by")).getByText("1×")).toBeTruthy();
    const carried = region("Carried by");
    const reviewer = within(carried).getByRole("button", { name: /code-reviewer/ });
    expect(reviewer.textContent).toContain("full text · preloaded by the agent's skills list");
    fireEvent.click(reviewer);
    expect(useUi.getState().route).toBe("context");
    expect(useUi.getState().context).toEqual({ vendor: "claude-code", agent: "code-reviewer" });
  });

  it("shows the new totals without it and switches it off in the what-if", async () => {
    open(SKILL);
    await screen.findByRole("heading", { level: 1 });
    const fixes = region("Verdict & fixes");
    expect(within(fixes).getByText("Nothing to fix on this item.")).toBeTruthy();
    await waitFor(() => expect(fixes.textContent).toContain("Main agent 195 → 170 tok"));
    expect(fixes.textContent).toContain("code-reviewer 208 → 174 tok");
    fireEvent.click(within(fixes).getByRole("button", { name: /^security-checklist: loaded/ }));
    expect(useLoadout.getState().off.has(SKILL)).toBe(true);
    fireEvent.click(within(fixes).getByRole("button", { name: "See it in Main agent's context" }));
    expect(useUi.getState().context).toEqual({ vendor: "claude-code", agent: null });
    expect(useLoadout.getState().view).toBe("list");
  });

  it("leads to its twin in the other vendor", async () => {
    open(SKILL);
    await screen.findByRole("heading", { level: 1 });
    const twin = region("Twin in the other vendor");
    expect(within(twin).getByText("100%")).toBeTruthy();
    expect(within(twin).getByText("Identical after normalisation, matched by name.")).toBeTruthy();
    fireEvent.click(
      await within(twin).findByRole("button", { name: "Twin in Codex: security-checklist" }),
    );
    expect(useUi.getState().nodeId).toBe("codex:skill:project:security-checklist");
  });

  it("shows the findings of an instruction with their files", async () => {
    open(CLAUDE_MD);
    await screen.findByRole("heading", { level: 1, name: "CLAUDE.md" });
    const fixes = region("Verdict & fixes");
    expect(await within(fixes).findByText("Diverged: CLAUDE.md")).toBeTruthy();
    expect(within(fixes).getByText("CLAUDE.md:1")).toBeTruthy();
    expect(screen.getByText("Not trackable")).toBeTruthy();
    expect(within(region("Twin in the other vendor")).getByText("96%")).toBeTruthy();
    expect(
      within(region("Seen in sessions")).getByText("Logs can't show this kind of use."),
    ).toBeTruthy();
  });

  it("lists the rules inside an instruction", async () => {
    open("claude-code:instruction:project:.claude/rules/api.md");
    const rules = await screen.findByRole("region", { name: "Rules inside" });
    expect(within(rules).getByText("Return errors in the problem+json format.")).toBeTruthy();
  });

  it("says a hook costs no context", async () => {
    open("claude-code:hook:project:PreToolUse:Bash:0.0");
    expect(
      await screen.findByRole("heading", { level: 1, name: "PreToolUse · Bash" }),
    ).toBeTruthy();
    expect(screen.getByText("runs outside the context window")).toBeTruthy();
    expect(screen.getByText("./scripts/guard-bash.sh")).toBeTruthy();
    expect(screen.getByText(/No agent carries it at session start/)).toBeTruthy();
  });

  it("tells when each session first used it", async () => {
    open(SKILL);
    const seen = await screen.findByRole("region", { name: "Seen in sessions" });
    const row = await within(seen).findByRole("button", { name: /first at \+5s/ });
    expect(row.textContent).toContain("first at +5s");
    expect(row.getAttribute("aria-label")).toMatch(/1 use, first at \+5s\. Open at its first use$/);
  });

  it("says an agent carries its own prompt in its own context", async () => {
    open("claude-code:agent:project:code-reviewer");
    await screen.findByRole("heading", { level: 1, name: "code-reviewer" });
    const carried = region("Carried by");
    const self = within(carried).getByRole("button", { name: /code-reviewer/ });
    expect(self.textContent).toContain("its own context: system prompt");
    expect(self.textContent).toContain("itself");
    const main = within(carried).getByRole("button", { name: /Main agent/ });
    expect(main.textContent).toContain("9%, #3 of 3");
    expect(main.textContent).toContain(
      "name + description · description shown to choose a subagent",
    );
  });

  it("marks uses as a lower bound when the logs show only part of them", async () => {
    open("claude-code:hook:project:PreToolUse:Bash:0.0");
    const strip = await screen.findByRole("list", { name: "Uses per session" });
    const cells = within(strip).getAllByRole("button");
    expect(cells.map((c) => c.querySelector("b")?.textContent)).toEqual(["0×", "≥1×"]);
    expect(cells[1]?.getAttribute("aria-label")).toMatch(/: at least 1 use$/);
    expect(within(region("Used by")).getByText(/≥\s*1×/)).toBeTruthy();
  });

  it("puts the verdict right after the stat tiles in the reading order", async () => {
    open(SKILL);
    await screen.findByRole("heading", { level: 1 });
    const verdict = region("Verdict & fixes");
    const usage = region("Usage by session");
    const tiles = screen.getByText("Cost at start").closest(".ld-istats") as HTMLElement;
    expect(tiles.compareDocumentPosition(verdict) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(verdict.compareDocumentPosition(usage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens the not-found page for an item the data lacks", async () => {
    open(
      "claude-code:skill:project:gone",
      fakeTransport({
        "component/get": () => {
          throw new RpcError(-32002, "unknown node");
        },
      }),
    );
    expect(await screen.findByText("This item is not in the current data")).toBeTruthy();
    expect(screen.getByText("claude-code:skill:project:gone")).toBeTruthy();
  });
});
