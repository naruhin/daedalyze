import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyFileEdits } from "@daedalyze/adapter-kit";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A repository launched from `app`. */
async function repo(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "dz-layers-"));
  roots.push(root);
  for (const [file, text] of Object.entries({ "app/x": "", ...files })) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  return { root, launchDir: "app" };
}
type Repo = Awaited<ReturnType<typeof repo>>;

async function remove(at: Repo, id: string): Promise<string> {
  const ops = [{ op: "remove" as const, id }];
  const result = await adapter.write?.(await adapter.parse(at), { ops }, at);
  if (!result) throw new Error("no write");
  if ("refused" in result) return result.refused.map((r) => r.reason).join("; ");
  await applyFileEdits(at.root, result.edits);
  return "written";
}

const stop = (command: string) =>
  JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command }] }] } });

describe("codex: .codex/ of several directories", () => {
  it("gives a merged MCP server one node in force, with the files it comes from", async () => {
    const at = await repo({
      ".codex/config.toml": '[mcp_servers.db]\ncommand = "db"\nargs = ["1"]\n',
      "app/.codex/config.toml": "[mcp_servers.db]\nenabled = false\n",
    });
    const { nodes, edges } = await adapter.parse(at);
    const closest = "codex:mcpServer:project:db";
    const weaker = `${closest}@.codex/config.toml`;
    expect(nodes.find((n) => n.id === closest)).toMatchObject({
      command: "db",
      load: "never",
      source: { file: "app/.codex/config.toml" },
      ext: {
        notLoaded: "disabled",
        mergedFrom: [".codex/config.toml", "app/.codex/config.toml"],
      },
    });
    expect(nodes.find((n) => n.id === weaker)).toMatchObject({
      load: "never",
      ext: { notLoaded: "overridden" },
    });
    expect(edges).toContainEqual(
      expect.objectContaining({ from: closest, to: weaker, type: "overrides" }),
    );
    for (const id of [closest, weaker])
      expect(await remove(at, id)).toContain(".codex/config.toml and app/.codex/config.toml");
  });

  it("removes a hook from the directory it is in", async () => {
    const at = await repo({
      ".codex/hooks.json": stop("one"),
      "app/.codex/hooks.json": stop("two"),
    });
    const hooks = async () =>
      (await adapter.parse(at)).nodes.filter((n) => n.kind === "hook").map((n) => n.id);
    const all = await hooks();
    const inApp = all.find((id) => id.includes(":app:")) ?? "";
    expect(all).toHaveLength(2);
    expect(await remove(at, inApp)).toBe("written");
    expect(await hooks()).toEqual(all.filter((id) => id !== inApp));
  });

  it("does not remove an agent declared in config.toml as a file", async () => {
    const at = await repo({
      ".codex/config.toml":
        '[agents.a]\ndescription = "A"\n\n[agents.b]\ndescription = "B"\nconfig_file = "gone.toml"\n',
    });
    const agents = (await adapter.parse(at)).nodes.filter((n) => n.kind === "agent");
    expect(agents.map((n) => [n.name, n.load, n.ext?.notLoaded])).toEqual([
      ["a", "on-invoke", undefined],
      ["b", "never", "missing-file"],
    ]);
    expect(await remove(at, agents[0]?.id ?? "")).toContain("declared in .codex/config.toml");
  });

  it("reports every hooks.json that Codex drops", async () => {
    const at = await repo({
      ".codex/hooks.json": '{"Stop": []}',
      "app/.codex/hooks.json": `${stop("x")} // note`,
    });
    expect((await adapter.parse(at)).nodes.filter((n) => n.kind === "hook")).toEqual([]);
    const found = ((await adapter.diagnose?.(at)) ?? []).filter(
      (d) => d.code === "invalid-metadata",
    );
    expect(found.map((d) => d.source.file)).toEqual([".codex/hooks.json", "app/.codex/hooks.json"]);
  });
});
