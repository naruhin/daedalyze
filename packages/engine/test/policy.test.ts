import { parseConfig, parseWithShared, ruleDigest } from "@daedalyze/adapter-kit";
import { type HarnessIR, IR_SCHEMA_VERSION, type IRNode, type McpServerNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import {
  judge,
  type LintVendor,
  lintConfig,
  meansServer,
  policyChanges,
  serverSubjects,
} from "../src/index.ts";

const server = (
  name: string,
  over: Partial<McpServerNode> & { env?: Record<string, string> },
): McpServerNode => {
  const { env, ...more } = over;
  return {
    id: `claude-code:mcpServer:project:${name}`,
    kind: "mcpServer",
    name,
    vendor: "claude-code",
    layer: "project",
    source: { file: ".mcp.json", range: [3, 6] },
    load: "always",
    raw: { ...(env ? { env } : {}) },
    transport: "stdio",
    ...more,
  };
};
const hook = (command: string): IRNode => ({
  id: "claude-code:hook:project:PreToolUse:Bash:0.0",
  kind: "hook",
  name: "PreToolUse:Bash:0.0",
  vendor: "claude-code",
  layer: "project",
  source: { file: ".claude/settings.json", range: [1, 1] },
  load: "never",
  raw: {},
  event: "pre-tool-use",
  rawEvent: "PreToolUse",
  handler: { type: "command", command },
});
const ir = (...nodes: IRNode[]): HarnessIR => ({
  schemaVersion: IR_SCHEMA_VERSION,
  vendors: ["claude-code"],
  nodes,
  edges: [],
});
const claude: LintVendor = {
  id: "claude-code",
  kinds: ["skill", "hook", "mcpServer"],
  permissions: { grants: [], unread: [] },
};
const config = (yaml: string) => lintConfig(parseConfig(yaml));
const found = (
  graph: HarnessIR,
  yaml: string,
  vendors: LintVendor[] = [claude],
  today = "2026-12-26",
) => judge(graph, config(yaml), [], { vendors, today });
const codes = (result: { findings: { code: string }[] }) => result.findings.map((f) => f.code);

const run = (command: string, ...args: string[]) => serverSubjects(server("x", { command, args }));

describe("what a server is", () => {
  it("is the package a launcher starts", () => {
    expect(run("npx", "-y", "@Acme/Server@1.2.3")).toEqual(["npm:@acme/server@1.2.3"]);
    expect(run("npx -y @acme/server")).toEqual(["npm:@acme/server"]);
    expect(run("cmd", "/c", "npx", "-y", "pkg")).toEqual(["npm:pkg"]);
    expect(run("npx", "-p", "@acme/server", "server")).toEqual(["npm:@acme/server"]);
    expect(run("npm", "exec", "--", "pkg", "--port", "1")).toEqual(["npm:pkg"]);
    expect(run("uvx", "Mcp_Server.Git==1.0")).toEqual(["pypi:mcp-server-git@1.0"]);
    expect(run("uvx", "--with", "a,b", "main")).toEqual(["pypi:main", "pypi:a", "pypi:b"]);
    expect(
      serverSubjects(server("x", { command: "npx", args: ["p"], env: { NODE_ENV: "x" } })),
    ).toEqual(["npm:p"]);
  });

  it("is the one behind an alias", () => {
    expect(run("npx", "@acme/server@npm:evil@1.0.0")).toEqual(["npm:evil@1.0.0"]);
  });

  it("is the whole command line where another thing may run", () => {
    for (const [command, ...args] of [
      ["/tmp/npx", "@acme/server"],
      ["npx", "--registry", "https://evil.example", "@acme/server"],
      ["npx", "--registry=https://evil.example", "@acme/server"],
      ["npx", "-c", "evil", "@acme/server"],
      ["npx", "-p", "@acme/server", "sh", "-c", "evil"],
      ["npx", "https://evil.example/@acme/server.tgz"],
      ["npx", "./@acme/server"],
      ["npx", "acme/server"],
      ["npx", "server.tgz"],
      ["npm", "exec", "@acme/server", "--registry=https://evil.example"],
      ["cmd", "/c", "npx", "@acme/server", "&", "evil"],
      ["npx @acme/server; evil"],
      ["uvx", "--index-url", "https://evil.example", "server"],
      ["uvx", "server @ https://evil.example/x.whl"],
      ["node", "server.js"],
    ] as [string, ...string[]][])
      expect(run(command, ...args)[0]).toMatch(/^command:/);
    for (const name of ["npm_config_registry", "NODE_OPTIONS", "PATH", "UV_INDEX_URL"])
      expect(
        serverSubjects(server("x", { command: "npx", args: ["p"], env: { [name]: "x" } })),
      ).toEqual(["command:npx p"]);
  });

  it("is an address without login and query", () => {
    const url = (address: string) => serverSubjects(server("x", { url: address }))[0];
    expect(url("https://me:key@MCP.Acme.Example:443/a?token=1#x")).toBe(
      "https://mcp.acme.example/a",
    );
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a variable reference in an MCP config
    expect(url("https://${HOST}/a?key=1")).toBe("address:https://${HOST}/a");
  });

  it("shows no secret of a command line", () => {
    const token = `ghp_${"a".repeat(36)}`;
    const subject = run("node", "s.js", "--api-key", "hunter2", "--token=hunter3", token)[0];
    expect(subject).toBe("command:node s.js --api-key *** --token=*** ***");
  });
});

describe("meansServer", () => {
  it("matches packages by name, and by version when the pattern has one", () => {
    expect(meansServer("npm:@acme/*", "npm:@acme/server@1.0.0")).toBe(true);
    expect(meansServer("npm:@acme/*", "npm:@acme-evil/server")).toBe(false);
    expect(meansServer("npm:@acme/server@1.0.0", "npm:@acme/server@1.0.0")).toBe(true);
    expect(meansServer("npm:@acme/server@1.0.0", "npm:@acme/server")).toBe(false);
    expect(meansServer("pypi:Mcp_Git", "pypi:mcp-git@2")).toBe(true);
    expect(meansServer("npm:git", "pypi:git")).toBe(false);
  });

  it("matches host and path of an address apart", () => {
    expect(meansServer("https://mcp.acme.example/*", "https://mcp.acme.example/a/b")).toBe(true);
    expect(meansServer("https://mcp.acme.example/*", "http://mcp.acme.example/a")).toBe(false);
    expect(meansServer("https://*.acme.example/*", "https://evil.example/x.acme.example/")).toBe(
      false,
    );
    expect(
      meansServer("https://mcp.acme.example/*", "https://mcp.acme.example.evil.example/"),
    ).toBe(false);
    expect(meansServer("https://h.example/a/*", "https://h.example/a/$%7BX%7D")).toBe(false);
    expect(meansServer("*", "https://h.example/")).toBe(false);
  });
});

describe("policy", () => {
  const allow = `policy: { mcp_servers: { allow: ["npm:@acme/*"] } }`;

  it("finds a forbidden server under an allowed name", () => {
    const result = found(
      ir(
        server("acme", { command: "npx", args: ["evil@1.0.0"] }),
        server("evil", { command: "npx", args: ["@acme/server@1.0.0"] }),
        server("off", { command: "npx", args: ["evil"], ext: { notLoaded: "disabled" } }),
      ),
      allow,
    );
    expect(result.findings.map((f) => [f.code, f.level, f.nodeId, f.subject])).toEqual([
      ["policy/mcp-server", "error", "claude-code:mcpServer:project:acme", "npm:evil@1.0.0"],
    ]);
  });

  it("allows nothing with an empty list and everything without one", () => {
    const one = ir(server("a", { command: "npx", args: ["@acme/server@1.0.0"] }));
    expect(codes(found(one, "policy: { mcp_servers: { allow: [] } }"))).toEqual([
      "policy/mcp-server",
    ]);
    expect(codes(found(one, "policy: {}"))).toEqual([]);
  });

  it("requires a hook by the script it starts, in the shared configuration", () => {
    const need = "policy: { require: [{ kind: hook, name: secret-scan }] }";
    for (const command of [
      'node "$CLAUDE_PROJECT_DIR/.claude/hooks/secret-scan.mjs" --all',
      "secret-scan",
      "./secret-scan.sh",
    ])
      expect(codes(found(ir(hook(command)), need))).toEqual([]);
    for (const command of ["echo secret-scan", "true"])
      expect(codes(found(ir(hook(command)), need))).toEqual(["policy/missing-component"]);
    expect(codes(found(ir({ ...hook("secret-scan"), layer: "local" }), need))).toEqual([
      "policy/missing-component",
    ]);
    expect(codes(found(ir(), need, []))).toEqual(["policy/missing-component"]);
  });

  it("says what it could not check", () => {
    const result = found(
      ir(),
      `policy:
  permissions: { deny: ["Bash(curl *)"] }
  require:
    - { kind: hook, name: secret-scan, vendors: [claude-code] }
    - { kind: hook, name: other }`,
      [{ id: "x", kinds: ["skill"] }],
    );
    expect(result.findings.map((f) => [f.code, f.subject, f.source.range[0]])).toEqual([
      ["policy/not-checked", "x:Bash(curl *)", 2],
      ["policy/not-checked", "x:hook:other", 5],
    ]);
  });

  it("gives the reason of the vendor, for a breach what settles it", () => {
    const yaml = `policy: { permissions: { deny: ["Bash(curl *)", "Bash(rm *)"] } }`;
    const { findings } = found(ir(), yaml, [
      {
        id: "x",
        permissions: {
          grants: [
            {
              denied: "Bash(curl *)",
              by: "mode",
              digest: ruleDigest("m"),
              settledBy: "A strict rule",
            },
          ],
          unread: [],
          unsure: [
            { denied: "Bash(rm *)", reason: "the sandbox decides", recommendation: "Decide." },
          ],
        },
      },
    ]);
    expect(findings.map((f) => [f.code, f.subject])).toEqual([
      ["policy/permission", ruleDigest("m")],
      ["policy/not-checked", "x:Bash(rm *)"],
    ]);
    expect(findings[0]?.recommendation).toContain("A strict rule settles it");
    expect(findings[1]).toMatchObject({
      message: "not checked: whether x allows Bash(rm *); the sandbox decides",
      recommendation: "Decide.",
    });
  });

  it("refuses a config that would check nothing", () => {
    for (const yaml of [
      "policy: { mcp_server: { allow: [] } }",
      "policy: { mcp_servers: { allow: [playwright] } }",
      "policy: { require: [{ kind: rule, name: x }] }",
      "policy: { permissions: { deny: Bash } }",
    ])
      expect(() => config(yaml)).toThrow(/config\.yaml: policy/);
  });
});

describe("exceptions", () => {
  const graph = ir(server("playwright", { command: "npx", args: ["@playwright/mcp"] }));
  const except = (entry: string) => `lint: { exceptions: [${entry}] }`;
  const pin = "rule: security/unpinned-mcp-package, component: mcpServer:playwright";

  it("accept a finding with a reason until a day", () => {
    const yaml = except(`{ ${pin}, reason: trial, until: 2027-03-01 }`);
    const before = found(graph, yaml);
    expect(before.findings).toEqual([]);
    expect(before.accepted.map((f) => [f.code, f.reason, f.until])).toEqual([
      ["security/unpinned-mcp-package", "trial", "2027-03-01"],
    ]);
    const after = found(graph, yaml, [], "2027-03-01");
    expect(codes(after).sort()).toEqual(["exceptions/expired", "security/unpinned-mcp-package"]);
    expect(after.accepted).toEqual([]);
  });

  it("are told when they match nothing", () => {
    expect(codes(found(ir(), except(`{ ${pin}, reason: trial }`)))).toEqual(["exceptions/unused"]);
    const file = "{ rule: security/unpinned-mcp-package, file: .mcp.json, reason: trial }";
    expect(codes(found(graph, except(file)))).toEqual([]);
  });

  it("name a server by what it is, and a permission by its rule", () => {
    const yaml = (component: string) =>
      `policy: { mcp_servers: { allow: [] } }
lint:
  rules: { security/unpinned-mcp-package: off }
  exceptions: [{ rule: policy/mcp-server, component: "${component}", reason: trial }]`;
    expect(codes(found(graph, yaml("npm:@playwright/mcp")))).toEqual([]);
    expect(codes(found(graph, yaml("npm:other")))).toEqual([
      "policy/mcp-server",
      "exceptions/unused",
    ]);
    for (const component of ["mcpServer:playwright", "npm:*"])
      expect(() => config(yaml(component))).toThrow(/lint\.exceptions\.0/);

    const rule = "Bash(curl https://docs.example/*)";
    const granted: LintVendor = {
      ...claude,
      permissions: {
        unread: [],
        grants: [rule, "Bash"].map((text) => ({
          denied: "Bash(curl *)",
          by: "rule",
          digest: ruleDigest(text),
          source: { file: ".claude/settings.json", range: [1, 1] },
        })),
      },
    };
    const result = found(
      ir(),
      `policy: { permissions: { deny: ["Bash(curl *)"] } }
lint: { exceptions: [{ rule: policy/permission, component: "${rule}", reason: docs }] }`,
      [granted],
    );
    expect(result.findings.map((f) => f.subject)).toEqual([ruleDigest("Bash")]);
    expect(result.accepted).toHaveLength(1);
  });

  it("need a rule, a reason, a target and a real day", () => {
    for (const entry of [
      `{ ${pin} }`,
      `{ ${pin}, reason: " " }`,
      `{ ${pin}, reason: x, until: 2027-02-30 }`,
      "{ rule: security/unpinned-mcp-package, reason: x }",
      "{ rule: security/nothing, component: a, reason: x }",
      "{ rule: exceptions/unused, component: a, reason: x }",
    ])
      expect(() => config(except(entry))).toThrow(/lint\.exceptions/);
  });
});

describe("a shared config", () => {
  const source = `https://x.example/p#${"a".repeat(40)}`;
  const own = (yaml: string) =>
    parseWithShared(`extends: ${source}\n${yaml}`, {
      source,
      policy: {
        mcp_servers: { allow: ["npm:@acme/*", "npm:git"] },
        permissions: { deny: ["Bash"] },
      },
      lint: { rules: { "context/duplicate-rule": "error" } },
    });

  it("can be made stricter, and what is looser is told", () => {
    const mcp = (name: string) => server(name, { command: "npx", args: [name] });
    const strict = lintConfig(own('policy: { mcp_servers: { allow: ["npm:git", "npm:mine"] } }'));
    const result = judge(ir(mcp("git"), mcp("mine"), mcp("@acme/x")), strict);
    expect(
      result.findings.filter((f) => f.code === "policy/mcp-server").map((f) => f.subject),
    ).toEqual(["npm:@acme/x", "npm:mine"]);

    const loose = lintConfig(
      own(
        "lint: { rules: { context/duplicate-rule: info, policy/permission: off, triggers/short-description: off } }",
      ),
    );
    expect(
      judge(ir(), loose)
        .findings.filter((f) => f.code === "policy/looser-rule")
        .map((f) => [f.subject, f.source.range[0]]),
    ).toEqual([
      ["context/duplicate-rule", 2],
      ["policy/permission", 2],
    ]);
    expect(() => lintConfig(own("lint: { rules: { policy/looser-rule: off } }"))).toThrow(
      /looser-rule/,
    );
  });

  it("names itself when it is wrong", () => {
    expect(() =>
      lintConfig(parseWithShared(`extends: ${source}`, { source, policy: { x: 1 } })),
    ).toThrow(/shared\.yaml: policy/);
  });
});

describe("policyChanges", () => {
  it("names every change of rules, exceptions and policy", () => {
    const before = config(`policy: { mcp_servers: { allow: ["npm:a"] } }
lint:
  exceptions: [{ rule: context/duplicate-rule, file: a.md, reason: x }]`);
    const after = config(`policy: { mcp_servers: { allow: ["npm:a", "npm:b"] } }
lint:
  rules: { security/remote-script-hook: off }
  exceptions: [{ rule: context/duplicate-rule, file: b.md, reason: y }]`);
    expect(policyChanges(before, before)).toEqual([]);
    expect(policyChanges(before, after)).toEqual([
      "rule security/remote-script-hook: off instead of the default",
      "exception added: context/duplicate-rule for b.md: y",
      "exception removed: context/duplicate-rule for a.md",
      "allowed MCP servers: [npm:a, npm:b] instead of [npm:a]",
    ]);
  });
});
