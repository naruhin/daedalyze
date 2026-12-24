import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lint, lintConfig, toSarif } from "@daedalyze/engine";
import { afterEach, describe, expect, it } from "vitest";
import { loadHarness } from "../src/host.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const CONFIG = `sources:
  - adapter: custom
    id: team
    root: .team
    entities:
      hook: { files: [hooks.json] }
      mcpServer: { files: [mcp.json] }
`;
const json = (value: unknown) => JSON.stringify(value, null, 2);
const servers = (spec: string, url: string) =>
  json({ mcpServers: { local: { command: "npx", args: ["-y", spec] }, remote: { url } } });
const hooks = { Stop: [{ hooks: [{ type: "command", command: "./scripts/check.sh" }] }] };

/** One harness for all vendors, risky or not. */
function files(risky: boolean): Record<string, string> {
  const spec = risky ? "docs-mcp" : "docs-mcp@1.2.3";
  const url = `${risky ? "http" : "https"}://user:hidden@mcp.example.com/sse?key=hidden`;
  return {
    ".daedalyze/config.yaml": CONFIG,
    ".mcp.json": servers(spec, url),
    ".claude/settings.json": json({
      permissions: { allow: [risky ? "Bash" : "Bash(npm test *)"] },
      hooks,
    }),
    ".codex/hooks.json": json({ hooks }),
    ".codex/config.toml": [
      `sandbox_mode = "${risky ? "danger-full-access" : "workspace-write"}"`,
      `[mcp_servers.local]\ncommand = "npx"\nargs = ["-y", "${spec}"]`,
      `[mcp_servers.remote]\nurl = "${url}"\n`,
    ].join("\n"),
    ".team/mcp.json": servers(spec, url),
    ".team/hooks.json": json({ hooks }),
    ...(risky ? {} : { "scripts/check.sh": "" }),
  };
}

async function security(content: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "dz-security-"));
  temps.push(root);
  for (const [file, text] of Object.entries(content)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const harness = await loadHarness({ path: root });
  return lint(harness.ir, lintConfig(harness.config), harness.diagnostics).filter((f) =>
    f.code.startsWith("security/"),
  );
}

describe("security rules, from the files to the report", () => {
  it("find each risk of each vendor, without secrets", async () => {
    const findings = await security(files(true));
    const at = (rule: string) =>
      findings.filter((f) => f.code === `security/${rule}`).map((f) => f.source.file);
    const mcp = [".codex/config.toml", ".mcp.json", ".team/mcp.json"];
    expect(at("unpinned-mcp-package")).toEqual(mcp);
    expect(at("insecure-mcp-url")).toEqual(mcp);
    expect(at("missing-hook-script")).toEqual([
      ".claude/settings.json",
      ".codex/hooks.json",
      ".team/hooks.json",
    ]);
    expect(at("unrestricted-shell")).toEqual([".claude/settings.json", ".codex/config.toml"]);
    expect(JSON.stringify(findings)).not.toContain("hidden");

    const sarif = JSON.stringify(toSarif(findings));
    for (const finding of findings) expect(sarif).toContain(`"ruleId":"${finding.code}"`);
  });

  it("find nothing in the same harness with the risks removed", async () => {
    expect(await security(files(false))).toEqual([]);
  });

  it("can be switched off one by one", async () => {
    const rules = [
      "unpinned-mcp-package",
      "insecure-mcp-url",
      "missing-hook-script",
      "unrestricted-shell",
    ];
    const off = rules.map((rule) => `    security/${rule}: off\n`);
    const config = `${CONFIG}lint:\n  rules:\n`;
    expect(
      await security({ ...files(true), ".daedalyze/config.yaml": config + off.join("") }),
    ).toEqual([]);
    const left = await security({ ...files(true), ".daedalyze/config.yaml": config + off[0] });
    expect([...new Set(left.map((f) => f.code))]).toHaveLength(3);
  });
});
