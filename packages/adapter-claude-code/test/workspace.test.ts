import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { conformanceSuite } from "@daedalyze/adapter-kit/conformance";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/workspace");
const layers = ["user", "project", "local"] as const;

conformanceSuite(adapter, { fixture, layers: [...layers] });

const repoAt = (launchDir?: string) => ({
  root: join(fixture, "repo"),
  homeDir: join(fixture, "home"),
  ...(launchDir ? { launchDir } : {}),
});
const find = (ir: HarnessIR, id: string): IRNode | undefined => ir.nodes.find((n) => n.id === id);

describe("claude-code on a workspace of several projects", () => {
  it("loads nested CLAUDE.md, rules and skills only for paths in their project", async () => {
    const ir = await adapter.parse(repoAt(), [...layers]);
    expect(find(ir, "claude-code:instruction:project:shop-api/CLAUDE.md")).toMatchObject({
      load: "conditional",
      scope: { paths: ["shop-api/**"] },
    });
    expect(find(ir, "claude-code:skill:project:shop-api:deploy-api")).toMatchObject({
      load: "conditional",
      scope: { paths: ["shop-api/**"] },
    });
    expect(
      find(ir, "claude-code:instruction:project:shop-api/.claude/rules/handlers.md"),
    ).toMatchObject({ load: "conditional", scope: { paths: ["shop-api/src/handlers/**"] } });

    const start = adapter.resolveContext(ir, { phase: "session-start" }).map((i) => i.nodeId);
    expect(start).toContain("claude-code:skill:project:workspace-help");
    expect(start).not.toContain("claude-code:skill:project:shop-api:deploy-api");

    const inApi = adapter.resolveContext(ir, {
      phase: "file-access",
      path: "shop-api/src/handlers/orders.ts",
    });
    expect(
      inApi.find((i) => i.nodeId === "claude-code:skill:project:shop-api:deploy-api")?.part,
    ).toBe("metadata");
    expect(inApi.map((i) => i.nodeId)).toContain(
      "claude-code:instruction:project:shop-api/.claude/rules/handlers.md",
    );
  });

  it("does not read nested agents or settings unless launched there", async () => {
    const ir = await adapter.parse(repoAt(), [...layers]);
    expect(ir.nodes.some((n) => n.source.file.startsWith("shop-api/.claude/agents/"))).toBe(false);
    expect(ir.nodes.some((n) => n.source.file === "shop-api/.claude/settings.json")).toBe(false);
  });

  it("changes load modes when launched inside a nested project", async () => {
    const ir = await adapter.parse(repoAt("shop-api"), [...layers]);
    expect(find(ir, "claude-code:instruction:project:CLAUDE.md")?.load).toBe("always");
    expect(find(ir, "claude-code:instruction:project:shop-api/CLAUDE.md")?.load).toBe("always");
    const skill = find(ir, "claude-code:skill:project:shop-api:deploy-api");
    expect(skill?.load).toBe("on-invoke");
    expect(skill?.scope).toBeUndefined();
    expect(find(ir, "claude-code:skill:project:workspace-help")?.load).toBe("on-invoke");
    expect(find(ir, "claude-code:agent:project:shop-api:api-reviewer")?.load).toBe("on-invoke");
    expect(
      ir.nodes.some((n) => n.kind === "hook" && n.source.file === "shop-api/.claude/settings.json"),
    ).toBe(true);
    // A sibling project is neither on the launch path nor below it.
    expect(find(ir, "claude-code:instruction:project:shop-web/CLAUDE.md")).toBeUndefined();
    // User rules are relative to the launch directory.
    expect(find(ir, "claude-code:instruction:user:~/.claude/rules/typescript.md")?.scope).toEqual({
      paths: ["shop-api/**/*.ts"],
    });
  });

  it("reads the user layer from homeDir and lists plugins", async () => {
    const ir = await adapter.parse(repoAt(), [...layers]);
    const user = ir.nodes.filter((n) => n.layer === "user" && n.kind !== "rule");
    expect(user.map((n) => `${n.kind} ${n.name}`).sort()).toEqual([
      "hook Stop:*:0.0",
      "instruction ~/.claude/CLAUDE.md",
      "instruction ~/.claude/rules/typescript.md",
      "plugin formatter@acme-tools",
      "plugin legacy-lint@acme-tools",
      "skill personal-notes",
    ]);
    expect(find(ir, "claude-code:plugin:user:formatter@acme-tools")).toMatchObject({
      version: "1.4.0",
      ext: { enabled: true },
    });
    expect(user.every((n) => n.source.file.startsWith("~/.claude/"))).toBe(true);
  });

  it("opens enabled plugins from their installed copy", async () => {
    const ir = await adapter.parse(repoAt(), [...layers]);
    const inPlugin = ir.nodes.filter((n) => n.layer === "plugin");
    expect(inPlugin.map((n) => n.id).sort()).toEqual([
      "claude-code:agent:plugin:formatter:style-reviewer",
      "claude-code:command:plugin:formatter:format",
      "claude-code:hook:plugin:formatter:PostToolUse:Write|Edit:0.0",
      "claude-code:hook:plugin:formatter:SessionStart:*:0.0",
      "claude-code:mcpServer:plugin:plugin_formatter_prettier",
      "claude-code:mcpServer:plugin:plugin_formatter_style-db",
      "claude-code:skill:plugin:formatter:format-code",
      "claude-code:skill:plugin:formatter:style-guide",
    ]);
    const root = "~/.claude/plugins/cache/acme-tools/formatter/1.4.0";
    expect(inPlugin.every((n) => n.source.file.startsWith(`${root}/`))).toBe(true);
    const contained = ir.edges
      .filter(
        (e) => e.type === "contains" && e.from === "claude-code:plugin:user:formatter@acme-tools",
      )
      .map((e) => e.to);
    expect(contained.sort()).toEqual(inPlugin.map((n) => n.id).sort());
    // The disabled plugin is installed too, but not read.
    expect(JSON.stringify(ir)).not.toContain("old-lint");
    // A manifest path that leaves the plugin directory is ignored.
    expect(find(ir, "claude-code:skill:plugin:formatter:personal-notes")).toBeUndefined();
    // Skills of a plugin are listed at session start like any other skill.
    const start = adapter.resolveContext(ir, { phase: "session-start" }).map((i) => i.nodeId);
    expect(start).toContain("claude-code:skill:plugin:formatter:format-code");
  });

  it("does not open plugins without the user layer", async () => {
    const ir = await adapter.parse(repoAt(), ["project", "local"]);
    expect(ir.nodes.some((n) => n.layer === "plugin")).toBe(false);
  });

  it("skips the user layer unless asked", async () => {
    const ir = await adapter.parse(repoAt());
    expect(ir.nodes.some((n) => n.layer === "user")).toBe(false);
  });

  it("never reads credentials, history, projects or sessions", async () => {
    const ir = await adapter.parse(repoAt(), [...layers]);
    const dump = JSON.stringify(ir);
    expect(dump).not.toMatch(/DECOY|credentials|history\.jsonl|projects\/|sessions\//);
    const golden = readFileSync(join(fixture, "expected/claude-code.ir.json"), "utf8");
    expect(golden).not.toMatch(/DECOY/);
  });
});

/** A variable reference, kept as is by the redaction. */
const REGION_REF = ["$", "{REGION}"].join("");

describe("claude-code MCP servers in ~/.claude.json", () => {
  const basic = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo");
  const home = mkdtempSync(join(tmpdir(), "dz-claude-json-"));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  // Account data and literal secrets that must never reach the IR.
  const privateText = [
    "someone@example.com",
    "sk-live-0123456789abcdefghijklmnop",
    "hunter2-password",
    "q=private-query",
    "lastPrompt-text",
    "AbCdEfGhIjKlMnOpQrStUvWxYz012345",
  ];
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify(
      {
        oauthAccount: { emailAddress: "someone@example.com" },
        mcpServers: {
          voice: {
            command: "npx",
            args: ["-y", "@example/voice-mcp", "--api-key", "hunter2-password"],
            env: { VOICE_API_KEY: "sk-live-0123456789abcdefghijklmnop", REGION: REGION_REF },
          },
          docs: {
            type: "http",
            url: "https://user:pw@docs.example.com/mcp?q=private-query",
            headers: { Authorization: "Bearer AbCdEfGhIjKlMnOpQrStUvWxYz012345" },
          },
        },
        projects: {
          [basic.replace(/\\/g, "/")]: {
            lastPrompt: "lastPrompt-text",
            mcpServers: {
              scratch: { command: "node", args: ["AbCdEfGhIjKlMnOpQrStUvWxYz012345"] },
            },
            disabledMcpjsonServers: ["tracker"],
          },
          "/elsewhere": { mcpServers: { other: { command: "x" } } },
        },
      },
      null,
      2,
    ),
  );

  it("reads user and local scope servers, redacted, only with the user layer", async () => {
    const ir = await adapter.parse({ root: basic, homeDir: home }, [...layers]);
    const servers = ir.nodes.filter((n) => n.kind === "mcpServer");
    expect(servers.map((n) => n.id).sort()).toEqual([
      "claude-code:mcpServer:local:scratch",
      "claude-code:mcpServer:project:tracker",
      "claude-code:mcpServer:user:docs",
      "claude-code:mcpServer:user:voice",
    ]);
    expect(find(ir, "claude-code:mcpServer:user:voice")).toMatchObject({
      source: { file: "~/.claude.json" },
      args: ["-y", "@example/voice-mcp", "--api-key", "<redacted>"],
      raw: { env: { VOICE_API_KEY: "<redacted>", REGION: REGION_REF } },
    });
    expect(find(ir, "claude-code:mcpServer:user:docs")).toMatchObject({
      transport: "http",
      url: "https://docs.example.com/mcp",
    });
    const text = JSON.stringify(ir);
    for (const secret of privateText) expect(text).not.toContain(secret);

    const projectOnly = await adapter.parse({ root: basic, homeDir: home }, ["project", "local"]);
    expect(projectOnly.nodes.filter((n) => n.kind === "mcpServer").map((n) => n.name)).toEqual([
      "tracker",
    ]);
  });

  it("marks .mcp.json servers turned off for the directory as never loaded", async () => {
    const ir = await adapter.parse({ root: basic, homeDir: home }, [...layers]);
    expect(find(ir, "claude-code:mcpServer:project:tracker")?.load).toBe("never");
  });
});
