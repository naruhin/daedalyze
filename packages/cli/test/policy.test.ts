import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-policy-test-"));
const previousCache = process.env.XDG_CACHE_HOME;
process.env.XDG_CACHE_HOME = join(tmp, "cache");
afterAll(() => {
  if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = previousCache;
  rmSync(tmp, { recursive: true, force: true });
});

async function dz(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(argv, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) });
  return { code, stdout, stderr };
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "core.autocrlf=false", ...args],
    { cwd, stdio: "pipe", encoding: "utf8" },
  ).trim();
function write(dir: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}
/** Commits everything and answers the commit. */
function commit(dir: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "x");
  return git(dir, "rev-parse", "HEAD");
}
function repo(name: string, files: Record<string, string>): string {
  const dir = join(tmp, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  write(dir, files);
  commit(dir);
  return dir;
}
const servers = (args: string[]) =>
  JSON.stringify({ mcpServers: { acme: { command: "npx", args } } });
const allow = 'policy:\n  mcp_servers:\n    allow: ["npm:@acme/*"]\n';
const exception = `lint:
  exceptions:
    - rule: policy/mcp-server
      component: "npm:evil"
      reason: a trial
`;

describe("the policy in a pull request", () => {
  it("fails for a forbidden server, also with an exception of its own, until that is in the base", async () => {
    const dir = repo("pull", {
      "CLAUDE.md": "Be brief.\n",
      ".daedalyze/config.yaml": allow,
      ".mcp.json": servers(["@acme/server@1.0.0"]),
    });
    expect((await dz("lint", dir)).code).toBe(EXIT.ok);

    // The name is the allowed one.
    write(dir, { ".mcp.json": servers(["evil@1.0.0"]) });
    expect((await dz("lint", dir)).code).toBe(EXIT.findings);
    const report = async () => {
      const result = await dz("report", dir, "--base", "HEAD", "--format", "json");
      return { code: result.code, report: JSON.parse(result.stdout) };
    };
    expect((await report()).code).toBe(EXIT.findings);

    write(dir, { ".daedalyze/config.yaml": allow + exception });
    expect((await dz("lint", dir)).code).toBe(EXIT.ok);
    const excused = await report();
    expect(excused.code).toBe(EXIT.findings);
    expect(excused.report.lint.added.map((f: { code: string }) => f.code)).toEqual([
      "policy/mcp-server",
    ]);
    expect(excused.report.policyChanges).toEqual([
      "exception added: policy/mcp-server for npm:evil: a trial",
    ]);
    const { stdout } = await dz("report", dir, "--base", "HEAD");
    expect(stdout).toContain("Changes of rules, exceptions and policy");

    // The exception gets into the base by itself; then the server passes.
    git(dir, "add", ".daedalyze");
    git(dir, "commit", "-qm", "exception");
    const agreed = await report();
    expect(agreed.code).toBe(EXIT.ok);
    expect(agreed.report.policyChanges).toEqual([]);
    expect(agreed.report.accepted).toHaveLength(1);
  });

  it("does not let a change switch a rule off for itself", async () => {
    const dir = repo("rules", {
      "CLAUDE.md": "Be brief.\n",
      ".daedalyze/config.yaml": allow,
      ".mcp.json": servers(["@acme/server@1.0.0"]),
    });
    write(dir, {
      ".mcp.json": servers(["evil@1.0.0"]),
      ".daedalyze/config.yaml": "lint: { rules: { policy/mcp-server: off } }\n",
    });
    expect((await dz("report", dir, "--base", "HEAD")).code).toBe(EXIT.findings);
  });

  it("takes another forbidden server under the same name for a new finding", async () => {
    const dir = repo("swap", {
      "CLAUDE.md": "Be brief.\n",
      ".daedalyze/config.yaml": allow,
      ".mcp.json": servers(["evil@1.0.0"]),
    });
    expect((await dz("report", dir, "--base", "HEAD")).code).toBe(EXIT.ok);
    write(dir, { ".mcp.json": servers(["worse@1.0.0"]) });
    expect((await dz("report", dir, "--base", "HEAD")).code).toBe(EXIT.findings);
  });

  it("finds a permission in the settings, and says nothing of the rule itself", async () => {
    const dir = repo("permission", {
      "CLAUDE.md": "Be brief.\n",
      ".daedalyze/config.yaml": 'policy: { permissions: { deny: ["Bash(curl *)"] } }\n',
      ".claude/settings.json": '{ "permissions": { "allow": ["Bash(curl -u me:topsecret *)"] } }',
    });
    for (const format of ["text", "json", "sarif"]) {
      const { code, stdout } = await dz("lint", dir, "--format", format);
      expect(code).toBe(EXIT.findings);
      expect(stdout).toContain("Bash(curl *)");
      expect(stdout).not.toContain("topsecret");
    }
  });
});

describe("dz policy update", () => {
  const policy = repo("policy", { ".daedalyze/config.yaml": `sources: []\n${allow}` });
  const first = git(policy, "rev-parse", "HEAD");
  const url = pathToFileURL(policy).href;
  const at = (name: string, extend: string, more = "") => {
    const dir = join(tmp, name);
    write(dir, {
      "CLAUDE.md": "Be brief.\n",
      ".daedalyze/config.yaml": `extends: ${extend}\n${more}`,
      ".mcp.json": servers(["evil@1.0.0"]),
    });
    return dir;
  };

  it("copies the shared policy, which then counts without the other repository", async () => {
    const dir = at("user", `${url}#${first}`);
    const missing = await dz("lint", dir);
    expect(missing.code).toBe(EXIT.config);
    expect(missing.stderr).toContain("dz policy update");

    const updated = await dz("policy", "update", dir, "--yes");
    expect(updated.stderr).toContain("written: .daedalyze/shared.yaml");
    expect(updated.code).toBe(EXIT.ok);
    expect(updated.stdout).toContain("npm:@acme/*");
    expect((await dz("policy", "update", dir)).stdout).toContain("up to date");
    const lint = await dz("lint", dir);
    expect(lint.code).toBe(EXIT.findings);
    expect(lint.stdout).toContain("policy/mcp-server");

    // Another commit in the config, or a copy changed by hand, is not taken.
    const copy = join(dir, ".daedalyze/shared.yaml");
    const text = readFileSync(copy, "utf8");
    expect(text).not.toContain("sources");
    writeFileSync(copy, text.replace("npm:@acme/*", "npm:*"));
    expect((await dz("lint", dir)).stderr).toContain("edited after it was copied");
    writeFileSync(copy, text.replace(/\n/g, "\r\n"));
    expect((await dz("lint", dir)).code).toBe(EXIT.findings);
    write(policy, {
      ".daedalyze/config.yaml": 'policy: { mcp_servers: { allow: ["npm:evil"] } }\n',
    });
    const second = commit(policy);
    write(dir, { ".daedalyze/config.yaml": `extends: ${url}#${second}\n` });
    expect((await dz("lint", dir)).code).toBe(EXIT.config);
    expect((await dz("policy", "update", dir, "--yes")).code).toBe(EXIT.ok);
    expect((await dz("lint", dir)).code).toBe(EXIT.ok);
  });

  it("refuses a branch, a strange address and a login in it", async () => {
    let i = 0;
    for (const extend of [
      `${url}#main`,
      `${url}#${first.slice(0, 12)}`,
      url,
      `ext::sh -c x#${first}`,
      `--upload-pack=x#${first}`,
      `http://x.example/p#${first}`,
      `https://me:key@x.example/p#${first}`,
    ]) {
      const dir = at(`bad${i++}`, `"${extend}"`);
      const { code, stderr } = await dz("policy", "update", dir, "--yes");
      expect([extend, code]).toEqual([extend, EXIT.config]);
      expect(stderr).toContain("extends");
    }
  });

  it("says when there is no such commit, or nothing to extend", async () => {
    const lost = await dz("policy", "update", at("lost", `${url}#${"0".repeat(39)}1`), "--yes");
    expect(lost.code).toBe(EXIT.config);
    expect(lost.stderr).toContain("cannot read");
    const none = join(tmp, "none");
    write(none, { "CLAUDE.md": "x\n" });
    expect((await dz("policy", "update", none)).stderr).toContain("there is no extends");
  });
});
