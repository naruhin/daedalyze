import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  delete process.env.DZ_TEST_HOST;
  delete process.env.DZ_TEST_BIN;
});

const remote = (url: string) => ({ type: "http", url });
const local = (command: string, ...args: string[]) => ({ command, args });
const byUrl = (serverUrl: string) => ({ serverUrl });
const byCommand = (...serverCommand: string[]) => ({ serverCommand });
const byName = (serverName: string) => ({ serverName });

interface Files {
  servers?: Record<string, unknown>;
  project?: unknown;
  local?: unknown;
  user?: unknown;
  managed?: unknown;
  /** Other files of the test directory by path. */
  more?: Record<string, unknown>;
}
async function parse(files: Files, all = true) {
  const dir = mkdtempSync(join(tmpdir(), "dz-mcp-lists-"));
  temps.push(dir);
  const put = (path: string, content: unknown) => {
    if (content === undefined) return;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), JSON.stringify(content));
  };
  put("repo/.mcp.json", { mcpServers: files.servers ?? {} });
  put("repo/.claude/settings.json", files.project);
  put("repo/.claude/settings.local.json", files.local);
  put("home/.claude/settings.json", files.user);
  put("managed/managed-settings.json", files.managed);
  for (const [path, content] of Object.entries(files.more ?? {})) put(path, content);
  return adapter.parse(
    {
      root: join(dir, "repo"),
      homeDir: join(dir, "home"),
      managedDirs: { "claude-code": join(dir, "managed") },
    },
    all ? ["managed", "user", "project", "local"] : undefined,
  );
}
/** The answer for each server: `yes`, or why it does not load. */
async function answers(files: Files, all = true): Promise<Record<string, unknown>> {
  const ir = await parse(files, all);
  return Object.fromEntries(
    ir.nodes.flatMap((n) => {
      if (n.kind !== "mcpServer") return [];
      expect(n.load === "never").toBe(n.ext?.notLoaded !== undefined);
      return [[n.name, n.ext?.notLoaded ?? "yes"]];
    }),
  );
}
const one = async (server: unknown, managed: object, name = "it") =>
  (await answers({ servers: { [name]: server }, managed }))[name];

describe("the allowlist of MCP servers", () => {
  const FILES = ["npx", "-y", "@modelcontextprotocol/server-filesystem", "."] as const;

  it("lets everything load when there is none, and nothing when it is empty", async () => {
    const servers = { a: remote("https://a.example.com/mcp"), b: local("b") };
    expect(await answers({ servers, managed: {} })).toEqual({ a: "yes", b: "yes" });
    expect(await answers({ servers, managed: { allowedMcpServers: [] } })).toEqual({
      a: "mcp-not-allowed",
      b: "mcp-not-allowed",
    });
  });

  it("goes by the exact command, arguments included", async () => {
    const allowedMcpServers = [byCommand(...FILES)];
    const servers = {
      same: { ...local(...FILES), env: { MODE: "x" } },
      fewer: local("npx", "@modelcontextprotocol/server-filesystem", "."),
      more: local(...FILES, "--flag"),
      remote: remote("https://a.example.com/mcp"),
    };
    expect(await answers({ servers, managed: { allowedMcpServers } })).toEqual({
      same: "yes",
      fewer: "mcp-not-allowed",
      more: "mcp-not-allowed",
      remote: "mcp-not-allowed",
    });
  });

  it("takes a name only when no entry says more about such servers", async () => {
    const allowedMcpServers = [byName("github"), byCommand(...FILES)];
    expect(await one(local("node", "server.js"), { allowedMcpServers }, "github")).toBe(
      "mcp-not-allowed",
    );
    expect(await one(remote("https://x.example.com"), { allowedMcpServers }, "github")).toBe("yes");
    expect(await one(remote("https://x.example.com"), { allowedMcpServers }, "other")).toBe(
      "mcp-not-allowed",
    );
    expect(await one(local("x"), { allowedMcpServers: [byName("github")] }, "github")).toBe("yes");
    // Not a name the allowlist may have.
    expect(await one(local("x"), { allowedMcpServers: [byName("a b")] }, "a b")).toBe(
      "mcp-not-allowed",
    );
  });

  it("adds up over all settings, unless only the managed one counts", async () => {
    const servers = { a: local("a"), b: local("b"), c: local("c"), d: local("d") };
    const lists = {
      servers,
      project: { allowedMcpServers: [byName("a")] },
      local: { allowedMcpServers: [byName("b")] },
      user: { allowedMcpServers: [byName("c")] },
    };
    const managed = { allowedMcpServers: [byName("d")] };
    expect(await answers({ ...lists, managed })).toEqual({
      a: "yes",
      b: "yes",
      c: "yes",
      d: "yes",
    });
    const no = "mcp-not-allowed";
    expect(
      await answers({ ...lists, managed: { ...managed, allowManagedMcpServersOnly: true } }),
    ).toEqual({ a: no, b: no, c: no, d: "yes" });
    // Without the user layer only what the repository says is known.
    expect(await answers(lists, false)).toEqual({ a: "yes", b: "yes", c: no, d: no });
  });

  it("does not hold what the organization deploys, except for a variable outside env", async () => {
    const managed = {
      allowedMcpServers: [],
      managedMcpServers: { search: remote("https://search.example.com/mcp") },
    };
    const more = {
      "managed/managed-mcp.json": {
        mcpServers: {
          plain: { ...local("plain"), env: { KEY: "${KEY}" } },
          open: local("${HOME}/bin/x"),
        },
      },
    };
    expect(await answers({ managed })).toEqual({ search: "yes" });
    expect(await answers({ managed, more })).toEqual({
      search: "yes",
      plain: "yes",
      open: "mcp-not-allowed",
    });
    const denied = { ...managed, deniedMcpServers: [byName("search"), byCommand("plain")] };
    expect(await answers({ managed: denied, more })).toEqual({
      search: "mcp-denied",
      plain: "mcp-denied",
      open: "mcp-not-allowed",
    });
  });
});

describe("the denylist of MCP servers", () => {
  it("beats the allowlist", async () => {
    const managed = {
      allowedMcpServers: [byUrl("https://*.example.com/*")],
      deniedMcpServers: [byUrl("https://staging.example.com/*")],
    };
    const at = (url: string) => one(remote(url), managed);
    expect(await at("https://mcp.example.com/api")).toBe("yes");
    expect(await at("https://staging.example.com/api")).toBe("mcp-denied");
    expect(await at("https://staging.example.com:8443/api")).toBe("yes");
    expect(await at("https://other.com/mcp")).toBe("mcp-not-allowed");
  });

  it("counts in all settings", async () => {
    const servers = { a: local("a"), b: local("b"), c: local("c"), d: local("d"), e: local("e") };
    expect(
      await answers({
        servers,
        project: { deniedMcpServers: [byName("a")] },
        user: { deniedMcpServers: [byName("b")] },
        managed: { deniedMcpServers: [byCommand("c")] },
        local: { deniedMcpServers: [byName("d")] },
      }),
    ).toEqual({ a: "mcp-denied", b: "mcp-denied", c: "mcp-denied", d: "mcp-denied", e: "yes" });
  });

  it("makes room for a weaker server of the same name", async () => {
    const ir = await parse({
      servers: { docs: local("bad") },
      user: { deniedMcpServers: [byCommand("bad")] },
      more: { "home/.claude.json": { mcpServers: { docs: local("good") } } },
    });
    const docs = ir.nodes.filter((n) => n.kind === "mcpServer");
    expect(docs.map((n) => `${n.layer} ${n.ext?.notLoaded}`).sort()).toEqual([
      "project mcp-denied",
      "user undefined",
    ]);
  });

  it("knows a server of a plugin by the name Claude Code gives it", async () => {
    const plugin = "home/.claude/plugins/cache/shop/tools/1.0.0";
    const files = (name: string): Files => ({
      user: { enabledPlugins: { "tools@shop": true }, deniedMcpServers: [byName(name)] },
      more: {
        "home/.claude/plugins/installed_plugins.json": {
          version: 2,
          plugins: { "tools@shop": [{ scope: "user", version: "1.0.0" }] },
        },
        [`${plugin}/.claude-plugin/plugin.json`]: { name: "tools" },
        [`${plugin}/.mcp.json`]: { mcpServers: { db: local("db") } },
      },
    });
    expect(await answers(files("plugin:tools:db"))).toEqual({ plugin_tools_db: "mcp-denied" });
    expect(await answers(files("db"))).toEqual({ plugin_tools_db: "yes" });
  });
});

describe("a server matched by its URL", () => {
  it.each([
    ["https://mcp.example.com/*", "https://mcp.example.com/a/b", true],
    ["https://mcp.example.com/*", "https://mcp.example.com:8443/a", false],
    ["https://mcp.example.com/*", "http://mcp.example.com/a", false],
    ["https://mcp.example.com", "https://mcp.example.com/any", true],
    ["https://mcp.example.com", "https://mcp.example.com:443/any", true],
    ["https://mcp.example.com:8443/*", "https://mcp.example.com:8443/a", true],
    ["https://mcp.example.com:8443/*", "https://mcp.example.com/a", false],
    ["https://mcp.example.com:*/*", "https://mcp.example.com/a", true],
    ["https://*.example.com/*", "https://a.b.example.com:9000/x", true],
    ["https://*.example.com/*", "https://example.com/x", false],
    ["http://localhost:*/*", "http://localhost:3000/mcp", true],
    ["*://mcp.example.com/*", "http://mcp.example.com/x", true],
    ["*://mcp.example.com/*", "http://mcp.example.com:81/x", false],
    ["https://Mcp.Example.com./*", "https://mcp.example.com/api", true],
    ["https://mcp.example.com/API", "https://mcp.example.com/api", false],
    ["https://mcp.example.com/api", "https://mcp.example.com/x/../api#top", true],
    ["https://mcp.example.com/x/../api", "https://mcp.example.com/api", true],
    ["https://mcp.example.com/api", "https://mcp.example.com/%61pi", false],
    ["https://mcp.example.com/api", "https://mcp.example.com/api?key=1", false],
    ["https://mcp.example.com/api?key=*", "https://mcp.example.com/api?key=1", true],
    ["https://mcp.example.com/", "https://mcp.example.com", true],
    ["https://mcp.example.com/", "https://mcp.example.com/api", false],
    ["https://mcp.example.com/*", "https://mcp.example.com.evil.net/a", false],
    ["https://mcp.example.com/*", "https://mcp.example.com@evil.net/a", false],
  ])("%s and %s: %s", async (pattern, url, fits) => {
    expect(await one(remote(url), { allowedMcpServers: [byUrl(pattern)] })).toBe(
      fits ? "yes" : "mcp-not-allowed",
    );
  });
});

it("a denied URL is denied with every query", async () => {
  const managed = { deniedMcpServers: [byUrl("https://mcp.example.com/api")] };
  expect(await one(remote("https://mcp.example.com/api?key=1"), managed)).toBe("mcp-denied");
});

describe("variables in the lists", () => {
  it("stand for the same on both sides, set or not", async () => {
    const allowedMcpServers = [byCommand("${DZ_TEST_BIN}/server", "${DZ_NONE:-x}")];
    const written = local("${DZ_TEST_BIN}/server", "x");
    expect(await one(written, { allowedMcpServers })).toBe("yes");
    process.env.DZ_TEST_BIN = "/opt";
    expect(await one(written, { allowedMcpServers })).toBe("yes");
    expect(await one(local("/opt/server", "x"), { allowedMcpServers })).toBe("yes");
    // What the organization sets goes before the shell.
    expect(
      await one(local("/acme/server", "x"), { allowedMcpServers, env: { DZ_TEST_BIN: "/acme" } }),
    ).toBe("yes");
  });

  it.each([
    ["https://${DZ_TEST_HOST}/*", "mcp.example.com", "yes"],
    ["https://mcp.${DZ_TEST_HOST}/*", "example.com", "yes"],
    ["https://mcp.example.com/${DZ_TEST_HOST}", "a/b", "yes"],
    ["${DZ_TEST_HOST}://mcp.example.com/*", "https", "yes"],
    ["${DZ_NONE:-https://mcp.example.com}/*", "", "yes"],
    // More than what fills the place: the allowlist skips the entry, the denylist does not.
    ["https://${DZ_TEST_HOST}/*", "*", "mcp-not-allowed"],
    ["https://${DZ_TEST_HOST}/*", "mcp.example.com:443", "mcp-not-allowed"],
    ["https://${DZ_TEST_HOST}", "mcp.example.com/a", "mcp-not-allowed"],
    ["https://${DZ_TEST_HOST}mcp.example.com/*", "", "mcp-not-allowed"],
    ["${DZ_TEST_HOST}/*", "https://mcp.example.com", "mcp-not-allowed"],
    ["https://mcp.example.com/${DZ_TEST_HOST}", "*", "mcp-not-allowed"],
    ["https://mcp.example.com/${DZ_TEST_HOST}", "x/../a/b", "mcp-not-allowed"],
  ])("fill a place in %s with %j: %s", async (url, value, answer) => {
    process.env.DZ_TEST_HOST = value;
    const server = remote("https://mcp.example.com/a/b");
    expect(await one(server, { allowedMcpServers: [byUrl(url)] })).toBe(answer);
    if (url !== "https://${DZ_TEST_HOST}")
      expect(await one(server, { deniedMcpServers: [byUrl(url)] })).toBe("mcp-denied");
  });

  it("of the user settings fill a server and the denylist, not the allowlist", async () => {
    const files = {
      servers: { it: local("/home/x/server") },
      user: { env: { DZ_TEST_BIN: "/home/x" } },
    };
    const list = [byCommand("${DZ_TEST_BIN}/server")];
    expect(await answers({ ...files, managed: { deniedMcpServers: list } })).toEqual({
      it: "mcp-denied",
    });
    expect(await answers({ ...files, managed: { allowedMcpServers: list } })).toEqual({
      it: "mcp-not-allowed",
    });
    const managed = { allowedMcpServers: [byCommand("/home/x/server")] };
    const servers = { it: local("${DZ_TEST_BIN}/server") };
    expect(await answers({ ...files, servers, managed })).toEqual({ it: "yes" });
  });
});

it("a secret of a server is compared, and does not enter the IR", async () => {
  const token = "hidden0hidden0hidden0hidden0";
  const ir = await parse({
    managed: { allowedMcpServers: [byCommand("srv", "--token", token)] },
    more: { "home/.claude.json": { mcpServers: { a: local("srv", "--token", token) } } },
  });
  expect(ir.nodes.find((n) => n.kind === "mcpServer")?.load).toBe("always");
  expect(JSON.stringify(ir)).not.toContain(token);
});
