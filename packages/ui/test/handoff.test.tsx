// @vitest-environment happy-dom
import type {
  EditPreview,
  HandOffParams,
  HandOffPlan,
  Method,
  StructureResult,
} from "@daedalyze/server/protocol";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { useHandOff } from "../src/shell/handOffState.ts";
import { useNew } from "../src/shell/newState.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, renderWith, resetUi } from "./fake.tsx";

const ID = "d".repeat(64);
const SHIP = "claude-code:skill:project:ship";
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  resetUi();
  useHandOff.setState({ start: undefined });
  useNew.setState({ start: undefined });
});

const file = ".claude/skills/ship/SKILL.md";
const agent = (name: string | null, vendor = "claude-code") => ({
  key: name ? `${vendor}:agent:${name}` : `${vendor}:main`,
  vendor,
  agent: name,
  ...(name ? { nodeId: `${vendor}:agent:project:${name}`, file: `${name}.md` } : {}),
  total: 10,
  unknown: 0,
});
const skill = (vendor: string) => ({
  nodeId: `${vendor}:skill:project:ship`,
  kind: "skill" as const,
  name: "ship",
  vendor,
  layer: "project" as const,
  load: "on-invoke" as const,
  file,
  tokens: 10,
});
const step = (
  name: string,
  number: number,
  more: object = {},
): StructureResult["links"][number] => ({
  type: "asks",
  from: { node: SHIP },
  to: { agent: `claude-code:agent:${name}` },
  asked: {
    file,
    line: 11 + number,
    quote: `${number}. Start the agent \`${name}\`.`,
    step: { number },
    can: "yes",
    reason: "the main agent may start any agent",
    ...more,
  },
});
const structure = (links: StructureResult["links"] = []): StructureResult => ({
  vendors: ["claude-code", "codex"],
  agents: [
    ...["claude-code", "codex"].flatMap((v) => [agent(null, v), agent("planner", v)]),
    agent("builder"),
    agent("reviewer"),
  ],
  items: [skill("claude-code"), skill("codex")],
  links,
  sessions: {},
});
const planned: Extract<HandOffPlan, { patch: object }> = {
  patch: { ops: [{ op: "setText", id: SHIP, text: "new" }] },
  vendors: ["claude-code"],
  holds: [{ vendor: "claude-code", can: "unknown", reason: "it depends" }],
  notes: [
    { vendor: "codex", text: "has no agent builder; create it first, so nothing changes there" },
  ],
};
const preview: EditPreview = {
  id: ID,
  files: [{ file, change: "changed", diff: "--- a\n+++ b\n@@ -1,1 +1,2 @@\n x\n+1. Start\n" }],
  components: { added: [], removed: [] },
  findings: { added: [], fixed: [] },
  budget: { counter: null, contexts: [] },
};
function open(links?: StructureResult["links"], plan: () => HandOffPlan = () => planned) {
  const transport = fakeTransport({
    "structure/get": () => structure(links),
    "handoff/plan": plan,
    "edit/preview": () => ({ preview }),
    "edit/apply": () => ({ files: [file] }),
  });
  useUi.getState().showScreen("structure");
  renderWith(<App />, transport);
  const sent = (method: Method) =>
    transport.requests.filter((r) => r.method === method).map((r) => r.params);
  return { transport, sent };
}
const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
/** The skill of Claude Code in the list next to the graph. */
const pickShip = async () => {
  const outline = await screen.findByRole("navigation", { name: "Outline" });
  const [first] = within(outline).getAllByRole("button", { name: "ship" });
  fireEvent.click(first as HTMLElement);
  return screen.findByRole("complementary", { name: "Details of ship" });
};

describe("handing work on, on Structure", () => {
  it("adds a step: says what holds it and who is left out before the files, then writes", async () => {
    const { sent } = open([step("planner", 1)]);
    await pickShip();
    await click("Hand work to…");
    const dialog = await screen.findByRole("dialog");
    // The first agent without a step.
    const select = within(dialog).getByRole<HTMLSelectElement>("combobox", { name: "Agent" });
    expect(select.value).toBe("builder");
    expect(document.activeElement).toBe(select);
    fireEvent.change(within(dialog).getByLabelText(/What it is to do/), {
      target: { value: "build it" },
    });
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Place" }), {
      target: { value: "planner" },
    });
    fireEvent.keyDown(select, { key: "Enter", ctrlKey: true });
    const list = await within(dialog).findByRole("list", { name: "What holds it" });
    expect(sent("handoff/plan")).toEqual([
      { from: SHIP, to: "builder", task: "build it", before: "planner" } satisfies HandOffParams,
    ]);
    expect(list.textContent).toMatch(/only asked for/i);
    expect(list.textContent).toMatch(/not sure Claude Code: it depends/i);
    expect(within(dialog).getByText(/Codex has no agent builder/)).toBeTruthy();
    await waitFor(() =>
      expect(
        within(dialog).getByRole<HTMLButtonElement>("button", { name: "Write" }).disabled,
      ).toBe(false),
    );
    await click("Write");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("edit/apply")).toEqual([{ ...planned.patch, id: ID }]);
  });

  it("shows the steps in their order, and takes one away", async () => {
    const { sent } = open(
      [step("planner", 1), step("builder", 2, { can: "no", reason: "it may not" })],
      () => ({ ...planned, holds: [], notes: [] }),
    );
    const details = await pickShip();
    expect(details.textContent).toMatch(/only asked for/i);
    expect(details.textContent).toMatch(/1\. planner.*2\. builder/);
    expect(details.textContent).toMatch(/not allowed Claude Code: it may not/i);
    await click("Take the step for builder away");
    await screen.findByText("Take the step for builder away", { selector: "h2" });
    await waitFor(() =>
      expect(sent("handoff/plan")).toEqual([{ from: SHIP, to: "builder", remove: true }]),
    );
    expect(sent("edit/apply")).toEqual([]);
  });

  it("changes a step where it is", async () => {
    const { sent } = open([
      step("planner", 1, { step: { number: 1, task: "plan" } }),
      step("builder", 2),
    ]);
    await pickShip();
    await click("Change the step for planner");
    const dialog = await screen.findByRole("dialog");
    const task = within(dialog).getByLabelText<HTMLInputElement>(/What it is to do/);
    expect(task.value).toBe("plan");
    fireEvent.change(task, { target: { value: "" } });
    await click("Show the change");
    await waitFor(() =>
      expect(sent("handoff/plan")).toEqual([{ from: SHIP, to: "planner", task: "" }]),
    );
  });

  it("offers no buttons for words written by hand, but the place", async () => {
    open([step("planner", 1, { step: undefined, quote: "Use the planner agent." })]);
    const details = await pickShip();
    expect(details.textContent).toContain("Use the planner agent.");
    expect(details.textContent).toContain("Written by hand");
    expect(screen.queryByRole("button", { name: /Change the step/ })).toBeNull();
  });

  it("says why it cannot be done", async () => {
    open([], () => ({ refused: [{ vendor: "codex", reason: "it has no agent builder" }] }));
    await pickShip();
    await click("Hand work to…");
    await click("Show the change");
    expect(await screen.findByText(/Codex: it has no agent builder/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Write" }).disabled).toBe(true);
  });

  it("opens the form for a new agent, and stays here", async () => {
    open();
    await click("Add agent");
    const kind = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Kind" });
    expect(kind.value).toBe("agent");
    expect(useNew.getState().start?.onMade).toBeTypeOf("function");
  });
});
