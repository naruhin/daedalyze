import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { conformanceSuite } from "@daedalyze/adapter-kit/conformance";
import { describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic");

conformanceSuite(adapter, { fixture });

describe("codex specifics on fixture basic", () => {
  const repo = { root: join(fixture, "repo") };

  it("never loads an AGENTS.md below the launch directory", async () => {
    const ir = await adapter.parse(repo);
    const nested = "codex:instruction:project:src/api/AGENTS.md";
    expect(ir.nodes.find((node) => node.id === nested)).toMatchObject({
      load: "never",
      ext: { notLoaded: "below-launch-dir" },
    });

    const atStart = adapter.resolveContext(ir, { phase: "session-start" }).map((i) => i.nodeId);
    expect(atStart).toContain("codex:instruction:project:AGENTS.md");
    expect(atStart).not.toContain(nested);
    const inApi = adapter.resolveContext(ir, { phase: "file-access", path: "src/api/users.ts" });
    expect(inApi.map((i) => i.nodeId)).not.toContain(nested);
  });

  it("loads the AGENTS.md of every directory from the root to the launch directory", async () => {
    const ir = await adapter.parse({ ...repo, launchDir: "src/api" });
    for (const file of ["AGENTS.md", "src/api/AGENTS.md"]) {
      expect(ir.nodes.find((node) => node.id === `codex:instruction:project:${file}`)?.load).toBe(
        "always",
      );
    }
  });

  it("reads agents from TOML and keeps vendor fields in raw", async () => {
    const ir = await adapter.parse(repo);
    const agent = ir.nodes.find((node) => node.id === "codex:agent:project:reviewer");
    expect(agent?.kind).toBe("agent");
    expect(agent?.raw).toMatchObject({ name: "reviewer" });
  });

  it("marks nodes defined in TOML as imprecise about their line range", async () => {
    const ir = await adapter.parse(repo);
    const server = ir.nodes.find((node) => node.kind === "mcpServer");
    expect(server?.ext).toEqual({ rangePrecision: "file" });
  });
});
