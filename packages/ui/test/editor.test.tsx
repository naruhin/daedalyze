// @vitest-environment happy-dom
import type { Finding, InitializeResult } from "@daedalyze/server/protocol";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import { SourceLink } from "../src/components.tsx";
import { EDITOR_KEY, editorUrl } from "../src/editor.ts";
import { FixQueue } from "../src/shell/FixQueue.tsx";
import { useQueueState } from "../src/shell/queueState.ts";
import { useUi } from "../src/store.ts";
import type { Transport } from "../src/transport.ts";
import { fakeTransport, openSettings, recorded, renderWith, resetUi } from "./fake.tsx";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  resetUi();
  vi.restoreAllMocks();
});

const browser = (root = "/w/basic"): Transport => ({
  ...fakeTransport({ initialize: () => ({ ...recorded<InitializeResult>("initialize"), root }) }),
  open: undefined,
});

/** The links followed since the call. */
function followed(): string[] {
  const urls: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    urls.push(this.href);
  });
  return urls;
}

describe("editor links", () => {
  it("names the file and the line the way each editor reads them", () => {
    const at = { file: "docs/a b#1.md", line: 7 };
    expect(editorUrl("vscode", "/w/basic", at)).toBe("vscode://file/w/basic/docs/a%20b%231.md:7");
    expect(editorUrl("cursor", "C:\\w\\basic", at)).toBe(
      "cursor://file/C:/w/basic/docs/a%20b%231.md:7",
    );
    expect(editorUrl("zed", "/w/basic/", { file: "CLAUDE.md" })).toBe(
      "zed://file/w/basic/CLAUDE.md",
    );
    expect(editorUrl("idea", "/w/basic", { file: "a&line=9.md", line: 2 })).toBe(
      "idea://open?file=%2Fw%2Fbasic%2Fa%26line%3D9.md&line=2",
    );
    expect(editorUrl("none", "/w/basic", at)).toBeUndefined();
  });

  it("has no link for a file outside the repository", () => {
    for (const file of [
      "~/.claude/CLAUDE.md",
      "managed:claude-code/CLAUDE.md",
      "../x",
      "a/../../x",
      "a\\..\\..\\x",
      "/etc/passwd",
      "\\\\server\\x",
      "C:\\x",
      "",
    ]) {
      expect(editorUrl("vscode", "/w/basic", { file })).toBeUndefined();
    }
    expect(editorUrl("vscode", "", { file: "CLAUDE.md" })).toBeUndefined();
  });

  it("opens a file through the editor chosen in the settings menu", async () => {
    const urls = followed();
    renderWith(<App />, browser());
    await openSettings();
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "VS Code" }));
    expect(localStorage.getItem(EDITOR_KEY)).toBe("vscode");
    cleanup();

    renderWith(
      <>
        <SourceLink location={{ file: "CLAUDE.md", line: 3 }} />
        <SourceLink location={{ file: "~/.claude/CLAUDE.md" }} />
      </>,
      browser(),
    );
    fireEvent.click(await screen.findByTitle("Open CLAUDE.md:3"));
    expect(urls).toEqual(["vscode://file/w/basic/CLAUDE.md:3"]);
    // Outside the repository the page does not know the path on disk.
    expect(screen.queryByTitle("Open ~/.claude/CLAUDE.md")).toBeNull();
  });

  it("offers no editor where the shell opens files itself", async () => {
    renderWith(<App />);
    await openSettings();
    expect(screen.queryByRole("menuitemradio", { name: "VS Code" })).toBeNull();
  });
});

describe("a finding from the logs", () => {
  it("opens its session at the event it is about", async () => {
    useQueueState.setState({ dismissed: new Set(), last: undefined, scope: "all", order: "tiers" });
    const finding: Finding = {
      source: "trace",
      code: "trace/unknown-component",
      level: "warn",
      message: "skill deploy-prod was used in 1 session but is not in the config",
      sessions: [{ vendor: "claude-code", sessionId: "S1", eventIndex: 27 }],
    };
    renderWith(
      <FixQueue />,
      fakeTransport({
        "findings/list": () => ({ findings: [finding], counts: { error: 0, warn: 1, info: 0 } }),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Claude Code S1" }));
    expect(useUi.getState()).toMatchObject({
      route: "session",
      session: { vendor: "claude-code", sessionId: "S1" },
      event: 27,
    });
  });
});

describe("findings that an exception accepts", () => {
  it("are named below the queue with their reason", async () => {
    const accepted = {
      code: "policy/mcp-server",
      level: "error",
      message: "MCP server x is npm:x, which the policy does not allow",
      location: { file: ".mcp.json", range: [3, 5] },
      reason: "a trial",
      until: "2027-03-01",
    };
    const counts = { error: 0, warn: 0, info: 0 };
    renderWith(
      <FixQueue />,
      fakeTransport({ "findings/list": () => ({ findings: [], counts, accepted: [accepted] }) }),
    );
    expect(await screen.findByText("1 accepted by an exception in the config")).toBeTruthy();
    expect(screen.getByText("Reason: a trial · until 2027-03-01")).toBeTruthy();
  });
});
