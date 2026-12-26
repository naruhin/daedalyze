import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ruleDigest } from "@daedalyze/adapter-kit";
import { afterEach, describe, expect, it } from "vitest";
import { readRules } from "../src/command-rules.ts";
import { adapter } from "../src/index.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function grants(denied: string[], files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "dz-codex-grants-"));
  temps.push(dir);
  mkdirSync(join(dir, "repo"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const repo = {
    root: join(dir, "repo"),
    homeDir: join(dir, "home"),
    managedDirs: { codex: join(dir, "managed") },
  };
  const layers = ["managed", "user", "project", "local"] as const;
  const ir = await adapter.parse(repo, [...layers]);
  const found = await adapter.forbiddenGrants?.(ir, repo, [...layers], denied);
  if (!found) throw new Error("no answer");
  return found;
}
/** `by file:line` of each breach, and `?` with the start of the reason where nothing can be said. */
const brief = async (denied: string, files: Record<string, string>) => {
  const { grants: found, unread, unsure = [] } = await grants([denied], files);
  return [
    ...found.map((g) => `${g.by} ${g.source?.file}:${g.source?.range.join("-")}`),
    ...unread.map(() => "unread"),
    ...unsure.map((u) => `? ${u.reason.split(" ").slice(0, 3).join(" ")}`),
  ];
};
const RULES = "repo/.codex/rules/team.rules";
const CONFIG = "repo/.codex/config.toml";
const OPEN = 'sandbox_mode = "danger-full-access"\n';
const IN_SANDBOX = ["? codex runs commands"];
const rule = (pattern: string, decision?: string) =>
  `prefix_rule(pattern = ${pattern}${decision ? `, decision = "${decision}"` : ""})\n`;

describe("a command the policy forbids", () => {
  it("is a breach when a rule allows it, also without a decision", async () => {
    const text = `# Team\n${rule('["ls"]')}prefix_rule(\n    pattern = ["git", ["push", "pull"]],\n)\n`;
    expect(await brief("Bash(git push *)", { [RULES]: text })).toEqual([
      "rule .codex/rules/team.rules:3-5",
    ]);
    expect(await brief("Bash(git push:*)", { [RULES]: text })).toHaveLength(1);
    expect(await brief("Bash(git commit *)", { [RULES]: text })).toEqual(IN_SANDBOX);
    // A rule for more or for less of it meets it as well.
    expect(await brief("Bash(git *)", { [RULES]: text })).toHaveLength(1);
    expect(await brief("Bash(git push --force)", { [RULES]: text })).toHaveLength(1);
    expect(await brief("Bash", { [RULES]: text })).toHaveLength(2);
  });

  it("is a breach without a sandbox", async () => {
    expect(await brief("Bash(curl *)", { [CONFIG]: `# x\n${OPEN}` })).toEqual([
      "mode .codex/config.toml:2-2",
    ]);
    const profile = 'default_permissions = ":danger-full-access"\n';
    expect(await brief("Bash(curl *)", { [CONFIG]: profile })).toHaveLength(1);
    expect(await brief("danger-full-access", { [CONFIG]: OPEN })).toHaveLength(1);
    expect(await brief("danger-full-access", {})).toEqual([]);
  });

  it("is not one when the organization forbids to switch the sandbox off", async () => {
    const files = {
      [CONFIG]: OPEN,
      "managed/requirements.toml": 'allowed_sandbox_modes = ["read-only", "workspace-write"]\n',
    };
    expect(await brief("Bash(curl *)", files)).toEqual(IN_SANDBOX);
    expect(await brief("danger-full-access", files)).toEqual([]);
  });

  it("is settled by a stricter rule for all of it", async () => {
    const strict = (decision: string, pattern = '["git", "push"]') => ({
      [CONFIG]: OPEN,
      [RULES]: rule('["git"]') + rule(pattern, decision),
    });
    expect(await brief("Bash(git push *)", strict("forbidden"))).toEqual([]);
    expect(await brief("Bash(git push *)", strict("prompt"))).toEqual([]);
    expect(await brief("Bash(git push *)", strict("forbidden", '["git", ["push", "x"]]'))).toEqual(
      [],
    );
    // Only a part of it.
    expect(
      await brief("Bash(git push *)", strict("forbidden", '["git", "push", "--force"]')),
    ).toHaveLength(2);
    const required =
      '[rules]\nprefix_rules = [{ pattern = [{ token = "git" }, { any_of = ["push", "commit"] }], decision = "prompt" }]\n';
    expect(
      await brief("Bash(git push *)", {
        [RULES]: rule('["git"]'),
        "managed/requirements.toml": required,
      }),
    ).toEqual([]);
  });

  it("is not settled for the others by what only this machine has", async () => {
    const own = { "home/.codex/rules/default.rules": rule('["curl"]', "forbidden") };
    expect(await brief("Bash(curl *)", { ...own, [RULES]: rule('["curl"]') })).toEqual([
      "rule .codex/rules/team.rules:1-1",
    ]);
    // But the user's own config is.
    expect(await brief("Bash(curl *)", { ...own, "home/.codex/config.toml": OPEN })).toEqual(
      IN_SANDBOX,
    );
  });

  it("is not looked for in a directory the user does not trust", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dz-codex-grants-"));
    temps.push(dir);
    mkdirSync(join(dir, "repo/.codex/rules"), { recursive: true });
    mkdirSync(join(dir, "home/.codex"), { recursive: true });
    writeFileSync(join(dir, RULES), rule('["curl"]'));
    writeFileSync(
      join(dir, "home/.codex/config.toml"),
      `[projects.${JSON.stringify(join(dir, "repo"))}]\ntrust_level = "untrusted"\n`,
    );
    const repo = { root: join(dir, "repo"), homeDir: join(dir, "home") };
    const ir = await adapter.parse(repo, ["user", "project"]);
    const found = await adapter.forbiddenGrants?.(ir, repo, ["user", "project"], ["Bash(curl *)"]);
    expect(found?.grants).toEqual([]);
  });

  it("stays open when a rules file holds more than rules", async () => {
    const text = 'for name in ["a", "b"]:\n    prefix_rule(pattern = [name])\n';
    const { unsure } = await grants(["Bash(a)"], { [RULES]: text });
    expect(unsure).toMatchObject([
      { denied: "Bash(a)", reason: expect.stringContaining(".codex/rules/team.rules") },
    ]);
    // Codex may refuse the file and with it all others: only the organization's rules are left.
    const more = {
      [RULES]: text,
      "repo/.codex/rules/b.rules": rule('["a"]', "forbidden") + rule('["c"]'),
    };
    expect(await brief("Bash(a)", more)).toEqual(["? the rules in"]);
    expect(await brief("Bash(c)", more)).toEqual(["rule .codex/rules/b.rules:2-2"]);
    const required =
      '[rules]\nprefix_rules = [{ pattern = [{ token = "a" }], decision = "forbidden" }]\n';
    expect(await brief("Bash(a)", { ...more, "managed/requirements.toml": required })).toEqual([]);
  });

  it("has a digest that an exception can name, and not the rule itself", async () => {
    const { grants: found } = await grants(["Bash(curl *)", "Bash(git push *)"], {
      [RULES]: rule('["curl", "-H", "hidden"]') + rule('["git", ["push", "pull"]]'),
      [CONFIG]: OPEN,
    });
    expect(found.map((g) => g.digest)).toEqual([
      ruleDigest("prefix_rule: curl -H hidden"),
      ruleDigest("sandbox_mode: danger-full-access"),
      ruleDigest("prefix_rule: git push|pull"),
      ruleDigest("sandbox_mode: danger-full-access"),
    ]);
    expect(JSON.stringify(found)).not.toContain("hidden");
  });

  it("is not said of what Codex has no permission for", async () => {
    const { unread } = await grants(["Read(.env)", "WebFetch", "mcp__x"], { [CONFIG]: OPEN });
    expect(unread).toEqual(["Read(.env)", "WebFetch", "mcp__x"]);
  });
});

describe("rules files", () => {
  it.each([
    ["nothing", "", 0],
    ["a constant", 'X = ["push"]\nprefix_rule(pattern = ["git", X])', 1],
    ["the pattern without its name", 'prefix_rule(["ls"], "allow")', 1],
    ["a text on its own", '"Rules of the team"\nprefix_rule(["ls"])', 1],
    ["a rule for hosts", 'network_rule(host = "a.com", protocol = "https", decision = "allow")', 0],
    ["all kinds of texts", 'prefix_rule(pattern = [\'a\', r"b\\c", """d"""],)', 1],
    [
      "examples, a reason and a program",
      'host_executable(name = "git", paths = ["/usr/bin/git"])\nprefix_rule(pattern = ["git"], decision = ("allow"), justification = "ok", match = ["git x", ["git", "y"]], not_match = [])',
      1,
    ],
  ])("are read with %s", (_, text, count) => {
    expect(readRules("x.rules", text)).toHaveLength(count);
  });

  it.each([
    ["a loop", "for x in []:\n    pass"],
    ["a function", "def f():\n    pass"],
    ["another call", 'load("other.rules", "x")'],
    ["a sum", 'prefix_rule(pattern = ["a"] + ["b"])'],
    ["an unknown name", "prefix_rule(pattern = [X])"],
    ["a tuple", 'prefix_rule(pattern = ("a", "b"))'],
    ["an empty pattern", "prefix_rule(pattern = [])"],
    ["an unknown decision", 'prefix_rule(pattern = ["a"], decision = "maybe")'],
    ["an open text", 'prefix_rule(pattern = ["a])'],
    ["no decision", 'prefix_rule(pattern = ["a"], decision = None)'],
    ["an empty reason", 'prefix_rule(pattern = ["a"], justification = "")'],
    ["an unknown argument", 'prefix_rule(pattern = ["a"], reason = "b")'],
    ["an argument given twice", 'prefix_rule(pattern = ["a"], pattern = ["b"])'],
    ["a wrong example", 'prefix_rule(pattern = ["a"], match = ["b"])'],
    ["a wrong counterexample", 'prefix_rule(pattern = ["a"], not_match = [["a", "b"]])'],
    ["a statement that is indented", '  prefix_rule(pattern = ["a"])'],
    ["letters of any case", 'prefix_rule(pattern = ["a"], canonical_matching = True)'],
  ])("are not read with %s", (_, text) => {
    expect(readRules("x.rules", text)).toBeNull();
  });
});
