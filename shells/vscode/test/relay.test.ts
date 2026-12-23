import type { WebviewMessage } from "@daedalyze/ui/src/transport.ts";
import { describe, expect, it } from "vitest";
import { type CancellationToken, ResponseError } from "vscode-jsonrpc";
import {
  errorPayload,
  notificationMessage,
  parseHostMessage,
  Relay,
  type RelayHost,
  SERVER_UNAVAILABLE,
} from "../src/relay.ts";

function setup(send: RelayHost["send"]) {
  const posted: WebviewMessage[] = [];
  const opened: unknown[] = [];
  const notices: unknown[] = [];
  let ready = 0;
  const relay = new Relay({
    send,
    post: (message) => posted.push(message),
    open: (location) => opened.push(location),
    notice: (notice) => notices.push(notice),
    ready: () => ready++,
  });
  return { relay, posted, opened, notices, ready: () => ready };
}

describe("notices", () => {
  it("hands on a notice about a session and drops a malformed one", () => {
    const { relay, notices } = setup(async () => null);
    const notice = { text: "It waits.", session: { vendor: "claude-code", sessionId: "s1" } };
    relay.handle({ type: "notice", notice: { ...notice, command: "x" } });
    relay.handle({ type: "notice", notice: { text: "No session" } });
    relay.handle({ type: "notice", notice: { ...notice, text: 1 } });
    relay.handle({ type: "notice", notice: { ...notice, session: { vendor: "claude-code" } } });
    expect(notices).toEqual([notice]);
  });
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("parseHostMessage", () => {
  it("accepts the messages of the UI transport", () => {
    expect(parseHostMessage({ type: "rpc", id: 1, method: "initialize" })).toEqual({
      type: "rpc",
      id: 1,
      method: "initialize",
    });
    expect(
      parseHostMessage({ type: "rpc", id: 2, method: "context/get", params: { vendor: "codex" } }),
    ).toEqual({ type: "rpc", id: 2, method: "context/get", params: { vendor: "codex" } });
    expect(parseHostMessage({ type: "cancel", id: 2 })).toEqual({ type: "cancel", id: 2 });
    expect(parseHostMessage({ type: "ready" })).toEqual({ type: "ready" });
    expect(parseHostMessage({ type: "open", location: { file: "CLAUDE.md", line: 3 } })).toEqual({
      type: "open",
      location: { file: "CLAUDE.md", line: 3 },
    });
  });

  it("drops a bad line but keeps the file", () => {
    expect(parseHostMessage({ type: "open", location: { file: "a.md", line: -1 } })).toEqual({
      type: "open",
      location: { file: "a.md" },
    });
  });

  it("rejects malformed messages", () => {
    for (const data of [
      null,
      "rpc",
      [],
      { type: "rpc", id: "1", method: "initialize" },
      { type: "rpc", id: 1.5, method: "initialize" },
      { type: "rpc", id: 1 },
      { type: "cancel" },
      { type: "open", location: "CLAUDE.md" },
      { type: "open", location: { file: "" } },
      { type: "eval", code: "1" },
    ]) {
      expect(parseHostMessage(data), JSON.stringify(data)).toBeUndefined();
    }
  });
});

describe("errorPayload", () => {
  it("keeps the JSON-RPC code, message and data of server errors", () => {
    expect(errorPayload(new ResponseError(-32002, "no session S9", { id: "S9" }))).toEqual({
      code: -32002,
      message: "no session S9",
      data: { id: "S9" },
    });
  });

  it("maps other failures to server-unavailable", () => {
    expect(errorPayload(new Error("spawn node ENOENT"))).toEqual({
      code: SERVER_UNAVAILABLE,
      message: "spawn node ENOENT",
    });
    expect(errorPayload(Object.assign(new Error("reset"), { code: "ECONNRESET" })).code).toBe(
      SERVER_UNAVAILABLE,
    );
    expect(errorPayload("boom")).toEqual({ code: SERVER_UNAVAILABLE, message: "boom" });
  });
});

describe("Relay", () => {
  it("relays a request and posts the response with its id", async () => {
    const calls: [string, unknown][] = [];
    const { relay, posted } = setup(async (method, params) => {
      calls.push([method, params]);
      return { ok: true };
    });
    relay.handle({ type: "rpc", id: 7, method: "workspace/ir", params: { rules: true } });
    await tick();
    expect(calls).toEqual([["workspace/ir", { rules: true }]]);
    expect(posted).toEqual([
      { type: "rpc", message: { jsonrpc: "2.0", id: 7, result: { ok: true } } },
    ]);
  });

  it("hands on the preview and the writing of a change, with the id of the preview", async () => {
    const calls: [string, unknown][] = [];
    const { relay } = setup(async (method, params) => {
      calls.push([method, params]);
      return null;
    });
    const ops = [{ op: "remove", id: "claude-code:skill:project:x" }];
    relay.handle({ type: "rpc", id: 1, method: "edit/preview", params: { ops } });
    relay.handle({ type: "rpc", id: 2, method: "edit/apply", params: { ops, id: "a" } });
    await tick();
    expect(calls).toEqual([
      ["edit/preview", { ops }],
      ["edit/apply", { ops, id: "a" }],
    ]);
  });

  it("posts a null result for an empty answer", async () => {
    const { relay, posted } = setup(async () => undefined);
    relay.handle({ type: "rpc", id: 1, method: "initialize" });
    await tick();
    expect(posted[0]).toEqual({ type: "rpc", message: { jsonrpc: "2.0", id: 1, result: null } });
  });

  it("posts server errors with code, message and data", async () => {
    const { relay, posted } = setup(async () => {
      throw new ResponseError(-32003, "an import is already running");
    });
    relay.handle({ type: "rpc", id: 3, method: "trace/import" });
    await tick();
    expect(posted).toEqual([
      {
        type: "rpc",
        message: {
          jsonrpc: "2.0",
          id: 3,
          error: { code: -32003, message: "an import is already running" },
        },
      },
    ]);
  });

  it("refuses methods outside the protocol without calling the server", async () => {
    let called = false;
    const { relay, posted } = setup(async () => {
      called = true;
    });
    relay.handle({ type: "rpc", id: 4, method: "exit" });
    relay.handle({ type: "rpc", id: 5, method: "$/cancelRequest", params: { id: 1 } });
    await tick();
    expect(called).toBe(false);
    expect(
      posted.map((m) => m.type === "rpc" && "error" in m.message && m.message.error?.code),
    ).toEqual([-32601, -32601]);
  });

  it("cancels the token of a request on cancel", async () => {
    let token: CancellationToken | undefined;
    const { relay, posted } = setup(
      (_method, _params, t) =>
        new Promise((_resolve, reject) => {
          token = t;
          t?.onCancellationRequested(() => reject(new ResponseError(-32800, "request cancelled")));
        }),
    );
    relay.handle({ type: "rpc", id: 9, method: "sessions/events", params: {} });
    await tick();
    expect(relay.inFlight).toBe(1);
    relay.handle({ type: "cancel", id: 9 });
    await tick();
    expect(token?.isCancellationRequested).toBe(true);
    expect(relay.inFlight).toBe(0);
    expect(posted[0]).toMatchObject({ message: { id: 9, error: { code: -32800 } } });
  });

  it("forwards open and ready", () => {
    const { relay, opened, ready } = setup(async () => null);
    relay.handle({ type: "open", location: { file: ".claude/settings.json", line: 22 } });
    relay.handle({ type: "ready" });
    expect(opened).toEqual([{ file: ".claude/settings.json", line: 22 }]);
    expect(ready()).toBe(1);
  });

  it("forwards notifications", () => {
    const { relay, posted } = setup(async () => null);
    relay.notify("trace/progress", { vendor: "codex", done: 1, total: 2 });
    expect(posted).toEqual([
      {
        type: "rpc",
        message: {
          jsonrpc: "2.0",
          method: "trace/progress",
          params: { vendor: "codex", done: 1, total: 2 },
        },
      },
    ]);
    expect(notificationMessage("workspace/changed", undefined)).toEqual({
      type: "rpc",
      message: { jsonrpc: "2.0", method: "workspace/changed" },
    });
  });

  it("cancels everything and posts nothing after dispose", async () => {
    let token: CancellationToken | undefined;
    const { relay, posted } = setup(
      (_m, _p, t) =>
        new Promise((resolve) => {
          token = t;
          t?.onCancellationRequested(() => resolve(null));
        }),
    );
    relay.handle({ type: "rpc", id: 1, method: "initialize" });
    await tick();
    relay.dispose();
    await tick();
    expect(token?.isCancellationRequested).toBe(true);
    relay.notify("workspace/changed", { reason: "reload" });
    relay.handle({ type: "rpc", id: 2, method: "initialize" });
    await tick();
    expect(posted).toEqual([]);
  });
});
