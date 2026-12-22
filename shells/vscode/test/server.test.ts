import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { InitializeResult } from "@daedalyze/server/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { SERVER_UNAVAILABLE } from "../src/relay.ts";
import {
  backoff,
  EXIT_CONFIG,
  exitMessage,
  isLaunchFailure,
  type Launch,
  LineTail,
  ServerClient,
  type ServerState,
  serveArgs,
} from "../src/server.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const repo = join(root, "fixtures", "basic", "repo");
const tmp = mkdtempSync(join(tmpdir(), "dz-vscode-server-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** `daedalyze serve --stdio` from the sources, with no store or home outside the temp dir. */
function launch(folder = repo): Launch {
  return {
    command: process.execPath,
    args: [
      "--import",
      "tsx",
      ...serveArgs(join(root, "packages/cli/src/bin.ts"), folder, false),
      "--store",
      ":memory:",
      "--home",
      tmp,
      "--no-cache",
    ],
    cwd: root,
  };
}

const until = async (check: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

describe("serveArgs", () => {
  it("builds the daedalyze serve command line", () => {
    expect(serveArgs("/ext/dist/daedalyze.mjs", "/w/repo", false)).toEqual([
      "/ext/dist/daedalyze.mjs",
      "serve",
      "/w/repo",
      "--stdio",
    ]);
    expect(serveArgs("daedalyze.mjs", "r", true)).toContain("--user");
  });
});

describe("backoff", () => {
  it("doubles up to 30 s", () => {
    expect([0, 1, 2, 3].map(backoff)).toEqual([500, 1000, 2000, 4000]);
    expect(backoff(20)).toBe(30_000);
  });
});

describe("isLaunchFailure", () => {
  it("separates launch failures from crashes", () => {
    expect(isLaunchFailure(EXIT_CONFIG, null, 30_000)).toBe(true);
    expect(isLaunchFailure(1, null, 500)).toBe(true);
    expect(isLaunchFailure(1, null, 30_000)).toBe(false);
    expect(isLaunchFailure(0, null, 500)).toBe(false);
    expect(isLaunchFailure(null, "SIGTERM", 500)).toBe(false);
  });
});

describe("exitMessage", () => {
  it("carries the last lines of stderr", () => {
    const message = exitMessage(EXIT_CONFIG, [
      "",
      "daedalyze: config.yaml: invalid YAML at 1:3",
      "",
    ]);
    expect(message).toContain("daedalyze: config.yaml: invalid YAML at 1:3");
    expect(message).toContain("restarts by itself");
    expect(exitMessage(1, [])).toContain("exit code 1");
  });
});

describe("LineTail", () => {
  it("joins chunks into lines and keeps the last ones", () => {
    const tail = new LineTail(2);
    tail.push("one\ntw");
    tail.push("o\r\nthree\nfou");
    expect(tail.all).toEqual(["one", "two", "three", "fou"].slice(-3));
    tail.push("r\n");
    expect(tail.all).toEqual(["three", "four"]);
  });
});

describe("ServerClient", () => {
  it("fails requests with a clear message when the server cannot be launched", async () => {
    const states: ServerState[] = [];
    const client = new ServerClient({
      launch: async () => ({ error: "Node.js 22.13 or newer is needed", node: true }),
      log: () => {},
    });
    client.onState((state) => states.push(state));
    await expect(client.request("initialize", undefined)).rejects.toMatchObject({
      code: SERVER_UNAVAILABLE,
      message: "Node.js 22.13 or newer is needed",
    });
    expect(states.at(-1)).toEqual({
      status: "failed",
      message: "Node.js 22.13 or newer is needed",
      cause: "node",
    });
    // Stays failed until a restart.
    await expect(client.request("initialize", undefined)).rejects.toMatchObject({
      code: SERVER_UNAVAILABLE,
    });
  });

  it("reports a command that does not exist", async () => {
    const client = new ServerClient({
      launch: async () => ({ command: join(tmp, "no-such-node"), args: [], cwd: tmp }),
      log: () => {},
    });
    await expect(client.request("initialize", undefined)).rejects.toMatchObject({
      code: SERVER_UNAVAILABLE,
    });
    expect(client.current).toMatchObject({ status: "failed", cause: "node" });
  });

  it("talks to daedalyze serve --stdio, restarts it after a crash and stops it with exit", async () => {
    let log = "";
    const notifications: [string, unknown][] = [];
    const states: [ServerState["status"], boolean][] = [];
    const client = new ServerClient({
      launch: async () => launch(),
      log: (text) => {
        log += text;
      },
      backoff: () => 50,
    });
    client.onNotification((method, params) => notifications.push([method, params]));
    client.onState((state, restarted) => states.push([state.status, restarted]));
    try {
      const init = (await client.request("initialize", undefined)) as InitializeResult;
      expect(init.protocolVersion).toBe(1);
      expect(init.vendors.map((v) => v.adapter).sort()).toEqual(["claude-code", "codex"]);
      expect(client.current.status).toBe("running");

      const ir = (await client.request("workspace/ir", undefined)) as { nodes: unknown[] };
      expect(ir.nodes.length).toBeGreaterThan(0);

      await client.request("workspace/reload", undefined);
      await until(() => notifications.length > 0);
      expect(notifications[0]).toEqual(["workspace/changed", { reason: "reload" }]);

      await expect(
        client.request("sessions/get", { vendor: "codex", sessionId: "nope" }),
      ).rejects.toMatchObject({ code: -32002 });

      // Crash: the client starts a new process and requests work again.
      const first = client.process;
      first?.kill();
      await until(() => states.some(([status, restarted]) => status === "running" && restarted));
      expect(client.process).not.toBe(first);
      expect(log).toContain("Server exited");
      const again = (await client.request("initialize", undefined)) as InitializeResult;
      expect(again.root).toBe(init.root);

      // Stop: the exit notification ends the process without a kill.
      const child = client.process;
      const exited = new Promise<number | null>((done) =>
        child?.once("exit", (code) => done(code)),
      );
      await client.stop(10_000);
      expect(await exited).toBe(0);
      expect(client.current.status).toBe("stopped");
    } finally {
      await client.stop(1000);
    }
  }, 90_000);

  it("stops on a broken config without retrying, with the reason, and recovers once it is fixed", async () => {
    const folder = join(tmp, "broken");
    cpSync(repo, folder, { recursive: true });
    mkdirSync(join(folder, ".daedalyze"), { recursive: true });
    const config = join(folder, ".daedalyze", "config.yaml");
    writeFileSync(config, "rules: [unclosed\n");
    let launches = 0;
    const states: ServerState[] = [];
    const client = new ServerClient({
      launch: async () => {
        launches++;
        return launch(folder);
      },
      log: () => {},
      backoff: () => 10,
    });
    client.onState((state) => states.push(state));
    try {
      await client.start();
      await until(() => client.current.status === "failed");
      // Give a retry loop the chance to show itself.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(launches).toBe(1);
      expect(client.restartPending).toBe(false);
      const failed = states.filter((state) => state.status === "failed");
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({ cause: "exit" });
      expect(failed[0]?.status === "failed" && failed[0].message).toMatch(/config\.yaml/);
      await expect(client.request("initialize", undefined)).rejects.toMatchObject({
        code: SERVER_UNAVAILABLE,
      });

      writeFileSync(config, "");
      await client.restart();
      await until(() => client.current.status === "running");
      const init = (await client.request("initialize", undefined)) as InitializeResult;
      expect(init.protocolVersion).toBe(1);
      expect(launches).toBe(2);
    } finally {
      await client.stop(1000);
    }
  }, 60_000);

  const bundle = join(root, "shells/vscode/dist/daedalyze.mjs");
  it.skipIf(!existsSync(bundle))(
    "serves with the built dist/daedalyze.mjs",
    async () => {
      const client = new ServerClient({
        launch: async () => ({
          command: process.execPath,
          args: [
            ...serveArgs(bundle, repo, false),
            "--store",
            ":memory:",
            "--home",
            tmp,
            "--no-cache",
          ],
          cwd: repo,
        }),
        log: () => {},
      });
      try {
        const init = (await client.request("initialize", undefined)) as InitializeResult;
        expect(init.vendors.map((v) => v.adapter).sort()).toEqual(["claude-code", "codex"]);
        const findings = (await client.request("findings/list", undefined)) as {
          findings: unknown[];
        };
        expect(findings.findings.length).toBeGreaterThan(0);
      } finally {
        await client.stop(5000);
      }
    },
    60_000,
  );
});
