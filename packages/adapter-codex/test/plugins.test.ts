import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { conformanceSuite } from "@daedalyze/adapter-kit/conformance";
import type { HarnessIR } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";
import { comparePluginVersions } from "../src/plugins.ts";

const fixture = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../../fixtures/codex-plugins",
);
const layers = ["user", "project"] as const;
const repo = { root: join(fixture, "repo"), homeDir: join(fixture, "home") };
const node = (ir: HarnessIR, id: string) => ir.nodes.find((n) => n.id === `codex:${id}`);

conformanceSuite(adapter, { fixture, layers: [...layers] });

describe("codex plugins", () => {
  it("opens the active version of enabled plugins", async () => {
    const ir = await adapter.parse(repo, [...layers]);
    const inside = ir.nodes.filter((n) => n.layer === "plugin").map((n) => `${n.kind} ${n.name}`);
    expect(inside.sort()).toEqual([
      "hook charts:SessionStart:*:0.0",
      "hook formatter:PostToolUse:apply_patch:0.0",
      "mcpServer beta",
      "mcpServer chart-data",
      "mcpServer docs",
      "mcpServer style-db",
      "skill charts:draw",
      "skill formatter:format-code",
      "skill formatter:release",
      "skill formatter:style-guide",
    ]);
    expect(node(ir, "plugin:project:formatter@acme")).toMatchObject({
      version: "1.10.0",
      ext: { enabled: true },
    });
    const start = adapter.resolveContext(ir, { phase: "session-start" }).map((i) => i.nodeId);
    expect(start).toContain("codex:skill:plugin:formatter:format-code");
  });

  it("marks catalog installs, whose state is with the account", async () => {
    const ir = await adapter.parse(repo, [...layers]);
    expect(node(ir, "plugin:user:charts@openai-curated-remote")).toMatchObject({
      version: "0.2.0",
      ext: { enabled: true, enabledOrigin: "unknown" },
    });
  });

  it("resolves clashes: config over plugin, project over user, first plugin first", async () => {
    const ir = await adapter.parse(repo, [...layers]);
    expect(ir.edges.filter((e) => e.type === "overrides")).toEqual([
      {
        type: "overrides",
        from: "codex:mcpServer:project:docs",
        to: "codex:mcpServer:plugin:docs",
      },
      {
        type: "overrides",
        from: "codex:plugin:project:formatter@acme",
        to: "codex:plugin:user:formatter@acme",
      },
    ]);
    expect(node(ir, "mcpServer:plugin:docs")?.load).toBe("never");
    expect(node(ir, "mcpServer:plugin:beta")).toMatchObject({ ext: { notLoaded: "disabled" } });
    expect(node(ir, "mcpServer:plugin:style-db")?.source.file).toContain("/charts/");
  });

  it("does not open plugins without the user layer", async () => {
    const ir = await adapter.parse(repo);
    expect(ir.nodes.filter((n) => n.kind === "plugin").map((n) => n.layer)).toEqual(["project"]);
    expect(ir.nodes.some((n) => n.layer === "plugin")).toBe(false);
  });

  it("never copies credentials, plugin data, install records or other user settings", () => {
    const golden = readFileSync(join(fixture, "expected/codex.ir.json"), "utf8");
    expect(golden).not.toContain("DECOY");
    expect(golden).toContain('"TOKEN": "<redacted>"');
  });

  it("orders versions as Codex does", () => {
    const versions = ["1.10.0", "1.9.0", "1.10.0-rc.2", "1.10.0-rc.10", "2.0.0-a"];
    expect(versions.sort(comparePluginVersions)).toEqual([
      "1.9.0",
      "1.10.0-rc.2",
      "1.10.0-rc.10",
      "1.10.0",
      "2.0.0-a",
    ]);
  });
});
