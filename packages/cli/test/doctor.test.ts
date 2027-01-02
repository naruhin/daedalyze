import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { DockerExec } from "@daedalyze/runner";
import { HarnessService } from "@daedalyze/server";
import { LabelStore, RunStore, TraceStore } from "@daedalyze/store";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Check, type CheckId, doctor, findCommand, type Machine } from "../src/doctor.ts";
import { EXIT, run } from "../src/index.ts";
import { nodeIsOld } from "../src/node-version.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-doctor-"));
const VARIABLES = ["XDG_CACHE_HOME", "XDG_DATA_HOME", "npm_command"] as const;
const previous = VARIABLES.map((name) => [name, process.env[name]] as const);
delete process.env.npm_command;
afterAll(() => {
  for (const [name, value] of previous) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(tmp, { recursive: true, force: true });
});

const SECRET = "sk-very-secret-value";
const windows = process.platform === "win32";

/** A directory of its own for each test: home, stores, programs and the repository. */
let n = 0;
let base = "";
const at = (...parts: string[]) => join(base, ...parts);
beforeEach(() => {
  base = join(tmp, String(n++));
  mkdirSync(at("home"), { recursive: true });
  process.env.XDG_CACHE_HOME = at("cache");
  process.env.XDG_DATA_HOME = at("data");
});

function put(file: string, text = ""): string {
  mkdirSync(join(at(file), ".."), { recursive: true });
  writeFileSync(at(file), text);
  return at(file);
}

const answer = (code: number, stdout = "") => ({ code, stdout, stderr: "" });
const dockerReady: DockerExec = async (args) => answer(0, args[0] === "version" ? "29.2.0\n" : "x");

function machine(change: Partial<Machine> = {}): Machine {
  const claude = put(`bin/${windows ? "claude.exe" : "claude"}`);
  chmodSync(claude, 0o755);
  return {
    node: "22.15.0",
    env: { PATH: at("bin"), ANTHROPIC_API_KEY: SECRET, CODEX_API_KEY: SECRET },
    platform: process.platform,
    docker: dockerReady,
    dockerTimeout: 1000,
    ...change,
  };
}

async function checks(change: Partial<Machine> = {}, options = {}): Promise<Check[]> {
  if (!existsSync(at("repo"))) put("repo/CLAUDE.md", "# Project\n\nRun the tests.\n");
  const result = await doctor({ path: at("repo"), home: at("home"), ...options }, machine(change));
  // A line that is not `ok` always says what to do.
  for (const c of result.checks) expect(Boolean(c.advice), c.text).toBe(c.status !== "ok");
  return result.checks;
}

const of = (all: readonly Check[], id: CheckId) => all.filter((c) => c.id === id);
const statuses = (all: readonly Check[], id: CheckId) => of(all, id).map((c) => c.status);

function log(id: string): void {
  const line = {
    type: "user",
    sessionId: id,
    uuid: `${id}-u1`,
    cwd: at("repo"),
    timestamp: "2026-12-01T10:00:00.000Z",
    message: { role: "user", content: "hello" },
  };
  const project = at("repo").replace(/[^a-zA-Z0-9]/g, "-");
  put(`home/.claude/projects/${project}/${id}.jsonl`, `${JSON.stringify(line)}\n`);
}

/** Every file below the test's directory with its size and time. */
const files = () =>
  readdirSync(base, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const info = statSync(at(name));
      return info.isDirectory() ? name : `${name} ${info.size} ${info.mtimeMs}`;
    });

describe("dz doctor: each check", () => {
  it("Node.js: a version without what the tool needs is a problem", async () => {
    expect(["18.20.0", "22.14.9", "v20.1.0"].map(nodeIsOld)).toEqual([true, true, true]);
    expect(["22.15.0", "v24.0.0"].map(nodeIsOld)).toEqual([false, false]);
    expect(of(await checks({ node: "22.14.0" }), "node")).toEqual([
      {
        id: "node",
        status: "problem",
        text: "Node.js 22.14.0 is too old, 22.15 or later is needed",
        advice: expect.stringContaining("Install Node.js 22.15 or later"),
      },
    ]);
    expect(statuses(await checks(), "node")).toEqual(["ok"]);
  });

  it("config: none is fine, invalid YAML is a problem with its line", async () => {
    expect(of(await checks(), "config")[0]?.text).toContain("the defaults apply");
    put("repo/.daedalyze/config.yaml", "rules:\n  mode: strict\n bad: [\n");
    const all = await checks();
    expect(of(all, "config")).toHaveLength(1);
    expect(of(all, "config")[0]).toMatchObject({ status: "problem" });
    expect(of(all, "config")[0]?.text).toMatch(/config\.yaml: invalid YAML: .* at line \d+/);
    expect(of(all, "config")[0]?.advice).toContain(".daedalyze/config.yaml");
    // What the config does not describe is still checked.
    expect(of(all, "harness")[0]?.text).toBe("harness of Claude Code");
    expect(statuses(all, "docker")).toEqual(["ok"]);
  });

  it("config: names every wrong section, not only the first", async () => {
    put(
      "repo/.daedalyze/config.yaml",
      "lint:\n  rules:\n    no-such-rule: off\ndrift:\n  similarity: 7\nsources:\n  - adapter: customm\n",
    );
    const texts = of(await checks(), "config").map((c) => c.text);
    expect(texts).toHaveLength(3);
    expect(texts.join("\n")).toContain("unknown rule no-such-rule");
    expect(texts.join("\n")).toContain("drift.similarity");
    expect(texts.join("\n")).toContain('sources.0.adapter: there is no adapter "customm"');
  });

  it("config: a source outside the repository is a problem of the config, said once", async () => {
    put("repo/CLAUDE.md", "# Project\n");
    put(
      "repo/.daedalyze/config.yaml",
      "sources:\n  - adapter: custom\n    id: mine\n    root: ../elsewhere\n    kinds:\n      agent: ['*.md']\n",
    );
    const all = await checks();
    expect(statuses(all, "config")).toEqual(["problem"]);
    expect(statuses(all, "harness")).toEqual(["ok"]);
  });

  it("harness: none is a warning", async () => {
    mkdirSync(at("repo"));
    const [found, ...more] = of(await checks(), "harness");
    expect(more).toEqual([]);
    expect(found).toMatchObject({ status: "warning", text: "no harness found here" });
    expect(found?.advice).toContain("CLAUDE.md");
  });

  it("harness: a likely directory without an entry is a warning with the entry", async () => {
    put("repo/CLAUDE.md", "# Project\n");
    put("repo/.ai/agents/reviewer.md", "# Reviewer\n");
    const found = of(await checks(), "harness");
    expect(found.map((c) => c.status)).toEqual(["ok", "warning"]);
    expect(found[1]?.text).toContain(".ai/ looks like a harness");
    expect(found[1]?.advice).toContain("`dz describe --dir .ai`");
  });

  it("user files: says where they are read from and why", async () => {
    const codex = put("codex/config.toml").replace(/[\\/]config\.toml$/, "");
    expect(of(await checks(), "home").map((c) => c.text)).toEqual([
      `user files of Claude Code: ${at("home", ".claude")} (--home)`,
    ]);
    // os.homedir() reads USERPROFILE on Windows and HOME elsewhere.
    vi.stubEnv("USERPROFILE", at("home"));
    vi.stubEnv("HOME", at("home"));
    const env = { CODEX_HOME: codex, CLAUDE_CONFIG_DIR: at("missing") };
    const found = of(await checks({ env }, { home: undefined }), "home");
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ status: "warning", vendor: "claude-code" });
    expect(found[0]?.text).toBe(
      `CLAUDE_CONFIG_DIR names ${at("missing")}, which is not a directory`,
    );
    expect(found[1]).toMatchObject({
      status: "ok",
      vendor: "codex",
      text: `user files of Codex: ${codex} (CODEX_HOME)`,
    });
    const usual = of(await checks({}, { home: undefined }), "home");
    vi.unstubAllEnvs();
    expect(usual[0]?.text).toBe(
      `user files of Claude Code: ${at("home", ".claude")} (CLAUDE_CONFIG_DIR is not set)`,
    );
  });

  it("stores: missing ones are fine", async () => {
    expect(statuses(await checks(), "store")).toEqual(["ok", "ok", "ok"]);
  });

  it("stores: damaged files are problems, and only the cache may be deleted", async () => {
    for (const file of ["cache/daedalyze/store.sqlite", "data/daedalyze/runs.sqlite"])
      put(file, "this is not a database, but it is long enough to be read as one\n".repeat(20));
    const [sessions, runs, labels] = of(await checks(), "store");
    expect(sessions?.status).toBe("problem");
    expect(sessions?.text).toContain("is damaged");
    expect(sessions?.advice).toContain("delete the file and run dz trace import");
    expect(runs?.status).toBe("problem");
    expect(runs?.advice).not.toContain("delete");
    expect(labels?.status).toBe("ok");
  });

  it("stores: never advises to delete a file the user named", async () => {
    const notes = put("notes.md", "# Notes\n\nThe wrong file after --store.\n".repeat(20));
    const found = of(await checks({}, { store: notes, runStore: notes }), "store").slice(0, 2);
    expect(found.map((c) => c.status)).toEqual(["problem", "problem"]);
    expect(found[0]?.advice).toBe("Check that --store names the right file.");
    expect(found[1]?.advice).toBe("Check that --run-store names the right file.");
  });

  it("stores: no access is a problem", async () => {
    // A file where the directory should be: refused on every system, for root too.
    const blocked = join(put("blocked"), "store.sqlite");
    const [sessions, runs] = of(await checks({}, { store: blocked, runStore: blocked }), "store");
    expect(sessions).toMatchObject({ status: "problem" });
    expect(sessions?.text).toContain("no access");
    expect(sessions?.advice).toContain("--store");
    expect(runs?.advice).toContain("--run-store");
  });

  it("stores: other versions", async () => {
    (await TraceStore.open(at("cache/daedalyze/store.sqlite"))).close();
    (await RunStore.open(at("data/daedalyze/runs.sqlite"))).close();
    (await LabelStore.open(at("data/daedalyze/labels.sqlite"))).close();
    const version = (file: string, v: number) => {
      const db = new DatabaseSync(at(file));
      db.exec(`PRAGMA user_version = ${v}`);
      db.close();
    };
    expect(statuses(await checks(), "store")).toEqual(["ok", "ok", "ok"]);
    version("cache/daedalyze/store.sqlite", 1);
    version("data/daedalyze/runs.sqlite", 1);
    version("data/daedalyze/labels.sqlite", 99);
    const [sessions, runs, labels] = of(await checks(), "store");
    expect(sessions).toMatchObject({ status: "warning", advice: "Run dz trace import." });
    expect(runs?.status).toBe("ok");
    expect(labels).toMatchObject({ status: "problem", advice: "Update Daedalyze to read it." });
  });

  it("logs: none, some not imported, all imported", async () => {
    const [none] = of(await checks(), "logs");
    expect(none).toMatchObject({ status: "warning" });
    expect(none?.advice).toContain("trace import --from");

    log("s1");
    const store = at("cache/daedalyze/store.sqlite");
    expect(of(await checks(), "logs")[0]?.text).toBe(
      "1 session log (Claude Code 1), 1 to import (new, changed, or read by an older version)",
    );
    const service = new HarnessService({ path: at("repo"), store, logsHome: at("home") });
    try {
      expect((await service.importTraces()).imported).toBe(1);
      // Also while another process has the store open.
      expect(of(await checks(), "logs")[0]?.text).toContain("all imported");
    } finally {
      await service.close();
    }
    expect(statuses(await checks(), "logs")).toEqual(["ok"]);
    log("s2");
    const [some] = of(await checks(), "logs");
    expect(some).toMatchObject({ status: "warning", advice: "Run dz trace import." });
    expect(some?.text).toContain("2 session logs (Claude Code 2), 1 to import");
  });

  it("vendor CLI: a missing one is a warning that says what needs it", async () => {
    const [found] = of(await checks({ env: { PATH: at("nowhere") } }), "cli");
    expect(found).toMatchObject({ status: "warning", vendor: "claude-code" });
    expect(found?.text).toContain("claude is not on PATH; the judge");
    expect(found?.advice).toContain("Install Claude Code");
    expect(statuses(await checks(), "cli")).toEqual(["ok"]);
  });

  it("vendor CLI: a script of npm on Windows is not taken for a program", () => {
    const dir = join(put("npm/claude.cmd"), "..");
    const env = { Path: [at("nowhere"), dir].join(delimiter) };
    expect(findCommand("claude", { env, platform: "win32" })).toEqual({
      file: join(dir, "claude.cmd"),
      startable: false,
    });
    const file = put("npm/claude.exe");
    expect(findCommand("claude", { env, platform: "win32" })).toEqual({ file, startable: true });
  });

  it("Docker: not installed, not running, silent", async () => {
    const docker = async (exec: DockerExec, dockerTimeout = 1000) => {
      const all = await checks({ docker: exec, dockerTimeout });
      expect(of(all, "image")).toEqual([]);
      expect(statuses(all, "docker")).toEqual(["warning"]);
      return of(all, "docker")[0];
    };
    const absent = await docker(async () => {
      throw new Error("docker is not installed or not on PATH");
    });
    expect(absent?.text).toContain("not installed");
    expect(absent?.advice).toContain("Install Docker");
    const stopped = await docker(async () => answer(1));
    expect(stopped?.text).toContain("not running");
    expect(stopped?.advice).toContain("Start Docker");
    const silent = await docker(
      (_args, options) =>
        new Promise((done) => {
          options?.signal?.addEventListener("abort", () => done({ ...answer(0), code: null }));
        }),
      20,
    );
    expect(silent?.text).toContain("does not answer");
    expect(silent?.advice).toContain("Restart Docker");
  });

  it("sandbox image: not built yet is a warning, and nothing builds it", async () => {
    const asked: string[][] = [];
    const all = await checks({
      docker: async (args) => {
        asked.push(args);
        return args[0] === "version" ? answer(0, "29.2.0") : answer(1);
      },
    });
    expect(of(all, "image")[0]).toMatchObject({ status: "warning" });
    expect(of(all, "image")[0]?.advice).toContain("the first dz run builds it");
    expect(asked.map((a) => a[0])).toEqual(["version", "image"]);
  });

  it("credentials: for the vendors of the harness, by name only", async () => {
    cpSync(join(fixtures, "basic/repo"), at("repo"), { recursive: true });
    const [claude, codex] = of(await checks({ env: { ANTHROPIC_API_KEY: "" } }), "credentials");
    expect(claude).toMatchObject({ status: "warning", vendor: "claude-code" });
    expect(claude?.text).toContain("ANTHROPIC_API_KEY and CLAUDE_CODE_OAUTH_TOKEN are not set");
    expect(claude?.advice).toContain("claude setup-token");
    expect(codex).toMatchObject({ status: "warning", vendor: "codex" });
    expect(codex?.advice).toContain("CODEX_API_KEY");

    const set = await checks();
    expect(of(set, "credentials").map((c) => c.text)).toEqual([
      "credentials of Claude Code: ANTHROPIC_API_KEY set, not verified",
      "credentials of Codex: CODEX_API_KEY set, not verified",
    ]);
    expect(JSON.stringify(set)).not.toContain(SECRET);
  });

  it("changes nothing, not even stores of the former name or with an open log", async () => {
    log("s1");
    put("repo/CLAUDE.md", "# Project\n");
    (await TraceStore.open(at("cache/harness-devtools/store.sqlite"))).close();
    (await RunStore.open(at("cache/harness-devtools/runs.sqlite"))).close();
    machine();
    const before = files();
    const all = await checks();
    expect(of(all, "store").map((c) => c.text)[0]).toContain("harness-devtools");
    expect(of(all, "store").map((c) => c.text)[1]).toContain("harness-devtools");
    // `machine()` writes the same empty program again; only its time may differ.
    const rest = (list: string[]) => list.filter((name) => !name.startsWith("bin"));
    expect(rest(files())).toEqual(rest(before));
  });
});

describe("dz doctor: the command", () => {
  async function dz(args: string[], terminal?: { columns: number; color: boolean }) {
    let out = "";
    let err = "";
    const io = {
      stdout: (t: string) => (out += t),
      stderr: (t: string) => (err += t),
      ...(terminal ? { terminal } : {}),
    };
    const { env } = machine();
    const hooks = { sandbox: { exec: dockerReady, hostEnv: env } };
    const code = await run(
      ["doctor", at("repo"), "--home", at("home"), ...args],
      io as Parameters<typeof run>[1],
      hooks,
    );
    return { code, out, err };
  }

  it("exits with 0 on warnings and 1 on problems, as text and as JSON", async () => {
    put("repo/CLAUDE.md", "# Project\n");
    const fine = await dz([]);
    expect(fine.code).toBe(EXIT.ok);
    expect(fine.out).toMatch(/^ok {7}Node\.js /);
    expect(fine.out).toMatch(/\nwarning {2}no session logs .*\n {9}Work here/);
    expect(fine.out).toMatch(/\n0 problems, 1 warning\n$/);

    put("repo/.daedalyze/config.yaml", "rules: 5\n");
    const broken = await dz(["--format", "json"]);
    expect(broken.code).toBe(EXIT.findings);
    const report = JSON.parse(broken.out);
    expect(report).toMatchObject({ formatVersion: 1, problems: 1, warnings: 1 });
    expect(report.checks.find((c: Check) => c.status === "problem").id).toBe("config");
    expect(broken.out + fine.out).not.toContain(SECRET);
  });

  it("has a layout for a terminal", async () => {
    put("repo/CLAUDE.md", "# Project\n");
    log("s1");
    const { out } = await dz([], { columns: 80, color: false });
    for (const title of ["Basics", "Sessions and results", "Runs and model calls"])
      expect(out).toContain(`${title} ─`);
    expect(out).toMatch(/● ok {5}Node\.js/);
    expect(out).toMatch(/▲ warn {3}1 session log .*\n(.*\n)?.*→ Run dz trace import\./);
    expect(out).toContain("0 problems, 1 warning.");
    for (const line of out.split("\n")) expect(line.length).toBeLessThanOrEqual(120);
  });

  it("a path that is no directory is a usage error", async () => {
    const { code, err } = await dz([]);
    expect(code).toBe(EXIT.config);
    expect(err).toContain("not a directory");
  });
});
