import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HeadlessCli, HeadlessExit, RunRequest } from "@daedalyze/adapter-kit";
import { afterAll, describe, expect, it } from "vitest";
import {
  blockedTargets,
  type DockerExec,
  dockerDriver,
  type ExecOptions,
  ensureImage,
  imageSpec,
  MCP_MOCK_SCRIPT,
  missingCredentials,
  PROXY_SCRIPT,
  resolveSecrets,
} from "../src/index.ts";

const temp: string[] = [];
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "dz-test-"));
  temp.push(d);
  return d;
};
afterAll(() => {
  for (const d of temp) rmSync(d, { recursive: true, force: true });
});

const SECRET = "sk-test-not-a-real-key-000000";

/** A CLI that records what the sandbox handed it. */
function stubCli(seen: { exit?: HeadlessExit; homeText?: string | null }): HeadlessCli {
  return {
    install: { npm: "stub-cli", version: "1.0.0" },
    credentials: ["STUB_KEY", "STUB_TOKEN"],
    supports: { maxTurns: true, maxCost: true, toolLists: true, reportsCost: true },
    invocation: (request, sandbox) => ({
      argv: ["stub", "--prompt", request.prompt, "--cwd", sandbox.workdir],
      env: { EVAL_X: "1" },
      secrets: { STUB_KEY: ["STUB_KEY", "STUB_TOKEN"] },
      homeFiles: { ".stub/config": "trusted" },
      egress: ["api.example.com"],
    }),
    collect: async (exit) => {
      seen.exit = exit;
      const path = join(exit.home, ".stub", "config");
      seen.homeText = existsSync(path) ? readFileSync(path, "utf8") : null;
      return {
        status: exit.timedOut ? "timeout" : exit.exitCode === 0 ? "completed" : "error",
        events: [],
        workdir: exit.sandboxWorkdir,
        costUsd: 0.01,
      };
    },
  };
}

interface Call {
  args: string[];
  options: ExecOptions | undefined;
}

function fakeDocker(
  onRun?: (call: Call) => Promise<{ code: number; stdout?: string }>,
  proxyLog = "",
  address = "172.20.0.2",
): {
  exec: DockerExec;
  calls: Call[];
} {
  const calls: Call[] = [];
  const exec: DockerExec = async (args, options) => {
    const call = { args, options };
    calls.push(call);
    if (args[0] === "run" && !args.includes("-d") && onRun) {
      const r = await onRun(call);
      return { code: r.code, stdout: r.stdout ?? "", stderr: "" };
    }
    if (args[0] === "inspect") {
      const network = `dz-net-${args.at(-1)?.replace("dz-proxy-", "")}`;
      const networks = { bridge: { IPAddress: "172.17.0.2" }, [network]: { IPAddress: address } };
      return { code: 0, stdout: `${JSON.stringify(networks)}\n`, stderr: "" };
    }
    if (args[0] === "logs") return { code: 0, stdout: "", stderr: proxyLog };
    return { code: 0, stdout: "", stderr: "" };
  };
  return { exec, calls };
}

const request = (over: Partial<RunRequest> = {}): RunRequest => ({
  runId: "1234abcd-0000-4000-8000-000000000000",
  prompt: "do it",
  workdir: "/host/copy",
  maxTurns: 5,
  timeoutSeconds: 30,
  allowedTools: [],
  disallowedTools: [],
  env: {},
  ...over,
});

describe("sandbox image", () => {
  it("pins every CLI and names the image by its contents", () => {
    const a = imageSpec([stubCli({}), stubCli({})]);
    expect(a.packages).toEqual(["stub-cli@1.0.0"]);
    expect(a.dockerfile).toContain("npm install -g stub-cli@1.0.0");
    expect(a.dockerfile).toContain("USER node");
    expect(a.tag).toMatch(/^daedalyze-sandbox:[0-9a-f]{12}$/);
    const other = { ...stubCli({}), install: { npm: "stub-cli", version: "1.0.1" } };
    expect(imageSpec([other]).tag).not.toBe(a.tag);
    expect(imageSpec([stubCli({})]).tag).toBe(a.tag);
  });

  it("builds only when the image is missing", async () => {
    const spec = imageSpec([stubCli({})]);
    const present: DockerExec = async () => ({ code: 0, stdout: "sha256:x", stderr: "" });
    expect(await ensureImage(spec, { exec: present })).toBe(false);
    const calls: string[][] = [];
    let context = "";
    const missing: DockerExec = async (args) => {
      calls.push(args);
      if (args[0] === "build") {
        context = args[3] ?? "";
        expect(readFileSync(join(context, "Dockerfile"), "utf8")).toBe(spec.dockerfile);
        expect(readFileSync(join(context, "proxy.mjs"), "utf8")).toBe(PROXY_SCRIPT);
        expect(readFileSync(join(context, "mcp-mock.mjs"), "utf8")).toBe(MCP_MOCK_SCRIPT);
      }
      return { code: args[0] === "image" ? 1 : 0, stdout: "", stderr: "" };
    };
    expect(await ensureImage(spec, { exec: missing })).toBe(true);
    expect(calls.map((c) => c[0])).toEqual(["image", "build"]);
    expect(existsSync(context)).toBe(false);
  });
});

describe("credentials", () => {
  it("takes the first set host variable and reports when none is set", () => {
    expect(resolveSecrets({ K: ["A", "B"] }, { A: "", B: "b" })).toEqual({ K: "b" });
    expect(resolveSecrets({ K: ["A", "B"] }, {})).toEqual({});
    expect(missingCredentials(stubCli({}), { STUB_TOKEN: "t" })).toBeNull();
    expect(missingCredentials(stubCli({}), {})).toEqual(["STUB_KEY", "STUB_TOKEN"]);
  });
});

describe("docker driver", () => {
  it("runs on an internal network behind the egress proxy, secrets by name only", async () => {
    const seen: { exit?: HeadlessExit; homeText?: string | null } = {};
    const { exec, calls } = fakeDocker(
      async () => ({ code: 0, stdout: "out" }),
      "blocked registry.npmjs.org:443\nblocked registry.npmjs.org:443\nblocked http://example.org\n",
    );
    const base = dir();
    const driver = dockerDriver(stubCli(seen), {
      image: "img:1",
      exec,
      hostEnv: { STUB_TOKEN: SECRET },
      tempBase: base,
      user: "1000:1000",
    });
    const outcome = await driver(request());
    expect(outcome).toMatchObject({ status: "completed", costUsd: 0.01, workdir: "/work" });
    // What the proxy refused, read from its log before it is removed.
    expect(outcome.blocked).toEqual(["registry.npmjs.org:443", "http://example.org"]);

    const verbs = calls.map((c) => c.args.slice(0, 2).join(" "));
    expect(verbs).toEqual([
      "network create",
      "run -d",
      "network connect",
      "inspect --format",
      "run --rm",
      "logs dz-proxy-1234abcd00004000",
      "rm -f",
      "network rm",
    ]);
    const [create, proxy, , , agent] = calls.map((c) => c.args);
    expect(create).toEqual(["network", "create", "--internal", "dz-net-1234abcd00004000"]);
    expect(proxy?.slice(-4)).toEqual([
      "img:1",
      "node",
      "/opt/daedalyze/proxy.mjs",
      "api.example.com",
    ]);
    const a = agent ?? [];
    expect(a[a.indexOf("--network") + 1]).toBe("dz-net-1234abcd00004000");
    expect(a).toContain("HTTPS_PROXY=http://dz-proxy-1234abcd00004000:3128");
    // npm would try a refused registry for ever.
    expect(a).toContain("npm_config_offline=true");
    // The address of the proxy, so that its name needs no look-up.
    expect(a[a.indexOf("--add-host") + 1]).toBe("dz-proxy-1234abcd00004000:172.20.0.2");
    expect(a).toContain("EVAL_X=1");
    expect(a).toContain("type=bind,source=/host/copy,target=/work");
    expect(a[a.indexOf("--user") + 1]).toBe("1000:1000");
    expect(a.slice(-6)).toEqual(["img:1", "stub", "--prompt", "do it", "--cwd", "/work"]);
    // No mocks, no mock mount.
    expect(a.join(" ")).not.toContain("/opt/dz-mocks");
    // The key reaches docker through its environment, never the command line.
    expect(a[a.indexOf("STUB_KEY") - 1]).toBe("-e");
    expect(calls.flatMap((c) => c.args).join(" ")).not.toContain(SECRET);
    expect(calls[4]?.options?.env).toEqual({ STUB_KEY: SECRET });

    expect(seen.homeText).toBe("trusted");
    expect(seen.exit).toMatchObject({ stdout: "out", sandboxHome: "/home/dz", timedOut: false });
    // The home holds the transcript; it is gone after the outcome is read.
    expect(existsSync(seen.exit?.home ?? "")).toBe(false);
  });

  it("serves MCP mocks from a read-only mount and prepares the copy before the run", async () => {
    const order: string[] = [];
    const base = stubCli({});
    let mcp: unknown;
    let mockText = "";
    const cli: HeadlessCli = {
      ...base,
      prepare: async (workdir) => {
        order.push(`prepare ${workdir}`);
      },
      invocation: (request, sandbox) => {
        mcp = sandbox.mcp;
        return base.invocation(request, sandbox);
      },
    };
    const { exec, calls } = fakeDocker(async (call) => {
      order.push("docker run");
      const mount = call.args.find((a) => a.endsWith("target=/opt/dz-mocks,readonly")) ?? "";
      const source = /source=(.*),target=/.exec(mount)?.[1] ?? "";
      mockText = readFileSync(join(source, "mock-0.json"), "utf8");
      return { code: 0 };
    });
    const tempBase = dir();
    const mock = { tools: [{ name: "create_issue", responses: [{ result: "ok" }] }] };
    await dockerDriver(cli, { image: "img:1", exec, hostEnv: { STUB_KEY: "k" }, tempBase })(
      request({ mcpMocks: { "issue-tracker": mock } }),
    );
    expect(mcp).toEqual([
      {
        name: "issue-tracker",
        command: "node",
        args: ["/opt/daedalyze/mcp-mock.mjs", "/opt/dz-mocks/mock-0.json", "issue-tracker"],
      },
    ]);
    expect(JSON.parse(mockText)).toEqual(mock);
    expect(order).toEqual(["prepare /host/copy", "docker run"]);
    expect(calls.some((c) => c.args.includes("--mount"))).toBe(true);
    // Home and mocks are gone after the run.
    expect(readdirSync(tempBase)).toEqual([]);
  });

  it("leaves the proxy's name to docker when its address is not known", async () => {
    for (const address of ["", "not an address"]) {
      const { exec, calls } = fakeDocker(undefined, "", address);
      const outcome = await dockerDriver(stubCli({}), {
        image: "img:1",
        exec,
        hostEnv: { STUB_KEY: "k" },
        tempBase: dir(),
      })(request());
      expect(outcome.status).toBe("completed");
      expect(calls.flatMap((c) => c.args)).not.toContain("--add-host");
    }
  });

  it("refuses to start without credentials", async () => {
    const { exec, calls } = fakeDocker();
    const driver = dockerDriver(stubCli({}), { image: "img:1", exec, hostEnv: {} });
    await expect(driver(request())).rejects.toThrow(
      "no credentials: set one of STUB_KEY, STUB_TOKEN",
    );
    expect(calls).toHaveLength(0);
  });

  it("kills the container on timeout and still cleans up", async () => {
    const seen: { exit?: HeadlessExit } = {};
    const controller = new AbortController();
    const { exec, calls } = fakeDocker(async () => {
      controller.abort(new DOMException("timed out", "TimeoutError"));
      await new Promise((r) => setTimeout(r, 5));
      return { code: 137 };
    });
    const driver = dockerDriver(stubCli(seen), {
      image: "img:1",
      exec,
      hostEnv: { STUB_KEY: "k" },
      tempBase: dir(),
    });
    const outcome = await driver(request({ signal: controller.signal }));
    expect(outcome.status).toBe("timeout");
    expect(seen.exit?.timedOut).toBe(true);
    expect(calls.some((c) => c.args.join(" ") === "kill dz-run-1234abcd00004000")).toBe(true);
    expect(calls.at(-1)?.args.slice(0, 2)).toEqual(["network", "rm"]);
  });

  it("marks a run stopped by the user", async () => {
    const controller = new AbortController();
    const { exec } = fakeDocker(async () => {
      controller.abort();
      return { code: 137 };
    });
    const driver = dockerDriver(stubCli({}), {
      image: "img:1",
      exec,
      hostEnv: { STUB_KEY: "k" },
      tempBase: dir(),
    });
    expect(await driver(request({ signal: controller.signal }))).toMatchObject({
      status: "error",
      error: "stopped",
    });
  });

  it("starts no agent when it is stopped while the network comes up", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const exec: DockerExec = async (args) => {
      calls.push(args.slice(0, 2).join(" "));
      if (args[1] === "connect") controller.abort();
      return { code: 0, stdout: "", stderr: "" };
    };
    const driver = dockerDriver(stubCli({}), {
      image: "img:1",
      exec,
      hostEnv: { STUB_KEY: "k" },
      tempBase: dir(),
    });
    await expect(driver(request({ signal: controller.signal }))).rejects.toThrow();
    expect(calls.filter((c) => c.startsWith("run"))).toEqual(["run -d"]);
    expect(calls.slice(-2)).toEqual(["rm -f", "network rm"]);
  });

  it("kills again while the container is still being created", async () => {
    const controller = new AbortController();
    let kills = 0;
    let gone = () => {};
    const exec: DockerExec = async (args) => {
      if (args[0] === "run" && !args.includes("-d")) {
        const dead = new Promise<void>((resolve) => {
          gone = resolve;
        });
        controller.abort();
        await dead;
        return { code: 137, stdout: "", stderr: "" };
      }
      // The first one comes too early.
      if (args[0] === "kill" && ++kills > 1) gone();
      return { code: 0, stdout: "", stderr: "" };
    };
    const driver = dockerDriver(stubCli({}), {
      image: "img:1",
      exec,
      hostEnv: { STUB_KEY: "k" },
      tempBase: dir(),
    });
    expect(await driver(request({ signal: controller.signal }))).toMatchObject({
      error: "stopped",
    });
    expect(kills).toBe(2);
  });

  it("cleans up when the proxy fails to start", async () => {
    const calls: string[][] = [];
    const exec: DockerExec = async (args) => {
      calls.push(args);
      const failing = args[0] === "run" && args.includes("-d");
      return { code: failing ? 125 : 0, stdout: "", stderr: failing ? "no such image" : "" };
    };
    const base = dir();
    const driver = dockerDriver(stubCli({}), {
      image: "img:1",
      exec,
      hostEnv: { STUB_KEY: "k" },
      tempBase: base,
    });
    await expect(driver(request())).rejects.toThrow(
      "starting the egress proxy failed: no such image",
    );
    expect(calls.map((c) => c.slice(0, 2).join(" "))).toEqual([
      "network create",
      "run -d",
      "network rm",
    ]);
  });
});

describe("egress proxy", () => {
  let child: ChildProcess | undefined;
  afterAll(() => child?.kill());

  /** Starts the proxy script on a free port with an allowlist. */
  async function startProxy(allow: string[]): Promise<number> {
    const file = join(dir(), "proxy.mjs");
    writeFileSync(
      file,
      PROXY_SCRIPT.replace(
        /server\.listen\(\d+, "0\.0\.0\.0"\);/,
        'server.listen(0, "127.0.0.1", () => console.log(server.address().port));',
      ),
    );
    child = spawn(process.execPath, [file, ...allow], { stdio: ["ignore", "pipe", "pipe"] });
    return new Promise((resolve) => {
      child?.stdout?.once("data", (d: Buffer) => resolve(Number(d.toString().trim())));
    });
  }

  const ask = (port: number, text: string) =>
    new Promise<string>((resolve) => {
      const socket = connect(port, "127.0.0.1", () => socket.write(text));
      let out = "";
      socket.on("data", (d) => {
        out += d.toString();
      });
      socket.on("close", () => resolve(out));
      socket.on("error", () => resolve(out));
    });

  it("refuses hosts off the list, other ports and plain HTTP, and logs each refusal", async () => {
    const port = await startProxy(["api.example.com"]);
    let log = "";
    child?.stderr?.on("data", (d: Buffer) => {
      log += d.toString();
    });
    expect(await ask(port, "CONNECT evil.example.net:443 HTTP/1.1\r\nHost: x\r\n\r\n")).toMatch(
      /^HTTP\/1\.1 403/,
    );
    expect(await ask(port, "CONNECT api.example.com:80 HTTP/1.1\r\nHost: x\r\n\r\n")).toMatch(
      /^HTTP\/1\.1 403/,
    );
    expect(
      await ask(
        port,
        "GET http://api.example.com/ HTTP/1.1\r\nHost: api.example.com\r\nConnection: close\r\n\r\n",
      ),
    ).toMatch(/^HTTP\/1\.1 403/);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(blockedTargets(log)).toEqual([
      "evil.example.net:443",
      "api.example.com:80",
      "http://api.example.com",
    ]);
  });
});
