import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Files {
  user?: unknown;
  project?: unknown;
  local?: unknown;
  managed?: unknown;
  /** Files of the test directory by path, as they are. */
  texts?: Record<string, string>;
}
const PLACES: Record<Exclude<keyof Files, "texts">, string> = {
  user: "home/.claude/settings.json",
  project: "repo/.claude/settings.json",
  local: "repo/.claude/settings.local.json",
  managed: "managed/managed-settings.json",
};

/** `level file:line` of each finding about the shell. */
async function found({ texts = {}, ...files }: Files, all = true) {
  const dir = mkdtempSync(join(tmpdir(), "dz-permissions-"));
  temps.push(dir);
  mkdirSync(join(dir, "repo"));
  for (const [layer, content] of Object.entries(files)) {
    const file = join(dir, PLACES[layer as keyof typeof PLACES]);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(content, null, 2));
  }
  for (const [path, text] of Object.entries(texts)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const repo = {
    root: join(dir, "repo"),
    homeDir: join(dir, "home"),
    managedDirs: { "claude-code": join(dir, "managed") },
  };
  const layers = all ? (["managed", "user", "project", "local"] as const) : undefined;
  return ((await adapter.diagnose?.(repo, layers)) ?? []).filter(
    (d) => d.code === "unrestricted-shell",
  );
}
const brief = async (files: Files, all?: boolean) =>
  (await found(files, all)).map(
    (d) => `${d.level ?? "default"} ${d.source.file}:${d.source.range[0]}`,
  );
const permissions = (value: Record<string, unknown>, more = {}) => ({
  permissions: value,
  ...more,
});
const BYPASS = permissions({ defaultMode: "bypassPermissions" });

describe("a shell without limits", () => {
  it.each(["Bash", "Bash(*)", "PowerShell", "PowerShell(*)"])("is allowed by %s", async (rule) => {
    expect(await brief({ project: permissions({ allow: ["Read", rule] }) }, false)).toEqual([
      "default .claude/settings.json:5",
    ]);
  });

  it("is not a rule for some commands, nor a pattern the vendor skips", async () => {
    const allow = ["Bash(npm test *)", "Bash(git *)", "*", "Read", "mcp__docs__*", 1];
    expect(await brief({ project: permissions({ allow }) })).toEqual([]);
    expect(await brief({ project: { permissions: "Bash" }, local: [] })).toEqual([]);
  });

  it.each([
    ["deny", "Bash"],
    ["ask", "Bash(*)"],
    ["ask", "*"],
  ])("is taken back by %s %s of any layer", async (effect, rule) => {
    expect(
      await brief({
        project: permissions({ allow: ["Bash"] }),
        user: permissions({ [effect]: [rule], defaultMode: "bypassPermissions" }),
      }),
    ).toEqual([]);
  });

  it("is held by a sandbox only when nothing may leave it", async () => {
    const project = permissions({ allow: ["Bash"] }, { sandbox: { enabled: true } });
    expect(await brief({ project })).toHaveLength(1);
    expect(
      await brief({ project, local: { sandbox: { allowUnsandboxedCommands: false } } }),
    ).toEqual([]);
  });

  it("does not come from rules the organization switched off", async () => {
    const managed = { allowManagedPermissionRulesOnly: true };
    expect(await brief({ managed, project: permissions({ allow: ["Bash"] }) })).toEqual([]);
  });

  it("is an error with bypassPermissions of the user or the organization", async () => {
    expect(await brief({ user: BYPASS })).toEqual(["error ~/.claude/settings.json:3"]);
    expect(await brief({ managed: BYPASS })).toEqual([
      "error managed:claude-code/managed-settings.json:3",
    ]);
    // Not looked at unless the user layer is read.
    expect(await brief({ user: BYPASS }, false)).toEqual([]);
  });

  it("is a warning with bypassPermissions of the project, which only old versions obey", async () => {
    const [finding] = await found({ project: BYPASS }, false);
    expect(finding).toMatchObject({ level: "warn", source: { file: ".claude/settings.json" } });
    expect(finding?.message).toContain("2.1.257");
  });

  it("is not reported when the mode is replaced or forbidden", async () => {
    const other = permissions({ defaultMode: "default" });
    expect(await brief({ user: BYPASS, project: other })).toEqual([]);
    const forbidden = permissions({ disableBypassPermissionsMode: "disable" });
    expect(await brief({ user: BYPASS, project: BYPASS, managed: forbidden })).toEqual([]);
  });

  it("shows nothing of the other rules", async () => {
    const allow = ["Bash(curl -H 'Authorization: Bearer hidden')", "Bash"];
    expect(JSON.stringify(await found({ local: permissions({ allow }) }))).not.toContain("hidden");
  });
});

describe("a shell without limits in a skill or command", () => {
  const SKILL = "repo/.claude/skills/ship/SKILL.md";
  const FOUND = ["default .claude/skills/ship/SKILL.md:4"];
  const skill = (field: string, path = SKILL) => ({
    texts: { [path]: `---\nname: ship\ndescription: Ships it\n${field}\n---\nShip it.\n` },
  });

  it.each([
    ["one name", "allowed-tools: Bash"],
    ["commas", "allowed-tools: Read, Bash, Edit"],
    ["spaces", "allowed-tools: Read Bash(git *) Bash"],
    ["a list in a line", 'allowed-tools: [Read, "Bash(*)"]'],
    ["a list", "allowed-tools:\n  - Read\n  - Bash"],
    ["PowerShell", "allowed-tools: PowerShell(*)"],
  ])("is found in %s", async (_, field) => {
    expect(await brief(skill(field), false)).toEqual(FOUND);
  });

  it.each([
    ["some commands", "allowed-tools: Bash(git *), Bash(npm test *), Read"],
    ["a list of commands", 'allowed-tools:\n  - "Bash(git add *)"'],
    ["other tools", "allowed-tools: Read, BashOutput, mcp__docs__Bash"],
    ["a tool that is taken away", "allowed-tools: Bash\ndisallowed-tools: Bash"],
    ["no field", "model: haiku"],
  ])("is not %s", async (_, field) => {
    expect(await brief(skill(field), false)).toEqual([]);
  });

  it("names both shells in one finding", async () => {
    const [finding, more] = await found(skill("allowed-tools: Bash, PowerShell"), false);
    expect(finding?.message).toContain("Bash and PowerShell");
    expect(more).toBeUndefined();
  });

  it("is found in a command, and in a skill of the user when that layer is read", async () => {
    const command = skill("allowed-tools: Bash", "repo/.claude/commands/ship.md");
    expect(await brief(command, false)).toEqual(["default .claude/commands/ship.md:4"]);
    const own = skill("allowed-tools: Bash", "home/.claude/skills/ship/SKILL.md");
    expect(await brief(own)).toEqual(["default ~/.claude/skills/ship/SKILL.md:4"]);
    expect(await brief(own, false)).toEqual([]);
  });

  it("is not reported again when the settings open the shell", async () => {
    const both = {
      ...skill("allowed-tools: Bash"),
      project: permissions({ allow: ["Bash"] }),
    };
    expect(await brief(both, false)).toEqual(["default .claude/settings.json:4"]);
    // The other shell is still closed there.
    const other = { ...skill("allowed-tools: PowerShell"), project: both.project };
    expect(await brief(other, false)).toEqual(["default .claude/settings.json:4", ...FOUND]);
    expect(await brief({ ...skill("allowed-tools: Bash"), user: BYPASS })).toEqual([
      "error ~/.claude/settings.json:3",
    ]);
  });

  it.each([
    ["a rule that asks", { project: permissions({ ask: ["Bash"] }) }],
    ["a rule that denies", { user: permissions({ deny: ["Bash(*)"] }) }],
    ["the organization", { managed: { allowManagedPermissionRulesOnly: true } }],
    [
      "a sandbox nothing may leave",
      { project: { sandbox: { enabled: true, allowUnsandboxedCommands: false } } },
    ],
  ])("is held by %s", async (_, settings) => {
    expect(await brief({ ...skill("allowed-tools: Bash"), ...settings })).toEqual([]);
  });
});
