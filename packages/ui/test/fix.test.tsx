// @vitest-environment happy-dom
import type { EditPreview, Finding, Method } from "@daedalyze/server/protocol";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { useWorkspaceChanges } from "../src/api.ts";
import { FixDialog } from "../src/shell/FixDialog.tsx";
import { FixQueue } from "../src/shell/FixQueue.tsx";
import { useFix } from "../src/shell/fixState.ts";
import { useQueueState } from "../src/shell/queueState.ts";
import { useUi } from "../src/store.ts";
import { RpcError } from "../src/transport.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

const NODE = "claude-code:skill:project:security-checklist";
const ID = "a".repeat(64);

beforeEach(() => {
  localStorage.clear();
  useQueueState.setState({ dismissed: new Set(), last: undefined, scope: "all", order: "tiers" });
});
afterEach(() => {
  cleanup();
  resetUi();
  useFix.setState({ row: undefined, written: undefined });
});

const finding = (more: Partial<Finding> = {}): Finding => ({
  source: "trace",
  code: "trace/never-used",
  level: "warn",
  message: "skill security-checklist was not used in any of 24 sessions",
  nodeId: NODE,
  fixes: [
    {
      title: "Remove skill security-checklist",
      kind: "choice",
      patch: { ops: [{ op: "remove", id: NODE }] },
    },
  ],
  ...more,
});
const describeFinding = finding({
  source: "lint",
  code: "triggers/missing-description",
  message: "skill security-checklist has no description",
  fixes: [
    {
      title: "Write a description",
      kind: "input",
      patch: { ops: [{ op: "setField", id: NODE, field: "description", value: "" }] },
      input: { op: 0, label: "When to use this skill" },
    },
  ],
});

const preview = (more: Partial<EditPreview> = {}): { preview: EditPreview } => ({
  preview: {
    id: ID,
    files: [
      {
        file: "a/SKILL.md",
        change: "changed",
        diff: "--- a/a/SKILL.md\n+++ b/a/SKILL.md\n@@ -1,2 +1,2 @@\n-old\n+new\u202e\n same\n",
        git: "untracked",
      },
    ],
    components: { added: [], removed: [{ id: NODE, kind: "skill", name: "security-checklist" }] },
    findings: { added: [], fixed: [] },
    budget: {
      counter: null,
      contexts: [{ vendor: "claude-code", agent: null, base: 200, head: 150, delta: -50 }],
    },
    ...more,
  },
});

/** A server with these findings first in its list, until a fix is written. */
function server(
  first: Finding,
  overrides: Partial<Record<Method, (params: unknown) => unknown>> = {},
) {
  const rest = recorded<{ findings: Finding[] }>("findings/list");
  let written = false;
  const transport = fakeTransport({
    "findings/list": () => ({ ...rest, findings: [...(written ? [] : [first]), ...rest.findings] }),
    "edit/preview": () => preview(),
    "edit/apply": async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      written = true;
      // Like the server: the change is announced before the answer arrives.
      transport.notify("workspace/changed", { reason: "reload" });
      return { files: ["a/SKILL.md"] };
    },
    ...overrides,
  });
  const sent = (method: Method) =>
    transport.requests.filter((r) => r.method === method).map((r) => r.params);
  return { transport, sent };
}
/** The queue in the parts of the App it needs: the dialog, and the refresh after a change. */
function Queue() {
  useWorkspaceChanges();
  return (
    <>
      <FixQueue />
      <FixDialog />
    </>
  );
}
const queue = <Queue />;
const rowOf = async (name: RegExp) => {
  const row = (await screen.findAllByRole("article")).find((r) => name.test(r.textContent ?? ""));
  if (!row) throw new Error(`no row ${name}`);
  row.focus();
  return row;
};
const writeButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Write" });

describe("the preview of a fix", () => {
  it("opens with F, shows the change, writes it with Ctrl+Enter and moves on", async () => {
    const { transport, sent } = server(finding());
    renderWith(queue, transport);
    const row = await rowOf(/security-checklist/);
    const next = screen.getAllByRole("article")[1] as HTMLElement;
    fireEvent.keyDown(row, { key: "f" });
    const dialog = await screen.findByRole("dialog", { name: /security-checklist/ });
    expect(within(dialog).getByText(/not used in any of 24 sessions/)).toBeTruthy();
    // A stray Enter must not write: the focus is not on Write.
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2"));

    await waitFor(() => expect(writeButton().disabled).toBe(false));
    const text = dialog.textContent ?? "";
    expect(text).toContain("-old");
    // What would reorder the text on screen is written out.
    expect(text).toContain("+new\\u202e");
    expect(text).toContain("Component gone: skill security-checklist (Claude Code)");
    expect(text).toContain("200 → 150 tokens");
    expect(text).toContain("a/SKILL.md is not committed to git");
    expect(sent("edit/apply")).toEqual([]);

    fireEvent.keyDown(document.activeElement as Element, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("edit/apply")).toEqual([{ ops: [{ op: "remove", id: NODE }], id: ID }]);
    // The files were read once for the preview, not again after the write.
    expect(sent("edit/preview")).toHaveLength(1);
    await waitFor(() => expect(row.isConnected).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(screen.getByText("Written: a/SKILL.md")).toBeTruthy();
  });

  it("closes with Esc without writing and gives the focus back", async () => {
    const { transport, sent } = server(finding());
    renderWith(queue, transport);
    await rowOf(/security-checklist/);
    const button = screen.getByRole("button", { name: /^Fix: / });
    button.focus();
    fireEvent.click(button);
    await screen.findByRole("dialog");
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(sent("edit/apply")).toEqual([]);
  });

  it("asks for a text first, and again for the change when the text is edited", async () => {
    const { transport, sent } = server(describeFinding);
    renderWith(queue, transport);
    fireEvent.keyDown(await rowOf(/has no description/), { key: "f" });
    const field = await screen.findByLabelText<HTMLInputElement>("When to use this skill");
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(sent("edit/preview")).toEqual([]);
    expect(writeButton().disabled).toBe(true);

    fireEvent.change(field, { target: { value: " Use it. " } });
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    const ops = [{ op: "setField", id: NODE, field: "description", value: "Use it." }];
    await waitFor(() => expect(writeButton().disabled).toBe(false));
    expect(sent("edit/preview")).toEqual([{ ops }]);

    fireEvent.change(field, { target: { value: "Use it now." } });
    expect(writeButton().disabled).toBe(true);
    fireEvent.change(field, { target: { value: "Use it." } });
    fireEvent.click(writeButton());
    await waitFor(() => expect(sent("edit/apply")).toEqual([{ ops, id: ID }]));
  });

  it("shows a new preview instead of writing when a file changed meanwhile", async () => {
    const NEW = "b".repeat(64);
    let id = ID;
    const { transport, sent } = server(finding(), {
      "edit/preview": () => preview({ id }),
      "edit/apply": (params) => {
        if ((params as { id: string }).id === NEW) return { files: ["a/SKILL.md"] };
        id = NEW;
        throw new RpcError(-32004, "the files changed since the preview");
      },
    });
    renderWith(queue, transport);
    fireEvent.keyDown(await rowOf(/security-checklist/), { key: "f" });
    await waitFor(() => expect(writeButton().disabled).toBe(false));
    fireEvent.click(writeButton());
    expect(await screen.findByText(/A file changed since the last preview/)).toBeTruthy();
    expect(sent("edit/apply")).toHaveLength(1);
    await waitFor(() => expect(writeButton().disabled).toBe(false));
    fireEvent.click(writeButton());
    await waitFor(() => expect(sent("edit/apply")).toHaveLength(2));
    expect(sent("edit/apply")[1]).toMatchObject({ id: NEW });
  });

  it("says why a change is refused or cannot be written", async () => {
    let refused = true;
    const { transport } = server(finding(), {
      "edit/preview": () =>
        refused ? { refused: [{ op: 0, reason: "it is not there any more" }] } : preview(),
      "edit/apply": () => {
        throw new RpcError(-32603, "a.md is locked");
      },
    });
    renderWith(queue, transport);
    const row = await rowOf(/security-checklist/);
    fireEvent.keyDown(row, { key: "f" });
    expect(await screen.findByText(/it is not there any more/)).toBeTruthy();
    expect(writeButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    refused = false;
    fireEvent.keyDown(row, { key: "f" });
    await waitFor(() => expect(writeButton().disabled).toBe(false));
    fireEvent.click(writeButton());
    expect(await screen.findByText(/a.md is locked/)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("has no button and no key without a fix", async () => {
    renderWith(queue, server(finding({ fixes: undefined })).transport);
    fireEvent.keyDown(await rowOf(/security-checklist/), { key: "f" });
    expect(screen.queryByRole("button", { name: /^Fix: / })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("works on the component page, and leaves it when the component is gone", async () => {
    let gone = false;
    const { transport } = server(finding(), {
      "component/get": (params) => {
        if (gone) throw new RpcError(-32002, "no such component");
        return {
          ...recorded<object>("component/get", params),
          findings: [finding()],
        };
      },
      "edit/apply": () => {
        gone = true;
        transport.notify("workspace/changed", { reason: "reload" });
        return { files: ["a/SKILL.md"] };
      },
    });
    useUi.getState().showScreen("vendors");
    useUi.getState().showNode(NODE);
    renderWith(<App />, transport);
    fireEvent.click(await screen.findByRole("button", { name: /^Fix: / }));
    await waitFor(() => expect(writeButton().disabled).toBe(false));
    // The keys of the page behind it rest.
    fireEvent.keyDown(window, { key: "5", code: "Digit5", altKey: true });
    expect(useUi.getState().route).toBe("item");
    fireEvent.click(writeButton());
    await waitFor(() => expect(useUi.getState().route).toBe("vendors"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
