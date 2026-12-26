import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ruleDigest } from "@daedalyze/adapter-kit";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function grants(denied: string[], files: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "dz-grants-"));
  temps.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  const repo = { root };
  const layers = ["project", "local"] as const;
  const found = await adapter.forbiddenGrants?.(
    await adapter.parse(repo, layers),
    repo,
    layers,
    denied,
  );
  if (!found) throw new Error("no grants");
  return found;
}
const shared = ".claude/settings.json";
const local = ".claude/settings.local.json";
/** How the permission is given when one rule list is in the shared settings. */
const by = async (denied: string, permissions: object) =>
  (await grants([denied], { [shared]: { permissions } })).grants.map((g) => g.by);

describe("permissions that a policy forbids", () => {
  it("are given by an allow rule that may meet them", async () => {
    for (const allow of [
      "Bash",
      "Bash(*)",
      "Bash(curl *)",
      "Bash(curl:*)",
      "Bash(curl)",
      "Bash(curl https://x.example/*)",
      "Bash(c*)",
    ])
      expect([allow, await by("Bash(curl *)", { allow: [allow] })]).toEqual([allow, ["rule"]]);
    for (const allow of ["Bash(npm test)", "Bash(curling *)", "PowerShell", "WebFetch", 7, "Bash("])
      expect([allow, await by("Bash(curl *)", { allow: [allow] })]).toEqual([allow, []]);
  });

  it("are settled by a deny or ask rule that covers all of them", async () => {
    const allow = ["Bash(curl https://x.example/*)"];
    expect(await by("Bash(curl *)", { allow, deny: ["Bash(curl *)"] })).toEqual([]);
    expect(await by("Bash(curl *)", { allow, ask: ["Bash"] })).toEqual([]);
    expect(await by("Bash(curl *)", { allow, deny: ["*"] })).toEqual([]);
    expect(await by("Bash(curl *)", { allow, deny: ["Bash(curl -s *)"] })).toEqual(["rule"]);
  });

  it("are not settled for everyone by local settings", async () => {
    const deny = { permissions: { deny: ["Bash(curl *)"] } };
    const allow = { permissions: { allow: ["Bash(curl *)"] } };
    expect(
      (await grants(["Bash(curl *)"], { [shared]: allow, [local]: deny })).grants,
    ).toHaveLength(1);
    expect((await grants(["Bash(curl *)"], { [shared]: deny, [local]: allow })).grants).toEqual([]);
  });

  it("know the tools that edit files, MCP servers and paths", async () => {
    expect(await by("Edit(.github/**)", { allow: ["Write"] })).toEqual(["rule"]);
    expect(await by("Edit(.github/**)", { allow: ["Edit(./.github/workflows/*)"] })).toEqual([
      "rule",
    ]);
    expect(await by("Edit(.github/**)", { allow: ["Edit(src/**)"] })).toEqual([]);
    expect(await by("Edit(.github/**)", { allow: ["Edit(//work/**)"] })).toEqual(["rule"]);
    expect(await by("Edit(.github/**)", { defaultMode: "acceptEdits" })).toEqual(["mode"]);
    expect(await by("Bash(curl *)", { defaultMode: "acceptEdits" })).toEqual([]);
    expect(await by("mcp__github__*", { allow: ["mcp__github"] })).toEqual(["rule"]);
    expect(await by("mcp__github", { allow: ["mcp__github__create_issue"] })).toEqual(["rule"]);
    expect(await by("mcp__github", { allow: ["mcp__gitlab"] })).toEqual([]);
  });

  it("are there by default where the vendor never asks", async () => {
    expect(await by("Read(.env)", {})).toEqual(["default"]);
    expect(await by("Read(.env)", { deny: ["Read(./.env)"] })).toEqual([]);
    expect(await by("Read(secrets/key.pem)", { deny: ["Read(secrets/**)"] })).toEqual([]);
    expect(await by("Read(secrets/**)", { deny: ["Read(secrets/key.pem)"] })).toEqual(["default"]);
    expect(await by("Bash(cat *)", {})).toEqual(["default"]);
    expect(await by("Bash(git push *)", {})).toEqual([]);
  });

  it("come from allowed-tools of a skill too", async () => {
    const skill =
      "---\nname: load\ndescription: Loads\nallowed-tools: Read, Bash(curl *)\n---\nx\n";
    const { grants: found } = await grants(["Bash(curl *)"], {
      ".claude/skills/load/SKILL.md": skill,
      "CLAUDE.md": "x",
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.nodeId).toBe("claude-code:skill:project:load");
  });

  it("name the place and never the text of a rule", async () => {
    const rule = "Bash(curl -H token=topsecret *)";
    const { grants: found } = await grants(["Bash(curl *)"], {
      [shared]: { permissions: { allow: ["Bash(ls)", rule] } },
    });
    expect(found).toEqual([
      {
        denied: "Bash(curl *)",
        by: "rule",
        digest: ruleDigest(rule),
        source: { file: shared, range: [5, 5] },
      },
    ]);
    expect(JSON.stringify(found)).not.toContain("topsecret");
  });

  it("are told apart from what is no permission of this vendor", async () => {
    const { grants: found, unread } = await grants(["shell(curl:*)", "Bash(curl"], {
      [shared]: { permissions: { allow: ["Bash"] } },
    });
    expect(found).toEqual([]);
    expect(unread).toEqual(["shell(curl:*)", "Bash(curl"]);
  });
});
