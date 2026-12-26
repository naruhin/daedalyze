import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { reviewHashes } from "../src/hook-review.ts";
import { adapter } from "../src/index.ts";

const bases: string[] = [];
afterEach(async () => {
  for (const base of bases.splice(0)) await rm(base, { recursive: true, force: true });
});

/** `files` start with `repo/` or `home/`; `{root}` stands for the repository. */
async function place(files: Record<string, string>) {
  const base = await mkdtemp(join(tmpdir(), "dz-user-"));
  bases.push(base);
  const at = { root: join(base, "repo"), homeDir: join(base, "home") };
  for (const [file, text] of Object.entries({ "repo/x": "", ...files })) {
    await mkdir(dirname(join(base, file)), { recursive: true });
    await writeFile(join(base, file), text.replaceAll("{root}", at.root));
  }
  const ir = await adapter.parse(at, ["user", "project"]);
  const node = (id: string) => ir.nodes.find((n) => n.id === `codex:${id}`);
  return { at, ir, node };
}

const HOOK = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "x" }] }] } });

// What loads is compared with a real Codex in `reality.test.ts`.
describe("codex: the user layer", () => {
  it("keeps secrets of the user's config out of the IR", async () => {
    const { ir, node } = await place({
      "home/.codex/auth.json": '{"token": "SECRET-auth"}',
      "home/.codex/config.toml": [
        'experimental_bearer_token = "SECRET-top"',
        "[mcp_servers.db]",
        'command = "db"',
        'args = ["--api-key", "SECRET-arg"]',
        "startup_timeout_sec = 5",
        'enabled_tools = ["read"]',
        'bearer_token = "SECRET-bearer"',
        "[mcp_servers.db.env]",
        'TOKEN = "SECRET-env"',
        "[mcp_servers.web]",
        'url = "https://u:SECRET-pass@example.com/mcp?key=SECRET-query"',
        "[mcp_servers.web.http_headers]",
        'Authorization = "SECRET-header"',
        "[model_providers.p]",
        'api_key = "SECRET-provider"',
      ].join("\n"),
      "home/.codex/agents/a.toml": [
        'name = "a"',
        'description = "A"',
        'developer_instructions = "Work"',
        "[mcp_servers.db.env]",
        'TOKEN = "SECRET-agent"',
      ].join("\n"),
      "repo/.codex/config.toml": '[mcp_servers.db]\nargs = ["project"]\n',
    });
    expect(JSON.stringify(ir)).not.toContain("SECRET");
    expect(node("mcpServer:project:db")).toMatchObject({
      command: "db",
      args: ["project"],
      raw: { env: { TOKEN: "<redacted>" }, startup_timeout_sec: 5, enabled_tools: ["read"] },
      ext: { mergedFrom: ["~/.codex/config.toml", ".codex/config.toml"] },
    });
    expect(node("mcpServer:user:db")).toMatchObject({ ext: { notLoaded: "overridden" } });
    expect(node("mcpServer:user:web")).toMatchObject({ url: "https://example.com/mcp" });
  });

  it("says which hooks wait for a review", async () => {
    const raw = { type: "command", command: "x" };
    const hash = reviewHashes({ rawEvent: "Stop", raw })?.hashes[0];
    const other = { type: "command", command: "y" };
    const state = (key: string, lines: string) => `[hooks.state.'${key}']\n${lines}\n`;
    const file = join("{root}", ".codex", "hooks.json");
    const files = {
      "repo/.codex/hooks.json": JSON.stringify({
        hooks: { Stop: [{ hooks: [raw, other, raw, raw] }], PreToolUse: [{ hooks: [other] }] },
      }),
      "home/.codex/config.toml": [
        state(`${file}:stop:0:0`, `trusted_hash = "${hash}"`),
        state(`${file}:stop:0:1`, `trusted_hash = "${hash}"`),
        state(`${file}:stop:0:3`, "enabled = false"),
      ].join(""),
    };
    const { at, node } = await place(files);
    const approvals = [0, 1, 2].map((i) => node(`hook:project:Stop:*:0.${i}`)?.ext?.approval);
    expect(approvals).toEqual(["given", "changed", "missing"]);
    const found = await adapter.diagnose?.(at, ["user", "project"]);
    expect(found?.map((d) => [d.code, d.message])).toEqual([
      [
        "hook-not-approved",
        "2 hooks of .codex/hooks.json wait for your approval, so Codex does not run them: PreToolUse:*:0.0, Stop:*:0.2",
      ],
      [
        "hook-not-approved",
        "1 hook of .codex/hooks.json changed after you approved it, so Codex does not run it: Stop:*:0.1",
      ],
    ]);

    // Without the user's config nothing is claimed.
    const alone = await adapter.parse(at);
    const hooks = alone.nodes.filter((n) => n.kind === "hook");
    expect(new Set(hooks.map((n) => n.ext?.approval))).toEqual(new Set(["unknown"]));
    expect(await adapter.diagnose?.(at)).toEqual([]);
  });

  it("says of a hook of a plugin only what the config settles", async () => {
    const raw = { type: "command", command: "x" };
    const hash = reviewHashes({ rawEvent: "Stop", raw })?.hashes[0];
    const state = (at: string, line: string) =>
      `[hooks.state."p@m:hooks/hooks.json:stop:0:${at}"]\n${line}\n`;
    const plugin = "home/.codex/plugins/cache/m/p/1.0.0";
    const { node } = await place({
      [`${plugin}/.codex-plugin/plugin.json`]: '{"name": "p", "version": "1.0.0"}',
      [`${plugin}/hooks/hooks.json`]: JSON.stringify({
        hooks: { Stop: [{ hooks: [raw, raw, raw, raw] }] },
      }),
      "home/.codex/config.toml": [
        '[plugins."p@m"]\nenabled = true\n',
        // Its files may have changed since, which is not looked at.
        state("0", `trusted_hash = "${hash}"`),
        state("1", 'trusted_hash = "sha256:0"'),
        state("2", "enabled = false"),
      ].join(""),
    });
    const hooks = [0, 1, 2, 3].map((i) => node(`hook:plugin:p:Stop:*:0.${i}`));
    expect(hooks.map((h) => h?.ext?.approval)).toEqual([
      "unknown",
      "changed",
      "missing",
      "missing",
    ]);
    expect(hooks[2]?.ext?.notLoaded).toBe("disabled");
  });

  it("does not follow an agent of the config to a file that stays closed", async () => {
    const { ir, node } = await place({
      "home/.codex/auth.json": 'developer_instructions = "SECRET"',
      "home/.codex/config.toml":
        '[agents.a]\ndescription = "A"\nconfig_file = "auth.json"\n[agents.b]\ndescription = "B"\nconfig_file = "../../repo/x"\n',
    });
    expect(JSON.stringify(ir)).not.toContain("SECRET");
    expect(node("agent:user:a")?.source.file).toBe("~/.codex/config.toml");
    expect(node("agent:user:b")?.source.file).toBe("~/.codex/config.toml");
  });

  it("shows what an untrusted project has, as not loaded", async () => {
    const { node } = await place({
      "home/.codex/config.toml":
        '[mcp_servers.db]\ncommand = "user"\n[projects.\'{root}\']\ntrust_level = "untrusted"\n',
      "repo/AGENTS.md": "- Always test.",
      "repo/.codex/hooks.json": HOOK,
      "repo/.codex/config.toml": '[mcp_servers.db]\ncommand = "project"\n',
      "repo/.codex/agents/a.toml":
        'name = "a"\ndescription = "A"\ndeveloper_instructions = "Work"\n',
    });
    for (const id of [
      "instruction:project:AGENTS.md",
      "hook:project:Stop:*:0.0",
      "mcpServer:project:db",
      "agent:project:a",
    ])
      expect(node(id), id).toMatchObject({ load: "never", ext: { notLoaded: "untrusted" } });
    expect(node("mcpServer:user:db")).toMatchObject({ load: "always", command: "user" });
  });

  it("takes a project without an entry as trusted: Codex asks at the first start", async () => {
    const { node } = await place({
      "home/.codex/config.toml": '[projects."/somewhere/else"]\ntrust_level = "untrusted"\n',
      "repo/.codex/config.toml": '[mcp_servers.db]\ncommand = "project"\n',
    });
    expect(node("mcpServer:project:db")?.load).toBe("always");
  });

  it("marks the skills that come with Codex, unless they are switched off", async () => {
    const skill = "---\nname: maker\ndescription: Makes\n---\n";
    const files = { "home/.codex/skills/.system/maker/SKILL.md": skill };
    expect((await place(files)).node("skill:user:maker")?.ext).toEqual({ bundled: true });
    const off = { "home/.codex/config.toml": "[skills.bundled]\nenabled = false\n" };
    expect((await place({ ...files, ...off })).node("skill:user:maker")).toBeUndefined();
  });

  it("reads nothing of the home directory without the layer", async () => {
    const { at } = await place({
      "home/.codex/AGENTS.md": "I am the user",
      "home/.codex/hooks.json": HOOK,
    });
    expect((await adapter.parse(at)).nodes).toEqual([]);
  });

  it("does not write to the home directory", async () => {
    const { at, ir } = await place({ "home/.codex/hooks.json": HOOK });
    const ops = [{ op: "remove" as const, id: ir.nodes[0]?.id ?? "" }];
    expect(await adapter.write?.(ir, { ops }, at)).toHaveProperty("refused");
  });
});
