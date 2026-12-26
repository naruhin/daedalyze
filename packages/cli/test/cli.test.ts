import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { localCounter } from "@daedalyze/engine";
import { type Driver, fakeDriver } from "@daedalyze/runner";
import { RunStore } from "@daedalyze/store";
import { afterAll, describe, expect, it } from "vitest";
import { EXIT, FORMAT_VERSION, program, run } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const repo = (name: string) => join(fixtures, name, "repo");
const root = join(fixtures, "..");

async function daedalyze(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(argv, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) });
  return { code, stdout, stderr };
}

const tmp = mkdtempSync(join(tmpdir(), "dz-cli-"));
// The token cache goes to the temp directory, never to the user's cache.
const previousCache = process.env.XDG_CACHE_HOME;
process.env.XDG_CACHE_HOME = join(tmp, "cache");
afterAll(() => {
  if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = previousCache;
  rmSync(tmp, { recursive: true, force: true });
});

describe("daedalyze scan", () => {
  it("lists components per adapter with local token estimates", async () => {
    const { code, stdout } = await daedalyze("scan", repo("basic"), "--no-cache");
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("claude-code [claude-code]: 13 nodes");
    expect(stdout).toContain("codex [codex]: 10 nodes");
    expect(stdout).toMatch(/instruction \(always\)\s+1\s+152 tokens/);
    expect(stdout).toContain("local estimate (approximate)");
  });

  it("prints versioned JSON with the merged IR", async () => {
    const { code, stdout } = await daedalyze(
      "scan",
      repo("custom-spec"),
      "--format",
      "json",
      "--tokens",
      "off",
    );
    expect(code).toBe(EXIT.ok);
    const out = JSON.parse(stdout);
    expect(out.formatVersion).toBe(FORMAT_VERSION);
    expect(out.adapters.map((a: { id: string }) => a.id)).toEqual(["claude-code", "custom"]);
    expect(out.ir.edges.some((e: { type: string }) => e.type === "references")).toBe(true);
    expect(out.ir.nodes.every((n: { tokens?: unknown }) => n.tokens === undefined)).toBe(true);
  });

  it("reads the user layer only when asked, from the given home", async () => {
    const args = [
      "scan",
      repo("workspace"),
      "--format",
      "json",
      "--tokens",
      "off",
      "--launch",
      "shop-api",
    ];
    const without = JSON.parse((await daedalyze(...args)).stdout);
    const withUser = JSON.parse(
      (await daedalyze(...args, "--user", "--home", join(fixtures, "workspace/home"))).stdout,
    );
    expect(without.layers).not.toContain("user");
    expect(withUser.layers).toContain("user");
    expect(withUser.ir.nodes.length).toBeGreaterThan(without.ir.nodes.length);
    expect(withUser.launchDir).toBe("shop-api");
  });

  it("caches token counts in the cache directory unless --no-cache", async () => {
    const file = join(tmp, "cache/daedalyze/tokens.json");
    await daedalyze("scan", repo("basic"), "--no-cache");
    expect(existsSync(file)).toBe(false);
    await daedalyze("scan", repo("basic"));
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8"))).length).toBeGreaterThan(0);
  });

  it("exits with 3 on a missing path or a bad option", async () => {
    const missing = await daedalyze("scan", join(tmp, "missing"));
    expect(missing.code).toBe(EXIT.config);
    expect(missing.stderr).toContain("not a directory");
    expect((await daedalyze("lint", repo("basic"), "--format", "bogus")).code).toBe(EXIT.config);
  });

  it("reports no harness in an empty directory", async () => {
    const empty = join(tmp, "empty");
    mkdirSync(empty);
    const { code, stdout } = await daedalyze("scan", empty);
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("no harness found");
  });
});

describe("daedalyze lint", () => {
  it("prints findings and exits 0 without errors", async () => {
    const { code, stdout } = await daedalyze("lint", repo("custom-spec"));
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("[references/unresolved]");
    expect(stdout).toContain("5 findings: 0 errors, 5 warnings, 0 info");
  });

  it("fails on warnings with --fail-on warn", async () => {
    expect((await daedalyze("lint", repo("custom-spec"), "--fail-on", "warn")).code).toBe(
      EXIT.findings,
    );
    expect((await daedalyze("lint", repo("basic"), "--fail-on", "warn")).code).toBe(EXIT.ok);
    expect((await daedalyze("lint", repo("basic"), "--fail-on", "info")).code).toBe(EXIT.findings);
  });

  it("exits 1 on error findings and emits SARIF", async () => {
    const dir = join(tmp, "secret");
    cpSync(repo("basic"), dir, { recursive: true });
    writeFileSync(
      join(dir, ".mcp.json"),
      JSON.stringify({
        mcpServers: { tracker: { command: "x", env: { API_TOKEN: "sk-live-0123456789abcdef" } } },
      }),
    );
    const text = await daedalyze("lint", dir);
    expect(text.code).toBe(EXIT.findings);
    expect(text.stdout).toContain("[security/secret-in-config]");
    const sarif = JSON.parse((await daedalyze("lint", dir, "--format", "sarif")).stdout);
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].results.some((r: { level: string }) => r.level === "error")).toBe(true);
  });

  it("rejects an unknown rule code in the config", async () => {
    const dir = join(tmp, "badconfig");
    mkdirSync(join(dir, ".daedalyze"), { recursive: true });
    writeFileSync(join(dir, "CLAUDE.md"), "# x\n");
    writeFileSync(join(dir, ".daedalyze/config.yaml"), "lint:\n  rules:\n    no/such-rule: off\n");
    const { code, stderr } = await daedalyze("lint", dir);
    expect(code).toBe(EXIT.config);
    expect(stderr).toContain("no/such-rule");
  });
});

describe("daedalyze budget", () => {
  it("reports the main agent and every agent per vendor", async () => {
    const { code, stdout } = await daedalyze("budget", repo("basic"), "--no-cache");
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("claude-code, main agent, session start: 195 tokens");
    expect(stdout).toContain("claude-code, agent code-reviewer, session start: 208 tokens");
    expect(stdout).toContain("codex, main agent, session start: 176 tokens");
    expect(stdout).toContain("cut at 1556 chars");
  });

  it("filters by vendor and agent, and prints JSON", async () => {
    const { stdout } = await daedalyze(
      "budget",
      repo("basic"),
      "--vendor",
      "codex",
      "--agent",
      "reviewer",
      "--format",
      "json",
      "--no-cache",
    );
    const out = JSON.parse(stdout);
    expect(out.reports).toHaveLength(1);
    expect(out.reports[0].vendor).toBe("codex");
    expect(out.reports[0].report.total).toBe(180);
  });

  it("exits 1 when a threshold is exceeded", async () => {
    const dir = join(tmp, "budget");
    cpSync(repo("basic"), dir, { recursive: true });
    mkdirSync(join(dir, ".daedalyze"), { recursive: true });
    writeFileSync(
      join(dir, ".daedalyze/config.yaml"),
      "budgets:\n  always_loaded_tokens:\n    fail: 100\n",
    );
    const { code, stdout } = await daedalyze(
      "budget",
      dir,
      "--vendor",
      "claude-code",
      "--no-cache",
    );
    expect(code).toBe(EXIT.findings);
    expect(stdout).toContain("error:");
  });

  it("exits 3 on an unknown vendor or agent", async () => {
    expect((await daedalyze("budget", repo("basic"), "--vendor", "gemini")).code).toBe(EXIT.config);
    expect((await daedalyze("budget", repo("basic"), "--agent", "ghost")).code).toBe(EXIT.config);
  });
});

describe("daedalyze graph", () => {
  it("exports JSON without rules by default", async () => {
    const out = JSON.parse((await daedalyze("graph", repo("basic"))).stdout);
    expect(out.nodes.some((n: { kind: string }) => n.kind === "rule")).toBe(false);
    const all = JSON.parse((await daedalyze("graph", repo("basic"), "--rules")).stdout);
    expect(all.nodes.some((n: { kind: string }) => n.kind === "rule")).toBe(true);
  });

  it("exports DOT and Mermaid", async () => {
    expect((await daedalyze("graph", repo("basic"), "--format", "dot")).stdout).toMatch(
      /^digraph harness \{/,
    );
    const mermaid = (await daedalyze("graph", repo("custom-spec"), "--format", "mermaid")).stdout;
    expect(mermaid).toMatch(/^flowchart LR/);
    expect(mermaid).toContain("-.->|references|");
  });
});

describe("daedalyze drift", () => {
  it("lists diverged and one-vendor components, and the same ones with --all", async () => {
    const { code, stdout } = await daedalyze("drift", repo("basic"));
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("claude-code ↔ codex: 9 same, 1 diverged, 3 in one only");
    expect(stdout).toMatch(/instruction CLAUDE\.md .* ↔ {2}AGENTS\.md .* 0\.96/);
    expect(stdout).toContain("command     release-notes (.claude/commands/release-notes.md:1)");
    expect(stdout).toContain("PostToolUse Edit|Write → npx biome format --write");
    expect(stdout).toContain("9 same (--all lists them)");
    // Of the agents the instructions are compared, not the TOML of the one with the Markdown of the other.
    expect((await daedalyze("drift", repo("basic"), "--all")).stdout).toMatch(
      /same:[\s\S]*agent\s+code-reviewer .* ↔ {2}reviewer .* 1\.00, by text/,
    );
  });

  it("prints JSON and fails on findings at the chosen level", async () => {
    const { code, stdout } = await daedalyze(
      "drift",
      repo("basic"),
      "--format",
      "json",
      "--fail-on",
      "warn",
    );
    expect(code).toBe(EXIT.findings);
    const out = JSON.parse(stdout);
    expect(out.formatVersion).toBe(FORMAT_VERSION);
    expect(out.vendors).toEqual(["claude-code", "codex"]);
    expect(out.findings.filter((f: { code: string }) => f.code === "drift/diverged")).toHaveLength(
      1,
    );
  });

  it("reads corrections from the config and rejects a bad drift section", async () => {
    const dir = join(tmp, "drift");
    cpSync(repo("basic"), dir, { recursive: true });
    mkdirSync(join(dir, ".daedalyze"), { recursive: true });
    writeFileSync(
      join(dir, ".daedalyze/config.yaml"),
      "drift:\n  single: [claude-code:command:project:release-notes]\n",
    );
    expect((await daedalyze("drift", dir)).stdout).toContain(
      "release-notes (.claude/commands/release-notes.md:1)  (drift.single)",
    );
    writeFileSync(join(dir, ".daedalyze/config.yaml"), "drift:\n  similarity: 2\n");
    const bad = await daedalyze("drift", dir);
    expect(bad.code).toBe(EXIT.config);
    expect(bad.stderr).toContain("drift.similarity");
  });

  it("says there is nothing to compare with one vendor", async () => {
    const dir = join(tmp, "one-vendor");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "CLAUDE.md"), "# Rules\n\n- Always run the tests.\n");
    expect((await daedalyze("drift", dir)).stdout).toBe(
      "only claude-code configured here: nothing to compare\n",
    );
  });
});

describe("daedalyze budget --base", () => {
  const sh = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
      cwd,
      stdio: "pipe",
    });
  /** A copy of the basic fixture committed once, then changed in the working copy. */
  function gitRepo(name: string): string {
    const dir = join(tmp, name);
    cpSync(repo("basic"), dir, { recursive: true });
    sh(dir, "init", "-q");
    sh(dir, "-c", "core.autocrlf=false", "add", "-A");
    sh(dir, "commit", "-qm", "base");
    return dir;
  }

  it("shows the change per vendor and agent against a ref", async () => {
    const dir = gitRepo("git-delta");
    mkdirSync(join(dir, ".claude/skills/new-skill"), { recursive: true });
    writeFileSync(
      join(dir, ".claude/skills/new-skill/SKILL.md"),
      "---\nname: new-skill\ndescription: Does a new thing for the tests\n---\n\nBody.\n",
    );
    writeFileSync(
      join(dir, "CLAUDE.md"),
      `${readFileSync(join(dir, "CLAUDE.md"), "utf8")}\n- Always write a changelog entry.\n`,
    );
    const text = await daedalyze("budget", dir, "--base", "HEAD");
    expect(text.code).toBe(EXIT.ok);
    expect(text.stdout).toMatch(/^budget change against HEAD \([0-9a-f]{10}\):/);
    expect(text.stdout).toMatch(/claude-code, main agent: 195 -> \d+ \(\+\d+\)/);
    expect(text.stdout).toMatch(/\+\d+ {2}skill {7}new-skill \(added\)/);
    expect(text.stdout).toContain("codex, main agent: unchanged, 176 tokens");

    const out = JSON.parse(
      (await daedalyze("budget", dir, "--base", "HEAD", "--format", "json")).stdout,
    );
    const main = out.delta.entries.find(
      (e: { vendor: string; agent: string | null }) => e.vendor === "claude-code" && !e.agent,
    );
    expect(main.lines.map((l: { name: string; change: string }) => [l.name, l.change])).toEqual(
      expect.arrayContaining([
        ["new-skill", "added"],
        ["CLAUDE.md", "changed"],
      ]),
    );
    expect(out.reports.length).toBeGreaterThan(0);
  });

  it("counts a CRLF working copy of an LF commit as unchanged", async () => {
    const dir = gitRepo("git-crlf");
    for (const file of ["CLAUDE.md", "AGENTS.md", ".claude/agents/code-reviewer.md"]) {
      const path = join(dir, file);
      writeFileSync(path, readFileSync(path, "utf8").replace(/\n/g, "\r\n"));
    }
    const { stdout } = await daedalyze("budget", dir, "--base", "HEAD");
    expect(stdout).not.toMatch(/->/);
  });

  it("works from a subdirectory of the work tree", async () => {
    const dir = gitRepo("git-sub");
    const { code, stdout } = await daedalyze("budget", join(dir, "src"), "--base", "HEAD");
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("budget change against HEAD");
  });

  it("never runs programs from the repository's git config", async () => {
    const dir = gitRepo("git-fsmonitor");
    const marker = join(tmp, "fsmonitor-ran");
    const script = `node -e "require('fs').writeFileSync(process.argv[1], 'x')" ${JSON.stringify(marker)}`;
    sh(dir, "config", "core.fsmonitor", script);
    sh(dir, "config", "filter.evil.smudge", script);
    writeFileSync(join(dir, ".gitattributes"), "* filter=evil\n");
    await daedalyze("budget", dir, "--base", "HEAD");
    expect(existsSync(marker)).toBe(false);
  });

  it("exits 3 on an unknown ref or outside a git work tree", async () => {
    const dir = gitRepo("git-badref");
    const bad = await daedalyze("budget", dir, "--base", "no-such-ref");
    expect(bad.code).toBe(EXIT.config);
    expect(bad.stderr).toContain("no-such-ref");
    const plain = join(tmp, "no-git");
    cpSync(repo("basic"), plain, { recursive: true });
    expect((await daedalyze("budget", plain, "--base", "HEAD")).code).toBe(EXIT.config);
  });
});

describe("daedalyze serve", () => {
  it("serves the repository on loopback until stopped", async () => {
    let stdout = "";
    let code = -1;
    let answer: unknown;
    const io = { stdout: (t: string) => (stdout += t), stderr: () => {} };
    await program(io, (c) => (code = c), {
      stopped: async () => {
        const url = /open in a browser: (\S+)/.exec(stdout)?.[1] ?? "";
        const token = new URL(url).searchParams.get("token");
        const response = await fetch(new URL("/rpc", url), {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
        });
        answer = await response.json();
      },
    }).parseAsync(["serve", repo("basic"), "--store", join(tmp, "serve.sqlite"), "--no-cache"], {
      from: "user",
    });
    expect(stdout).toMatch(/^daedalyze server on http:\/\/127\.0\.0\.1:\d+\n/);
    expect(answer).toMatchObject({ id: 1, result: { root: repo("basic"), protocolVersion: 1 } });
    expect(code).toBe(EXIT.ok);
  });

  it("daedalyze ui opens the browser on the authorised URL and serves the bundle", async () => {
    const ui = join(tmp, "ui-dist");
    mkdirSync(ui, { recursive: true });
    writeFileSync(join(ui, "index.html"), "<!doctype html><title>daedalyze</title>");
    let stdout = "";
    let opened = "";
    let page = "";
    await program({ stdout: (t: string) => (stdout += t), stderr: () => {} }, () => {}, {
      uiDir: ui,
      openUrl: (url) => (opened = url),
      stopped: async () => {
        const auth = await fetch(opened, { redirect: "manual" });
        const cookie = (auth.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
        page = await (await fetch(new URL("/", opened), { headers: { cookie } })).text();
      },
    }).parseAsync(["ui", repo("basic"), "--store", ":memory:", "--no-cache"], { from: "user" });
    expect(opened).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\?token=[\w-]+$/);
    expect(stdout).toContain(opened);
    expect(page).toBe("<!doctype html><title>daedalyze</title>");
  });

  it.each([
    ["on by default", [], "on"],
    ["off with --no-watch", ["--no-watch"], "off"],
    ["off where a save would send the text to a provider", ["--tokens", "api"], "off"],
    ["on there when asked for", ["--tokens", "api", "--watch"], "on"],
  ])("daedalyze serve watches the harness files: %s", async (_name, args, state) => {
    let stdout = "";
    let answer: unknown;
    await program({ stdout: (t: string) => (stdout += t), stderr: () => {} }, () => {}, {
      counter: () => localCounter(),
      saveCounter: async () => {},
      stopped: async () => {
        const url = /open in a browser: (\S+)/.exec(stdout)?.[1] as string;
        const response = await fetch(new URL("/rpc", url), {
          method: "POST",
          headers: {
            authorization: `Bearer ${new URL(url).searchParams.get("token")}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
        });
        answer = await response.json();
      },
    }).parseAsync(["serve", repo("basic"), "--store", ":memory:", "--no-cache", ...args], {
      from: "user",
    });
    expect(answer).toMatchObject({ result: { watch: { state } } });
  });

  it("stops when the process it was told to exit with is gone", async () => {
    const owner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    let code = -1;
    let served = false;
    const io = {
      stdout: () => {
        served = true;
        owner.kill();
      },
      stderr: () => {},
    };
    await program(io, (c) => (code = c), {
      stopped: () => new Promise(() => {}), // no signal ever comes
    }).parseAsync(
      [
        "serve",
        repo("basic"),
        "--exit-with",
        String(owner.pid),
        "--store",
        ":memory:",
        "--no-cache",
      ],
      { from: "user" },
    );
    expect(served).toBe(true);
    expect(code).toBe(EXIT.ok);
  }, 15000);

  it("exits 3 on a frame ancestor that is not a local page, or a bad process id", async () => {
    for (const origin of ["https://example.com", "http://127.0.0.1", "http://127.0.0.1:1/x", "*"]) {
      const answer = await daedalyze("serve", repo("basic"), "--frame-ancestor", origin);
      expect(answer.code, origin).toBe(EXIT.config);
    }
    expect((await daedalyze("serve", repo("basic"), "--exit-with", "0")).code).toBe(EXIT.config);
  });

  it("exits 3 on a bad port or a missing directory", async () => {
    expect((await daedalyze("serve", repo("basic"), "--port", "70000")).code).toBe(EXIT.config);
    expect((await daedalyze("serve", join(tmp, "missing"))).code).toBe(EXIT.config);
  });
  it("exits 3 when the port is taken", async () => {
    const blocker = createServer();
    await new Promise<void>((done) => blocker.listen(0, "127.0.0.1", done));
    const port = (blocker.address() as { port: number }).port;
    let stderr = "";
    const code = await run(
      ["serve", repo("basic"), "--port", String(port), "--store", ":memory:", "--no-cache"],
      { stdout: () => {}, stderr: (t) => (stderr += t) },
    );
    blocker.close();
    expect(code).toBe(3);
    expect(stderr).toContain("EADDRINUSE");
  });

  it("ends the daedalyze serve --stdio process on the exit notification", async () => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        join(root, "packages/cli/src/bin.ts"),
        "serve",
        repo("basic"),
        "--stdio",
        "--store",
        ":memory:",
        "--no-cache",
      ],
      { cwd: root, stdio: ["pipe", "pipe", "ignore"] },
    );
    const frame = (message: object) => {
      const body = JSON.stringify(message);
      return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
    };
    let out = "";
    const answered = new Promise<void>((done) =>
      child.stdout.on("data", (chunk) => {
        out += chunk;
        if (out.includes('"id":1')) done();
      }),
    );
    child.stdin.write(frame({ jsonrpc: "2.0", id: 1, method: "initialize" }));
    await answered;
    const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
    // stdin stays open: the exit notification alone must end the process.
    child.stdin.write(frame({ jsonrpc: "2.0", method: "exit" }));
    const code = await Promise.race([
      exited,
      new Promise<string>((done) => setTimeout(() => done("timeout"), 15000)),
    ]);
    if (code === "timeout") child.kill();
    expect(code).toBe(0);
  }, 30000);
});

describe("daedalyze serve --stdio --exit-with", () => {
  it("ends with that process, also while its client keeps stdin open", async () => {
    const owner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    const args = ["serve", repo("basic"), "--stdio", "--exit-with", String(owner.pid)];
    const child = spawn(
      process.execPath,
      ["--import", "tsx", join(root, "packages/cli/src/bin.ts"), ...args, "--store", ":memory:"],
      { cwd: root, stdio: ["pipe", "pipe", "ignore"] },
    );
    try {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" });
      const answered = new Promise<void>((done) => child.stdout.once("data", () => done()));
      child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      await answered;
      const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
      owner.kill();
      const late = new Promise<string>((done) => setTimeout(() => done("timeout"), 10_000));
      expect(await Promise.race([exited, late])).toBe(0);
    } finally {
      owner.kill();
      child.kill();
    }
  }, 30_000);
});

describe("daedalyze dataset validate", () => {
  const copy = (scenarios: Record<string, string>) => {
    const dir = mkdtempSync(join(tmp, "dataset-"));
    cpSync(repo("basic"), dir, { recursive: true });
    for (const [name, text] of Object.entries(scenarios)) {
      mkdirSync(join(dir, ".daedalyze/scenarios"), { recursive: true });
      writeFileSync(join(dir, ".daedalyze/scenarios", name), text);
    }
    return dir;
  };

  it("lists valid scenarios and checks names against the harness", async () => {
    const dir = copy({
      "review.yaml": [
        "prompt: Review src/api",
        "vendors: [claude-code, codex]",
        "expect:",
        "  - agent_spawned: code-reviewer",
        "  - skill_invoked: security-checklist",
        "  - not: { skill_invoked: release-notes }",
        "  - skill_invoked: deploy",
        "",
      ].join("\n"),
    });
    const { code, stdout } = await daedalyze("dataset", "validate", dir);
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain(
      "warn  .daedalyze/scenarios/review.yaml:7  expect.3.skill_invoked: no skill deploy in the harness of claude-code, codex",
    );
    expect(stdout).toContain("default: 1 scenario");
    expect(stdout).toMatch(/review {2}×3 {2}agent_spawned code-reviewer; .*; \+1/);
    expect(stdout).toContain("1 scenario file, 1 valid: 0 errors, 1 warnings");
    expect((await daedalyze("dataset", "validate", dir, "--strict")).code).toBe(EXIT.findings);
  });

  it("fails on a shape error and prints JSON", async () => {
    const dir = copy({ "bad.yaml": "prompt: hi\nruns: 99\nexpect: [{ skill_invoked: x }]\n" });
    const { code, stdout } = await daedalyze("dataset", "validate", dir, "--format", "json");
    expect(code).toBe(EXIT.findings);
    const out = JSON.parse(stdout);
    expect(out.scenarios).toEqual([]);
    expect(out.diagnostics).toEqual([
      expect.objectContaining({ level: "error", line: 2, path: "runs" }),
    ]);
  });

  it("says when there are no scenarios", async () => {
    const { code, stdout } = await daedalyze("dataset", "validate", repo("basic"));
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("no scenarios in .daedalyze/scenarios");
  });
});

describe("daedalyze dataset import", () => {
  it("writes valid CSV rows as scenario files, all or nothing", async () => {
    const dir = mkdtempSync(join(tmp, "import-"));
    cpSync(repo("basic"), dir, { recursive: true });
    const good = join(dir, "smoke-cases.csv");
    writeFileSync(
      good,
      "prompt,skill_invoked,judge\nReview src/api,security-checklist,\nExplain the API,,PASS if it names users.ts\n",
    );
    const dry = await daedalyze("dataset", "import", good, dir, "--dry-run");
    expect(dry.stdout).toContain("2 valid scenarios for dataset smoke-cases; nothing written");
    const { code, stdout } = await daedalyze("dataset", "import", good, dir);
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain(".daedalyze/scenarios/smoke-cases/review-src-api.yaml");
    expect(stdout).toContain("imported 2 scenarios into dataset smoke-cases");
    expect(
      readFileSync(join(dir, ".daedalyze/scenarios/smoke-cases/explain-the-api.yaml"), "utf8"),
    ).toBe(
      "# Imported from smoke-cases.csv, line 3.\nname: explain-the-api\nprompt: Explain the API\nexpect:\n  - judge: PASS if it names users.ts\n",
    );
    const validate = await daedalyze("dataset", "validate", dir);
    expect(validate.stdout).toContain("smoke-cases: 2 scenarios");

    const bad = join(dir, "more.jsonl");
    writeFileSync(
      bad,
      `${JSON.stringify({ prompt: "ok", expect: [{ skill_invoked: "a" }] })}\n${JSON.stringify({ prompt: "no graders" })}\n`,
    );
    const failed = await daedalyze("dataset", "import", bad, dir, "--dataset", "smoke-cases");
    expect(failed.code).toBe(EXIT.findings);
    expect(failed.stdout).toContain("more.jsonl:2  graders: a scenario needs at least one grader");
    expect(failed.stdout).toContain("1 errors in 2 records: nothing imported");
    expect(existsSync(join(dir, ".daedalyze/scenarios/smoke-cases/ok.yaml"))).toBe(false);
  });
});

describe("daedalyze run", () => {
  const scenario = [
    "prompt: Review src/api and give a verdict",
    "vendors: [claude-code]",
    "runs: 2",
    "expect:",
    "  - skill_invoked: security-checklist",
    "  - agent_spawned: code-reviewer",
    "  - regex: merge",
    "",
  ].join("\n");

  async function withDrivers(argv: string[]) {
    let stdout = "";
    let stderr = "";
    const inner = fakeDriver("claude-code", (_request, call) => ({
      costUsd: 0.04,
      actions: [
        { skill: "security-checklist" },
        ...(call === 1 ? [{ agent: "code-reviewer", actions: [{ tool: "Grep" }] }] : []),
        { reply: "Safe to merge." },
      ],
    }));
    let calls = 0;
    const drivers: Record<string, Driver> = {
      // The second run tried the network, as a sandbox driver reports it.
      "claude-code": async (request) => {
        const outcome = await inner(request);
        calls += 1;
        return calls === 2 ? { ...outcome, blocked: ["registry.npmjs.org:443"] } : outcome;
      },
    };
    const code = await run(
      argv,
      { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) },
      {
        drivers,
      },
    );
    return { code, stdout, stderr };
  }

  it("plans, asks for confirmation, runs in copies and stores the batch", async () => {
    const dir = mkdtempSync(join(tmp, "run-"));
    cpSync(repo("basic"), dir, { recursive: true });
    mkdirSync(join(dir, ".daedalyze/scenarios"), { recursive: true });
    writeFileSync(join(dir, ".daedalyze/scenarios/review.yaml"), scenario);
    const store = join(tmp, "runs.sqlite");

    const dry = await withDrivers(["run", dir, "--dry-run", "--run-store", store]);
    expect(dry.code).toBe(EXIT.ok);
    expect(dry.stderr).toContain("2 runs: 1 scenarios on claude-code");
    expect(dry.stderr).toContain("expected cost: unknown for 2 runs without history");
    expect(dry.stderr).toContain("MCP servers on claude-code: off (no mock) tracker");

    // Not a terminal and no --yes: nothing starts.
    const refused = await withDrivers(["run", dir, "--run-store", store]);
    expect(refused.code).toBe(EXIT.config);
    expect(refused.stderr).toContain("not started: confirm with --yes");

    const ran = await withDrivers(["run", dir, "--yes", "--run-store", store]);
    expect(ran.code).toBe(EXIT.findings);
    expect(ran.stderr).toContain("[1/2] default/review claude-code #1 score 1.00 $0.04");
    expect(ran.stderr).toContain(
      "[2/2] default/review claude-code #2 score 0.67 $0.04; sandbox blocked registry.npmjs.org:443",
    );
    expect(ran.stdout).toContain(
      "the sandbox blocked network access (only the vendor's API is open; a tool that needs more fails in runs):\n  registry.npmjs.org:443  in 1 run",
    );
    expect(ran.stdout).toMatch(/FAIL\s+review\s+claude-code\s+0\.83 {2}2\/2 runs {2}\$0\.08/);
    expect(ran.stdout).toContain("agent_spawned code-reviewer: 1/2 passed");
    expect(ran.stdout).toContain("0 of 1 scenarios at or above 1; cost $0.08");

    const lenient = await withDrivers([
      "run",
      dir,
      "--yes",
      "--threshold",
      "0.8",
      "--format",
      "json",
      "--run-store",
      store,
    ]);
    expect(lenient.code).toBe(EXIT.ok);
    const out = JSON.parse(lenient.stdout);
    expect(out.scenarios[0]).toMatchObject({ scenario: "review", passed: true, ran: 2 });
    expect(out.runs[0].events).toBeGreaterThan(3);

    // History now gives an estimate.
    const planned = await withDrivers(["run", dir, "--dry-run", "--run-store", store]);
    expect(planned.stderr).toContain("expected cost: $0.08");
    const runStore = await RunStore.open(store);
    expect(runStore.batches(dir).map((b) => b.runs)).toEqual([2, 2]);
    runStore.close();
  });

  it("refuses vendors without a headless driver", async () => {
    const dir = mkdtempSync(join(tmp, "run-"));
    cpSync(repo("basic"), dir, { recursive: true });
    mkdirSync(join(dir, ".daedalyze/scenarios"), { recursive: true });
    writeFileSync(
      join(dir, ".daedalyze/scenarios/review.yaml"),
      scenario.replace("vendors: [claude-code]", "vendors: [codex]"),
    );
    const { code, stderr } = await withDrivers([
      "run",
      dir,
      "--yes",
      "--run-store",
      join(tmp, "runs2.sqlite"),
    ]);
    expect(code).toBe(EXIT.config);
    expect(stderr).toContain("no headless driver yet for codex");
  });

  it("plans the Docker sandbox and refuses to start without Docker or credentials", async () => {
    const dir = mkdtempSync(join(tmp, "run-"));
    cpSync(repo("basic"), dir, { recursive: true });
    mkdirSync(join(dir, ".daedalyze/scenarios"), { recursive: true });
    writeFileSync(
      join(dir, ".daedalyze/scenarios/review.yaml"),
      scenario.replace("vendors: [claude-code]", "vendors: [codex]\nallowed_tools: [Read]"),
    );
    mkdirSync(join(dir, ".daedalyze/mocks"), { recursive: true });
    writeFileSync(join(dir, ".daedalyze/mocks/tracker.yaml"), "tools: { create_issue: Issue 7 }\n");
    const store = join(tmp, "runs3.sqlite");
    const calls: string[][] = [];
    const sandboxRun = async (argv: string[], dockerUp: boolean, hostEnv: NodeJS.ProcessEnv) => {
      let stdout = "";
      let stderr = "";
      const code = await run(
        argv,
        { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) },
        {
          sandbox: {
            hostEnv,
            exec: async (args) => {
              calls.push(args);
              if (args[0] === "version")
                return { code: dockerUp ? 0 : 1, stdout: dockerUp ? "27.0.1\n" : "", stderr: "" };
              return { code: 1, stdout: "", stderr: "" };
            },
          },
        },
      );
      return { code, stdout, stderr };
    };

    const dry = await sandboxRun(["run", dir, "--dry-run", "--run-store", store], true, {});
    expect(dry.code).toBe(EXIT.ok);
    expect(dry.stderr).toMatch(
      /sandbox: Docker 27\.0\.1, image daedalyze-sandbox:[0-9a-f]{12} \(built/,
    );
    expect(dry.stderr).toContain("@openai/codex@");
    expect(dry.stderr).toContain("no credentials for codex: set CODEX_API_KEY or OPENAI_API_KEY");
    expect(dry.stderr).toContain("codex cannot restrict tools");
    expect(dry.stderr).toContain("codex does not report cost");
    expect(dry.stderr).toContain("MCP servers on codex: mocked tracker");

    const json = await sandboxRun(
      ["run", dir, "--dry-run", "--format", "json", "--run-store", store],
      true,
      { OPENAI_API_KEY: "x" },
    );
    expect(JSON.parse(json.stdout).mcp).toEqual({ codex: { mocked: ["tracker"], off: [] } });
    expect(JSON.parse(json.stdout).sandbox).toMatchObject({
      docker: "27.0.1",
      imageReady: false,
      missingCredentials: {},
    });

    const noKey = await sandboxRun(["run", dir, "--yes", "--run-store", store], true, {});
    expect(noKey.code).toBe(EXIT.config);
    expect(noKey.stderr).toContain(
      "no credentials for codex (set CODEX_API_KEY or OPENAI_API_KEY)",
    );
    expect(noKey.stderr).toContain(" doctor checks all that a run needs");
    const noDocker = await sandboxRun(["run", dir, "--yes", "--run-store", store], false, {
      CODEX_API_KEY: "x",
    });
    expect(noDocker.code).toBe(EXIT.config);
    expect(noDocker.stderr).toContain("the runs need Docker");
    expect(noDocker.stderr).toContain(" doctor checks all that a run needs");
    // Only checks ran: nothing was built or started.
    expect(new Set(calls.map((c) => c[0]))).toEqual(new Set(["version", "image"]));
  });
});

describe("a harness that no adapter reads", () => {
  it("is still reported by lint", async () => {
    const dir = join(tmp, "undeclared");
    mkdirSync(join(dir, ".ai/skills"), { recursive: true });
    writeFileSync(join(dir, ".ai/skills/review.md"), "Steps\n");
    const { code, stdout } = await daedalyze("lint", dir);
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("[sources/undeclared-directory]");

    mkdirSync(join(dir, ".daedalyze"));
    writeFileSync(
      join(dir, ".daedalyze/config.yaml"),
      'sources:\n  - adapter: custom\n    id: x\n    root: .ai\n    entities:\n      skill: { files: ["skils/*.md"] }\n',
    );
    const typo = await daedalyze("lint", dir, "--fail-on", "warn");
    expect(typo.code).toBe(EXIT.findings);
    expect(typo.stdout).toContain(".daedalyze/config.yaml:6");
    expect(typo.stdout).toContain("[sources/nothing-matched]");
  });
});

describe("a custom harness in one data file", () => {
  it("counts its agents as pointed at when an instruction names the file", async () => {
    const { findings } = JSON.parse(
      (await daedalyze("lint", repo("custom-data"), "--format", "json")).stdout,
    );
    const unreferenced = findings
      .filter((f: { code: string }) => f.code === "dead/unreferenced-instructed")
      .map((f: { source: { file: string } }) => f.source.file);
    // The hook in the same file is not text to read and stays without a link.
    expect(unreferenced).toEqual([".team/agents/tester.toml", ".team/agents/writer.json"]);
  });
});

describe("a repository with AGENTS.md only", () => {
  const dir = join(tmp, "agents-only");
  mkdirSync(join(dir, ".agents/skills/review"), { recursive: true });
  mkdirSync(join(dir, ".daedalyze/scenarios"), { recursive: true });
  writeFileSync(join(dir, "AGENTS.md"), "- Never skip tests.\n");
  writeFileSync(
    join(dir, ".agents/skills/review/SKILL.md"),
    "---\nname: review\ndescription: Checks a change before a merge.\n---\nx\n",
  );

  it("shows what Claude Code reads, without comparing the two vendors", async () => {
    const scan = await daedalyze("scan", dir, "--tokens", "off");
    expect(scan.stdout).toContain("claude-code [claude-code]: 2 nodes, reads AGENTS.md of another");
    const budget = JSON.parse((await daedalyze("budget", dir, "--format", "json")).stdout);
    expect(JSON.stringify(budget)).toContain("claude-code:instruction:project:AGENTS.md");
    const drift = JSON.parse((await daedalyze("drift", dir, "--format", "json")).stdout);
    expect(JSON.stringify(drift)).not.toContain("claude-code");
  });

  it("plans paid runs on Claude Code only when asked", async () => {
    writeFileSync(
      join(dir, ".daedalyze/scenarios/hello.yaml"),
      "prompt: Say hello\nexpect:\n  - regex: hello\n",
    );
    const plan = async (...more: string[]) => {
      let stderr = "";
      const code = await run(
        ["run", dir, "--dry-run", "--run-store", join(tmp, "agents.sqlite"), ...more],
        { stdout: () => {}, stderr: (text) => (stderr += text) },
        { drivers: {} },
      );
      expect(code).toBe(EXIT.ok);
      return /1 scenarios on (.*)/.exec(stderr)?.[1];
    };
    expect(await plan()).toMatch(/^codex\b(?!.*claude-code)/);
    expect(await plan("--vendor", "claude-code")).toMatch(/^claude-code\b(?!.*codex)/);
  });
});
