// @vitest-environment happy-dom
import type { CreatePlan, EditPreview, Method, NewComponent } from "@daedalyze/server/protocol";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { NewDialog } from "../src/shell/NewDialog.tsx";
import { useNew } from "../src/shell/newState.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

const ID = "b".repeat(64);
const MADE = "claude-code:skill:project:deploy";
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  resetUi();
  useNew.setState({ start: undefined });
});

const planOf = (component: NewComponent): Extract<CreatePlan, { patch: object }> => ({
  patch: {
    ops: [
      {
        op: "create",
        vendor: "claude-code",
        kind: component.kind,
        layer: "project",
        name: component.name,
        fields: component.fields ?? {},
        text: component.text ?? "TODO",
      },
    ],
  },
  vendors: ["claude-code"],
  notes: [{ vendor: "copilot-cli", text: "reads x/SKILL.md too and needs no copy" }],
  starter: component.text === undefined,
});
const preview: EditPreview = {
  id: ID,
  files: [
    {
      file: ".claude/skills/deploy/SKILL.md",
      change: "created",
      diff: "--- /dev/null\n+++ b/x\n@@ -0,0 +1,1 @@\n+# Deploy\n",
    },
  ],
  components: { added: [{ id: MADE, kind: "skill", name: "deploy" }], removed: [] },
  findings: { added: [], fixed: [] },
  budget: { counter: null, contexts: [] },
};

function server(plan: (component: NewComponent) => CreatePlan = planOf) {
  const transport = fakeTransport({
    "create/plan": (params) => plan(params as NewComponent),
    "edit/preview": () => ({ preview }),
    "edit/apply": () => ({ files: [".claude/skills/deploy/SKILL.md"] }),
  });
  const sent = (method: Method) =>
    transport.requests.filter((r) => r.method === method).map((r) => r.params);
  return { transport, sent };
}
const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });

describe("the form for a new component", () => {
  it("opens from the top bar, shows the files, writes them and goes to the component", async () => {
    const { transport, sent } = server();
    renderWith(<App />, transport);
    fireEvent.click(await screen.findByRole("button", { name: "New component" }));
    const dialog = await screen.findByRole("dialog", { name: "New component" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));
    expect(box("Claude Code").checked).toBe(true);
    expect(box("Codex").checked).toBe(true);
    expect(box("Copilot CLI").checked).toBe(false);

    expect(button("Show the files").disabled).toBe(true);
    type(/^Name/, " deploy ");
    expect(button("Show the files").disabled).toBe(true);
    type(/^When to use it/, "Use when asked to release");
    expect(button("Write").disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText(/^When/), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(button("Write").disabled).toBe(false));
    expect(sent("create/plan")).toEqual([
      { kind: "skill", name: "deploy", fields: { description: "Use when asked to release" } },
    ]);
    expect(dialog.textContent).toContain("+# Deploy");
    expect(dialog.textContent).toContain("Copilot CLI reads x/SKILL.md too");
    expect(dialog.textContent).toContain("fill in its TODO lines");
    expect(sent("edit/apply")).toEqual([]);

    // What was typed since is not in the preview, so it cannot be written.
    type(/^Text/, "Run it.");
    expect(button("Write").disabled).toBe(true);
    fireEvent.click(button("Show the files"));
    await waitFor(() => expect(button("Write").disabled).toBe(false));
    expect(dialog.textContent).not.toContain("TODO");
    fireEvent.keyDown(screen.getByLabelText(/^Text/), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(useUi.getState()).toMatchObject({ route: "item", nodeId: MADE }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const [asked] = sent("edit/apply") as { ops: { text: string }[]; id: string }[];
    expect(asked).toMatchObject({ id: ID, ops: [{ op: "create", text: "Run it." }] });
  });

  it("names the vendors only when they were chosen, and needs one", async () => {
    const { transport, sent } = server();
    renderWith(<NewDialog />, transport);
    useNew.getState().open({ kind: "agent" });
    await screen.findByRole("dialog");
    type(/^Name/, "migrator");
    type(/^When/, "Reviews migrations");
    type(/^Tools/, "Read\n Bash(git log *) \n\n");
    type(/^Model/, "opus");
    fireEvent.click(await screen.findByRole("checkbox", { name: "Codex" }));
    fireEvent.click(button("Show the files"));
    await waitFor(() => expect(sent("create/plan")).toHaveLength(1));
    expect(sent("create/plan")[0]).toEqual({
      kind: "agent",
      name: "migrator",
      fields: {
        description: "Reviews migrations",
        tools: ["Read", "Bash(git log *)"],
        model: "opus",
      },
      vendors: ["claude-code"],
    });
    fireEvent.click(box("Claude Code"));
    expect(button("Show the files").disabled).toBe(true);
  });

  it("says why a vendor cannot have it, and who can", async () => {
    const { transport, sent } = server(() => ({
      refused: [{ vendor: "codex", reason: "Codex has no tools for this kind (agent)" }],
      accepted: ["claude-code"],
    }));
    renderWith(<NewDialog />, transport);
    useNew.getState().open({ kind: "agent", name: "x" });
    const dialog = await screen.findByRole("dialog");
    type(/^When/, "y");
    fireEvent.click(button("Show the files"));
    await within(dialog).findByText(/Codex has no tools/);
    expect(dialog.textContent).toContain("Possible for Claude Code alone");
    expect(button("Write").disabled).toBe(true);
    expect(sent("edit/preview")).toEqual([]);
  });

  it("makes a workflow: who does what, what nothing enforces, then the files", async () => {
    const SKILL = "claude-code:skill:project:refine-loop";
    const { transport, sent } = server();
    const made = [{ id: SKILL, kind: "skill" as const, name: "refine-loop" }];
    const { request } = transport;
    transport.request = ((method: Method, params: never, signal: AbortSignal) => {
      if (method === "init/plan") {
        void request(method, params, signal).catch(() => {});
        return Promise.resolve({
          vendors: ["claude-code"],
          notes: ["codex reads x itself"],
          losses: [{ vendor: "codex", what: "read-only refine-checker", reason: "it cannot" }],
          asked: ["that it stops after three rounds"],
          held: ["claude-code: no tool to change files for refine-checker"],
          start: "refine-loop",
          dataset: "evaluator",
        });
      }
      const answer = request(method, params, signal);
      return method === "edit/preview"
        ? answer.then(() => ({
            preview: { ...preview, components: { added: made, removed: [] } },
          }))
        : answer;
    }) as typeof request;
    renderWith(<App />, transport);
    fireEvent.click(await screen.findByRole("button", { name: "New component" }));
    fireEvent.change(await screen.findByLabelText("Kind"), { target: { value: "workflow" } });
    const dialog = await screen.findByRole("dialog", { name: "New workflow" });
    // The other form took the place of the first one.
    expect(document.activeElement).toBe(screen.getByLabelText("Kind"));
    expect(dialog.textContent).toContain("chain-plannerreads only");
    expect(dialog.textContent).toContain("hands the work to the agents");
    fireEvent.click(screen.getByRole("radio", { name: /^Do and check/ }));
    fireEvent.click(box("Codex"));
    fireEvent.click(button("Show the files"));
    await waitFor(() => expect(button("Write").disabled).toBe(false));
    const init = { blueprint: "evaluator", vendors: ["claude-code"] };
    expect(sent("init/plan")).toEqual([init]);
    expect(sent("edit/preview")).toEqual([{ init }]);
    expect(dialog.textContent).toContain("Claude Code: no tool to change files");
    expect(dialog.textContent).toContain("Codex, read-only refine-checker: it cannot");
    expect(dialog.textContent).toContain("only asked for that it stops after three rounds");
    expect(dialog.textContent).toContain("dz run --dataset evaluator --dry-run");

    // Another choice is not in the preview, so it cannot be written.
    fireEvent.click(box("Codex"));
    expect(button("Write").disabled).toBe(true);
    fireEvent.click(box("Codex"));
    fireEvent.click(button("Write"));
    await waitFor(() => expect(useUi.getState()).toMatchObject({ route: "item", nodeId: SKILL }));
    expect(sent("edit/apply")).toEqual([{ init, id: ID }]);
  });

  it("starts a harness from the empty repository", async () => {
    const init = recorded<object>("initialize");
    const { transport, sent } = server();
    const { request } = transport;
    transport.request = ((method: Method, params: never, signal: AbortSignal) =>
      method === "initialize"
        ? Promise.resolve({ ...init, vendors: [] })
        : request(method, params, signal)) as typeof request;
    renderWith(<App />, transport);
    fireEvent.click(await screen.findByRole("button", { name: "Create it here" }));
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByLabelText<HTMLInputElement>("Path").value).toBe("CLAUDE.md");
    // The path says for whom it is.
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    fireEvent.click(button("Show the files"));
    await waitFor(() =>
      expect(sent("create/plan")).toEqual([{ kind: "instruction", name: "CLAUDE.md", fields: {} }]),
    );
  });
});
