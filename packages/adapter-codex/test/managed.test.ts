import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const bases: string[] = [];
afterEach(async () => {
  for (const base of bases.splice(0)) await rm(base, { recursive: true, force: true });
});

/** `files` start with `repo/`, `home/` or `etc/`. */
async function place(files: Record<string, string>) {
  const base = await mkdtemp(join(tmpdir(), "dz-managed-"));
  bases.push(base);
  for (const [file, text] of Object.entries({ "repo/x": "", ...files })) {
    await mkdir(dirname(join(base, file)), { recursive: true });
    await writeFile(join(base, file), text);
  }
  const at = {
    root: join(base, "repo"),
    homeDir: join(base, "home"),
    managedDirs: { codex: join(base, "etc") },
  };
  const ir = await adapter.parse(at, ["managed", "user", "project"]);
  const node = (id: string) => ir.nodes.find((n) => n.id === `codex:${id}`);
  const shell = async () =>
    ((await adapter.diagnose?.(at, ["managed", "user", "project"])) ?? [])
      .filter((d) => d.code === "unrestricted-shell")
      .map((d) => d.level);
  return { at, ir, node, shell };
}

// What loads is compared with a real Codex in `reality.test.ts`.
describe("codex: the managed layer", () => {
  it("says why a component is not loaded", async () => {
    const { node } = await place({
      "repo/.codex/config.toml": '[mcp_servers.db]\ncommand = "db"\n',
      "repo/.codex/hooks.json":
        '{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "x"}]}]}}',
      "home/.codex/config.toml": '[plugins."p@m"]\nenabled = true\n',
      "etc/requirements.toml":
        "allow_managed_hooks_only = true\n[mcp_servers]\n[marketplaces]\nrestrict_to_allowed_sources = true\n",
    });
    expect(node("mcpServer:project:db")?.ext).toMatchObject({ notLoaded: "managed-mcp" });
    expect(node("hook:project:Stop:*:0.0")?.ext).toMatchObject({ notLoaded: "managed-hooks-only" });
    expect(node("plugin:user:p@m")?.ext).toMatchObject({
      enabled: false,
      disabledBy: "marketplaces",
    });
  });

  it("keeps secrets of the organization's files out of the IR", async () => {
    const { ir, node } = await place({
      "etc/config.toml":
        '[mcp_servers.db]\ncommand = "db"\n[mcp_servers.db.env]\nTOKEN = "SECRET-env"\n',
      "etc/managed_config.toml":
        '[mcp_servers.web]\nurl = "https://x.example/"\n[mcp_servers.web.http_headers]\nA = "SECRET"\n',
      "etc/requirements.toml":
        '[mcp_servers.db]\nidentity = { command = "db" }\n[otel]\nx = "SECRET"\n',
    });
    expect(JSON.stringify(ir)).not.toContain("SECRET");
    expect(node("mcpServer:managed:db")).toMatchObject({
      load: "always",
      source: { file: "managed:codex/config.toml" },
    });
  });

  it("points at the lines of the instructions in requirements.toml", async () => {
    const { ir, node } = await place({
      "etc/requirements.toml":
        'allow_managed_hooks_only = false\nadditional_developer_instructions = """\n- Always run the tests before you finish.\n"""\n\n[features]\nhooks = true\n',
    });
    const file = "managed:codex/requirements.toml";
    const source = { file, range: [2, 4] };
    expect(node(`instruction:managed:${file}#additional_developer_instructions`)).toMatchObject({
      load: "always",
      source,
    });
    expect(ir.nodes.filter((n) => n.kind === "rule")).toMatchObject([
      { text: "Always run the tests before you finish.", source },
    ]);
  });

  it("takes the limits into account for commands without a sandbox", async () => {
    const files = {
      "repo/.codex/config.toml": 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n',
    };
    const under = async (requirements: string) =>
      (await place({ ...files, "etc/requirements.toml": requirements })).shell();
    expect(await under("")).toEqual(["error"]);
    expect(await under('allowed_approval_policies = ["on-request"]\n')).toEqual(["warn"]);
    expect(await under('allowed_sandbox_modes = ["read-only"]\n')).toEqual([]);
    expect(await under('[allowed_permission_profiles]\n":workspace" = true\n')).toEqual([]);
  });

  it("reads nothing of it without the layer", async () => {
    const { at } = await place({ "etc/skills/a/SKILL.md": "---\ndescription: A\n---\n" });
    expect((await adapter.parse(at, ["user", "project"])).nodes).toEqual([]);
  });
});
