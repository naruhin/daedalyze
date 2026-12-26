// @vitest-environment happy-dom
import type { EditPreview, Method, TransferParams, TransferPlan } from "@daedalyze/server/protocol";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { useTransfer } from "../src/shell/transferState.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, renderWith, resetUi } from "./fake.tsx";

const ID = "c".repeat(64);
const COMMAND = "claude-code:command:project:release-notes";
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  resetUi();
  useTransfer.setState({ start: undefined });
});

const planned: Extract<TransferPlan, { patch: object }> = {
  patch: {
    ops: [
      {
        op: "create",
        vendor: "codex",
        kind: "skill",
        layer: "project",
        name: "release-notes",
        fields: { description: "Drafts notes" },
        text: "List the commits.",
      },
    ],
  },
  losses: [{ what: "disable-model-invocation", reason: "a field of claude-code; it is left out" }],
  notes: ["codex has no commands in a repository, so it becomes a skill"],
  same: true,
};
const preview: EditPreview = {
  id: ID,
  files: [
    {
      file: ".agents/skills/release-notes/SKILL.md",
      change: "created",
      diff: "--- /dev/null\n+++ b/x\n@@ -0,0 +1,1 @@\n+List the commits.\n",
    },
  ],
  components: { added: [], removed: [] },
  findings: { added: [], fixed: [] },
  budget: { counter: null, contexts: [] },
};
function server(plan: (params: TransferParams) => TransferPlan = () => planned) {
  const transport = fakeTransport({
    "transfer/plan": (params) => plan(params as TransferParams),
    "edit/preview": () => ({ preview }),
    "edit/apply": () => ({ files: [".agents/skills/release-notes/SKILL.md"] }),
  });
  const sent = (method: Method) =>
    transport.requests.filter((r) => r.method === method).map((r) => r.params);
  return { transport, sent };
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const open = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

describe("copying a component to another vendor", () => {
  it("shows what is lost before the files, and writes that preview", async () => {
    const { transport, sent } = server();
    useUi.getState().showScreen("vendors");
    renderWith(<App />, transport);
    await open("Copy release-notes to Codex");
    const lost = await screen.findByRole("list", { name: "Lost on the way" });
    expect(within(lost).getByText("disable-model-invocation")).toBeTruthy();
    expect(screen.getByText(/so it becomes a skill/)).toBeTruthy();
    await waitFor(() => expect(button("Write").disabled).toBe(false));
    expect(sent("transfer/plan")).toEqual([{ id: COMMAND, to: "codex" }]);
    fireEvent.click(button("Write"));
    await waitFor(() => expect(useTransfer.getState().start).toBeUndefined());
    expect(sent("edit/apply")).toEqual([{ ops: planned.patch.ops, id: ID }]);
  });

  it("offers a pair out of sync both ways, and no copy of a hook", async () => {
    const { transport, sent } = server(() => ({ ...planned, losses: [], replaces: "x" }));
    useUi.getState().showScreen("vendors");
    renderWith(<App />, transport);
    await screen.findByRole("button", { name: "Copy CLAUDE.md to Codex" });
    await open("Copy AGENTS.md to Claude Code");
    await screen.findByText(/Claude Code has a counterpart, which gets the text of Codex/);
    expect(screen.getByText(/Nothing is lost, and both are the same afterwards/)).toBeTruthy();
    expect(sent("transfer/plan")).toEqual([
      { id: "codex:instruction:project:AGENTS.md", to: "claude-code" },
    ]);
    const hook = screen.getByText("PostToolUse · Edit|Write").closest("li") as HTMLElement;
    expect(within(hook).queryByRole("button", { name: /^Copy/ })).toBeNull();
  });

  it("asks for a description where one is needed", async () => {
    const { transport, sent } = server(({ description }) =>
      description ? planned : { refused: "codex needs a description", needs: "description" },
    );
    useUi.getState().showScreen("vendors");
    renderWith(<App />, transport);
    await open("Copy release-notes to Codex");
    await screen.findByText("codex needs a description");
    expect(button("Write").disabled).toBe(true);
    const input = screen.getByLabelText("When to use it");
    fireEvent.change(input, { target: { value: "Drafts notes" } });
    fireEvent.click(button("Show the files"));
    await waitFor(() => expect(button("Write").disabled).toBe(false));
    expect(sent("transfer/plan").at(-1)).toEqual({
      id: COMMAND,
      to: "codex",
      description: "Drafts notes",
    });
  });
});
