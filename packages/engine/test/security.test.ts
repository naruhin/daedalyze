/* biome-ignore-all lint/suspicious/noTemplateCurlyInString: variables of MCP configs */

import { HarnessIR, IR_SCHEMA_VERSION, type McpServerNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { lint } from "../src/index.ts";
import { insecureHost, unpinnedPackages } from "../src/mcp.ts";

const line = (text: string) => {
  const [command = "", ...args] = text.split(" ");
  return unpinnedPackages(command, args);
};

describe("packages without an exact version", () => {
  it.each([
    ["npx -y @example/mcp", "@example/mcp"],
    ["npx @example/mcp@latest", "@example/mcp@latest"],
    ["npx -y mcp@^1.2.0", "mcp@^1.2.0"],
    ["npx mcp@1", "mcp@1"],
    ["npx --registry https://r.example -p mcp mcp-server", "mcp"],
    ["npx --package=mcp -- mcp-server", "mcp"],
    ["C:\\node\\npx.cmd -y mcp", "mcp"],
    ["cmd /c npx -y mcp", "mcp"],
    ["env A=1 npx mcp", "mcp"],
    ["npm exec -- mcp", "mcp"],
    ["pnpm dlx mcp", "mcp"],
    ["yarn dlx mcp", "mcp"],
    ["bunx --bun mcp", "mcp"],
    ["npx github:owner/repo", "github:owner/repo"],
    ["npx owner/repo#main", "owner/repo#main"],
    ["uvx mcp-server-git", "mcp-server-git"],
    ["uvx --python 3.12 mcp-server-git@latest", "mcp-server-git@latest"],
    ["uvx --from mcp[cli]>=1.2 mcp", "mcp[cli]>=1.2"],
    ["uvx mcp==1.*", "mcp==1.*"],
    ["uv tool run mcp", "mcp"],
    ["pipx run --spec mcp server", "mcp"],
    ["uvx --from git+https://me:pass@git.example/a/b server", "git+https://git.example/a/b"],
    ["uvx --from git+https://git.example/a/b@main server", "git+https://git.example/a/b@main"],
  ])("%s", (command, shown) => expect(line(command)).toEqual([shown]));

  it.each([
    "npx -y @example/mcp@1.2.3",
    "npx mcp@1.2.3-beta.1",
    "npx -p mcp@1.2.3 server",
    "npx --no-install mcp",
    "npx ./tools/mcp",
    "npx ${MCP_PACKAGE}",
    "npx",
    `npx owner/repo#${"a".repeat(40)}`,
    "uvx mcp==1.2.3",
    "uvx mcp@1.2.3",
    "uvx --from mcp[cli]==1.2 mcp",
    "uvx --from ./server mcp",
    "uvx --from git+https://git.example/a/b@v1.2.3 server",
    "pipx run mcp==1.0",
    "pnpm exec mcp",
    "npm run mcp",
    "node server.js",
    "uv run server.py",
    "docker run mcp",
  ])("not %s", (command) => expect(line(command)).toEqual([]));

  it("reads a command line written as one string", () =>
    expect(unpinnedPackages("npx -y mcp")).toEqual(["mcp"]));
});

describe("plain HTTP at another machine", () => {
  it.each([
    ["http://mcp.example.com/sse", "mcp.example.com"],
    ["HTTP://me:pass@mcp.example.com:8080/sse?token=abc", "mcp.example.com:8080"],
    ["http://192.168.1.5/mcp", "192.168.1.5"],
    ["http://mcp.example.com/${PATH}", "mcp.example.com"],
  ])("%s", (url, host) => expect(insecureHost(url)).toBe(host));

  it.each([
    "https://mcp.example.com",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://[::1]:3000",
    "http://0.0.0.0:3000",
    "http://app.localhost",
    "http://host.docker.internal:3000",
    "http://mcp:3000",
    "http://${HOST}/mcp",
    "http://${HOST:-mcp.example.com}/mcp",
    "<redacted>",
    "",
  ])("not %s", (url) => expect(insecureHost(url)).toBeNull());
});

describe("lint", () => {
  const server = (name: string, more: Partial<McpServerNode>): McpServerNode => ({
    id: `v:mcpServer:project:${name}`,
    kind: "mcpServer",
    name,
    vendor: "v",
    layer: "project",
    source: { file: ".mcp.json", range: [2, 3] },
    load: "never",
    raw: {},
    transport: "stdio",
    ...more,
  });
  const ir = HarnessIR.parse({
    schemaVersion: IR_SCHEMA_VERSION,
    vendors: ["v"],
    edges: [],
    nodes: [
      server("a", { command: "npx", args: ["mcp"] }),
      server("b", { transport: "http", url: "http://u:secret@mcp.example.com/x?key=secret" }),
      server("off", { command: "npx", args: ["mcp"], ext: { notLoaded: "disabled" } }),
    ],
  });

  it("warns, says where, and shows no secret", () => {
    const findings = lint(ir);
    expect(findings.map((f) => [f.code, f.level, f.nodeId, f.source.file])).toEqual([
      ["security/insecure-mcp-url", "warn", "v:mcpServer:project:b", ".mcp.json"],
      ["security/unpinned-mcp-package", "warn", "v:mcpServer:project:a", ".mcp.json"],
    ]);
    expect(JSON.stringify(findings)).not.toContain("secret");
  });

  it("takes a missing script from the adapter, for the hook it names", () => {
    const [finding] = lint({ ...ir, nodes: [] }, { rules: {} }, [
      {
        code: "missing-hook-script",
        message: "m",
        recommendation: "r",
        source: { file: "s.json", range: [4, 5] },
        vendor: "v",
        nodeId: "v:hook:project:x",
      },
    ]);
    expect(finding).toMatchObject({
      code: "security/missing-hook-script",
      level: "warn",
      nodeId: "v:hook:project:x",
      source: { file: "s.json", range: [4, 5] },
    });
  });

  it("lets a case be graver than its rule, the config decide, and blames no component", () => {
    const shell = {
      code: "unrestricted-shell" as const,
      message: "m",
      recommendation: "r",
      source: { file: ".mcp.json", range: [1, 1] as [number, number] },
      vendor: "v",
    };
    const one = { ...ir, nodes: ir.nodes.slice(2) };
    const levels = (rules = {}) =>
      lint(one, { rules }, [{ ...shell, level: "error" }, shell]).map((f) => [f.level, f.nodeId]);
    expect(levels()).toEqual([
      ["error", undefined],
      ["warn", undefined],
    ]);
    const code = "security/unrestricted-shell";
    expect(levels({ [code]: "info" }).map(([level]) => level)).toEqual(["info", "info"]);
    expect(levels({ [code]: "off" })).toEqual([]);
  });
});
