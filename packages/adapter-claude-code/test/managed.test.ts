import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { conformanceSuite } from "@daedalyze/adapter-kit/conformance";
import type { HarnessIR } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/managed");
const layers = ["managed", "user", "project", "local"] as const;

conformanceSuite(adapter, { fixture, layers: [...layers] });

const repo = (managed = join(fixture, "managed")) => ({
  root: join(fixture, "repo"),
  homeDir: join(fixture, "home"),
  managedDirs: { "claude-code": managed },
});
const node = (ir: HarnessIR, id: string) => {
  const found = ir.nodes.find((n) => n.id === `claude-code:${id}`);
  if (!found) throw new Error(`no node ${id}`);
  return found;
};
const overrides = (ir: HarnessIR) =>
  ir.edges
    .filter((e) => e.type === "overrides")
    .map((e) => `${e.from} > ${e.to}`.replaceAll("claude-code:", ""))
    .sort();

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** The fixture's managed directory with some files replaced. */
function managedWith(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "dz-managed-"));
  temps.push(dir);
  cpSync(join(fixture, "managed"), dir, { recursive: true });
  for (const [file, content] of Object.entries(files))
    writeFileSync(join(dir, file), JSON.stringify(content));
  return dir;
}

describe("claude-code managed layer", () => {
  it("loads managed instructions at start, from the file and from claudeMd", async () => {
    const ir = await adapter.parse(repo(), [...layers]);
    const start = adapter.resolveContext(ir, { phase: "session-start" }).map((i) => i.nodeId);
    const inline = "instruction:managed:managed:claude-code/managed-settings.json#claudeMd";
    expect(start).toContain("claude-code:instruction:managed:managed:claude-code/CLAUDE.md");
    expect(start).toContain(`claude-code:${inline}`);
    expect(node(ir, inline).source.range).toEqual([4, 4]);
    expect(
      ir.nodes.some((n) => n.kind === "rule" && n.text === "Always run make lint before a push."),
    ).toBe(true);
  });

  it("merges managed-settings.d over managed-settings.json", async () => {
    const ir = await adapter.parse(repo(), [...layers]);
    const commands = ir.nodes.flatMap((n) =>
      n.kind === "hook" && n.layer === "managed" && n.handler.type === "command"
        ? [n.handler.command]
        : [],
    );
    expect(commands.sort()).toEqual(["/opt/acme/audit", "/opt/acme/guard"]);
    expect(node(ir, "mcpServer:managed:search")).toMatchObject({
      url: "https://search.example.com/mcp",
      source: { file: "managed:claude-code/managed-settings.d/10-search.json" },
    });
  });

  it("keeps hooks of other layers out under allowManagedHooksOnly", async () => {
    const ir = await adapter.parse(repo(), [...layers]);
    expect(node(ir, "hook:project:Stop:*:0.0").ext).toMatchObject({
      notLoaded: "managed-hooks-only",
    });
    expect(node(ir, "hook:managed:PreToolUse:Bash:0.0").ext?.notLoaded).toBeUndefined();
  });

  it("leaves only managed servers under managed-mcp.json", async () => {
    const without = await adapter.parse(repo(), [...layers]);
    expect(node(without, "mcpServer:project:docs").load).toBe("always");
    const dir = managedWith({
      "managed-mcp.json": { mcpServers: { search: { command: "acme-search" } } },
    });
    const ir = await adapter.parse(repo(dir), [...layers]);
    expect(node(ir, "mcpServer:project:docs")).toMatchObject({
      load: "never",
      ext: { notLoaded: "managed-mcp" },
    });
    // The file's entry wins over managedMcpServers of the same name.
    expect(node(ir, "mcpServer:managed:search")).toMatchObject({ command: "acme-search" });
  });

  it("closes the surfaces named in strictPluginOnlyCustomization", async () => {
    const dir = managedWith({
      "managed-settings.json": { strictPluginOnlyCustomization: ["skills", "mcp"] },
    });
    const ir = await adapter.parse(repo(dir), [...layers]);
    const closed = ir.nodes
      .filter((n) => n.ext?.notLoaded === "managed-plugin-only")
      .map((n) => n.kind);
    expect([...new Set(closed)].sort()).toEqual(["command", "mcpServer", "skill"]);
    expect(node(ir, "skill:managed:deploy").load).toBe("on-invoke");
    expect(node(ir, "hook:project:Stop:*:0.0").ext?.notLoaded).toBeUndefined();
  });

  it("keeps managed instructions for an agent with omitClaudeMd", async () => {
    const ir = await adapter.parse(repo(), [...layers]);
    const planner = node(ir, "agent:project:planner");
    planner.raw = { ...(planner.raw as object), omitClaudeMd: true };
    const layersIn = adapter
      .resolveContext(ir, { phase: "session-start", agent: "planner" })
      .map((i) => ir.nodes.find((n) => n.id === i.nodeId))
      .flatMap((n) => (n?.kind === "instruction" ? [n.layer] : []));
    expect([...new Set(layersIn)]).toEqual(["managed"]);
  });

  it("reads nothing without the layer or without a directory for it", async () => {
    const off = await adapter.parse(repo(), ["user", "project", "local"]);
    const { managedDirs: _, ...bare } = repo();
    const nowhere = await adapter.parse(bare, [...layers]);
    for (const ir of [off, nowhere])
      expect(ir.nodes.some((n) => n.layer === "managed")).toBe(false);
  });

  it("never copies env, header values or hidden files", () => {
    const golden = readFileSync(join(fixture, "expected/claude-code.ir.json"), "utf8");
    expect(golden).not.toContain("DECOY");
  });
});

describe("claude-code overrides between layers", () => {
  it("links same-named components from the strongest down and loads only the first", async () => {
    const ir = await adapter.parse(repo(), [...layers]);
    expect(overrides(ir)).toEqual([
      "agent:managed:reviewer > agent:project:reviewer",
      "agent:project:planner > agent:user:planner",
      "plugin:managed:audit@acme-tools > plugin:project:audit@acme-tools",
      "skill:managed:deploy > skill:user:deploy",
      "skill:project:lint-fix > command:project:lint-fix",
      "skill:user:deploy > skill:project:deploy",
    ]);
    expect(node(ir, "skill:project:deploy")).toMatchObject({
      load: "never",
      ext: { notLoaded: "overridden", overriddenBy: "claude-code:skill:managed:deploy" },
    });
    const start = adapter.resolveContext(ir, { phase: "session-start" }).map((i) => i.nodeId);
    expect(start.filter((id) => id.endsWith(":deploy"))).toEqual([
      "claude-code:skill:managed:deploy",
    ]);
  });

  it("prefers the user's skill and the project's agent without a policy", async () => {
    const ir = await adapter.parse(repo(), ["user", "project", "local"]);
    expect(node(ir, "skill:user:deploy").load).toBe("on-invoke");
    expect(node(ir, "skill:project:deploy").load).toBe("never");
    expect(node(ir, "agent:project:planner").load).toBe("on-invoke");
    expect(node(ir, "agent:user:planner").load).toBe("never");
  });
});
