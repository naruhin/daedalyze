import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TraceEvent } from "@daedalyze/ir";
import { TraceStore } from "@daedalyze/store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { harnessHistory, historyCommit } from "../src/history.ts";
import {
  ADAPTERS,
  compareCommit,
  dispatch,
  ErrorCodes,
  HarnessService,
  loadHarness,
  trendChange,
  trendNumber,
  trendsOf,
} from "../src/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-trends-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 24, 12).getTime();
/** Noon, this many days ago. */
const ago = (days: number) => NOW - days * DAY;
const iso = (ms: number) => new Date(ms).toISOString();

const git = (dir: string, args: string[], at = NOW) =>
  execFileSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
      GIT_AUTHOR_DATE: iso(at),
      GIT_COMMITTER_DATE: iso(at),
    },
  }).trim();

/** Writes files (`null` removes one) and commits them at a time; gives back the commit. */
function commit(dir: string, at: number, message: string, files: Record<string, string | null>) {
  for (const [file, text] of Object.entries(files)) {
    if (text === null) rmSync(join(dir, file));
    else {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
  }
  git(dir, ["add", "-A"], at);
  git(dir, ["commit", "-q", "-m", message], at);
  return git(dir, ["rev-parse", "HEAD"]);
}

const repo = join(tmp, "repo");
const sha: Record<string, string> = {};
let store: TraceStore;

function put(vendor: string, id: string, start: number, over: { context?: number; end?: number }) {
  const base = { sessionId: id, vendor, agentPath: ["main"], refs: [], origin: "observed" };
  const at = iso(start);
  store.putSession({
    vendor,
    sessionId: id,
    cwd: repo,
    sources: [],
    events: [
      { ...base, ts: at, type: "session.start", from: "log", vendorVersion: "1.0.0" },
      {
        ...base,
        ts: at,
        type: "model.call",
        model: "m",
        inputTokens: over.context ?? 1000,
        outputTokens: 1,
      },
      { ...base, ts: iso(over.end ?? start + 1000), type: "session.end" },
    ] as TraceEvent[],
  });
}

beforeAll(async () => {
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  sha.first = commit(repo, ago(30), "Start", {
    "CLAUDE.md": "Rules, see @docs/style.md\n",
    "docs/style.md": "Style\n",
    "AGENTS.md": "For Codex\n",
    "src/a.ts": "1\n",
    ".claude/skills/old/SKILL.md": "---\nname: old\ndescription: Old skill\n---\nText\n",
  });
  sha.code = commit(repo, ago(20), "Code only", { "src/a.ts": "2\n" });
  git(repo, ["checkout", "-q", "-b", "topic"]);
  commit(repo, ago(12), "wip", { "CLAUDE.md": "Shorter, see @docs/style.md\n" });
  commit(repo, ago(11), "wip 2", { ".claude/skills/old/SKILL.md": null });
  git(repo, ["checkout", "-q", "main"]);
  git(
    repo,
    ["merge", "-q", "--no-ff", "topic", "-m", "Merge pull request #1", "-m", "Trim"],
    ago(10),
  );
  sha.merge = git(repo, ["rev-parse", "HEAD"]);
  sha.agents = commit(repo, ago(6), "Agents", { "AGENTS.md": "For Codex, more\n" });
  sha.imported = commit(repo, ago(4), "Style \u001b[31mred", { "docs/style.md": "New style\n" });
  sha.nested = commit(repo, ago(3), "Test data", {
    "test/data/.mcp.json": "{}\n",
    "test/data/.codex/config.toml": "a = 1\n",
  });

  store = await TraceStore.open(join(tmp, "store.sqlite"));
  for (let i = 0; i < 6; i++) put("claude-code", `before${i}`, ago(17) + i, { context: 2000 });
  put("claude-code", "across", ago(11), { end: ago(9) });
  for (let i = 0; i < 3; i++) put("claude-code", `after${i}`, ago(8) + i, { context: 1500 });
  put("codex", "c1", ago(5), {});
});
afterAll(() => store.close());

const load = (path = repo) => loadHarness({ path });

describe("the places of a harness", () => {
  it("are globs git understands, and cover what the adapter reads", () => {
    const withLogs = ADAPTERS.filter((a) => a.importTrace);
    expect(withLogs.map((a) => a.id)).toEqual(["claude-code", "codex", "copilot-cli"]);
    for (const { harnessFiles } of withLogs) {
      const { upward = [], anywhere = [] } = harnessFiles ?? {};
      expect(upward.length).toBeGreaterThan(0);
      for (const glob of [...upward, ...anywhere]) expect(glob).toMatch(/^[\w.*/-]+$/);
      for (const glob of upward) expect(glob).not.toMatch(/^\*\*/);
      for (const glob of anywhere) expect(glob).toMatch(/^\*\*\//);
    }
  });
});

describe("harnessHistory", () => {
  const paths = { globs: ["**/CLAUDE.md", ".claude/skills/**"], files: ["docs/style.md"] };

  it("has a merge as one commit, named by its title, with files that are gone", async () => {
    const { state, commits } = await harnessHistory(repo, paths, ago(60));
    expect(state).toBe("read");
    expect(commits.map((c) => c.sha)).toEqual([sha.imported, sha.merge, sha.first]);
    expect(commits[1]).toMatchObject({
      title: "Trim",
      at: ago(10),
      files: [
        { file: ".claude/skills/old/SKILL.md", change: "removed" },
        { file: "CLAUDE.md", change: "changed" },
      ],
    });
    expect(commits[2]?.files.every((f) => f.change === "added")).toBe(true);
  });

  it("starts at a moment, and works from a directory of the repository", async () => {
    const since = await harnessHistory(repo, paths, ago(9));
    expect(since.commits.map((c) => c.sha)).toEqual([sha.imported]);
    const below = await harnessHistory(
      join(repo, "test/data"),
      { globs: [".mcp.json"], files: [] },
      0,
    );
    expect(below.commits.map((c) => c.files)).toEqual([
      [
        { file: ".codex/config.toml", change: "added" },
        { file: ".mcp.json", change: "added" },
      ],
    ]);
  });

  it("says when there is no history", async () => {
    const bare = join(tmp, "plain");
    mkdirSync(bare);
    expect(await harnessHistory(bare, paths, 0)).toEqual({ state: "none", commits: [] });
    git(bare, ["init", "-q"]);
    expect(await harnessHistory(bare, paths, 0)).toEqual({ state: "none", commits: [] });
  });

  it("does not take the end of a shallow clone for a change of everything", async () => {
    const clone = join(tmp, "shallow");
    git(tmp, ["clone", "-q", "--depth", "3", `file://${repo.replace(/\\/g, "/")}`, clone]);
    const { state, commits } = await harnessHistory(clone, paths, 0);
    expect(state).toBe("cut");
    expect(commits.map((c) => c.sha)).toEqual([sha.imported]);
  });

  it("fetches nothing for a partial clone, and says that commits are missing", async () => {
    const clone = join(tmp, "partial");
    git(repo, ["config", "uploadpack.allowFilter", "true"]);
    const url = `file://${repo.replace(/\\/g, "/")}`;
    git(tmp, ["clone", "-q", "--filter=tree:0", "--no-checkout", url, clone]);
    const packs = () => readdirSync(join(clone, ".git/objects/pack")).sort();
    const before = packs();
    expect(await harnessHistory(clone, paths, 0)).toEqual({ state: "failed", commits: [] });
    expect(packs()).toEqual(before);
  });

  it("finds one commit by an id, and none by anything else", async () => {
    expect((await historyCommit(repo, String(sha.code).slice(0, 8)))?.files).toEqual([
      { file: "src/a.ts", change: "changed" },
    ]);
    expect(await historyCommit(repo, "0123456")).toBeUndefined();
    expect(await historyCommit(repo, "--all")).toBeUndefined();
  });
});

describe("trendsOf", () => {
  it("gives each vendor its own sessions and the commits of its own harness", async () => {
    const got = await trendsOf(await load(), store, {}, { now: NOW });
    expect(got).toMatchObject({ history: "read", fewSessions: 5, withoutLogs: [] });
    expect(got.weeks).toHaveLength(12);
    const [claude, codex] = got.vendors;
    expect(claude).toMatchObject({ vendor: "claude-code", sessions: 10 });
    // An imported file counts; code, the files of Codex and test data do not.
    expect(claude?.commits.map((c) => [c.sha, c.before, c.after])).toEqual([
      [sha.imported, 10, 0],
      [sha.merge, 6, 3],
      [sha.first, 0, 10],
    ]);
    expect(codex).toMatchObject({ vendor: "codex", sessions: 1 });
    expect(codex?.commits.map((c) => c.sha)).toEqual([sha.agents, sha.first]);
    expect(codex?.commits[1]?.files).toEqual([{ file: "AGENTS.md", change: "added" }]);
  });

  it("shows fewer weeks and one vendor when asked to", async () => {
    const got = await trendsOf(await load(), store, { weeks: 1, vendor: "codex" }, { now: NOW });
    expect(got.weeks).toHaveLength(1);
    expect(got.vendors.map((v) => v.vendor)).toEqual(["codex"]);
  });

  it("marks what a directory above the launch directory gives to it", async () => {
    const harness = await loadHarness({ path: repo, launch: "test/data" });
    const got = await trendsOf(harness, store, { vendor: "codex" }, { now: NOW });
    expect(got.vendors[0]?.commits.map((c) => c.sha)).toEqual([sha.nested, sha.agents, sha.first]);
  });
});

describe("compareCommit", () => {
  it("compares the sessions on both sides and leaves out the one in between", async () => {
    const got = await compareCommit(await load(), store, {
      vendor: "claude-code",
      commit: String(sha.merge),
    });
    expect(got).toMatchObject({ across: 1, limit: 20, alsoChanged: [], others: [] });
    expect([got.before.sessions, got.after.sessions]).toEqual([6, 3]);
    expect([got.before.few, got.after.few]).toEqual([false, true]);
    const { before, after } = got;
    expect(trendChange("context", before.values.context, after.values.context)).toBe("−500");
  });

  it("names the other harness commits between the sessions", async () => {
    const got = await compareCommit(await load(), store, {
      vendor: "claude-code",
      commit: String(sha.code),
    });
    expect(got.commit.fileCount).toBe(0);
    expect(got.others.map((c) => c.sha)).toEqual([sha.merge]);
  });
});

describe("the methods", () => {
  it("answer, and take a commit by its id only", async () => {
    const svc = new HarnessService({ path: repo, store: join(tmp, "store.sqlite") });
    const context = { signal: new AbortController().signal, notify: () => {} };
    const ask = (method: string, params: unknown) => dispatch(svc, method, params, context);
    try {
      expect(await ask("trends/get", { weeks: 52 })).toMatchObject({
        vendors: [{ vendor: "claude-code" }, { vendor: "codex" }],
      });
      expect(await ask("trends/compare", { vendor: "codex", commit: sha.agents })).toMatchObject({
        before: { sessions: 0 },
      });
      const invalid = { code: ErrorCodes.InvalidParams };
      for (const commitId of ["HEAD", "--all", "main..topic", ""])
        await expect(
          ask("trends/compare", { vendor: "codex", commit: commitId }),
        ).rejects.toMatchObject(invalid);
      await expect(ask("trends/get", { weeks: 53 })).rejects.toMatchObject(invalid);
      await expect(ask("trends/compare", { vendor: "codex", commit: "0123456" })).rejects.toThrow(
        "no commit 0123456",
      );
    } finally {
      await svc.close();
    }
  });
});

describe("the numbers of the trends", () => {
  const value = (n: number | null) => ({ value: n, of: 1 });

  it("add up as they are shown", () => {
    expect(trendNumber("context", 39231.4)).toBe("39,231");
    expect(trendNumber("failures", 2.0852)).toBe("2.1%");
    expect(trendNumber("denials", null)).toBe("–");
    // 1.26 and 1.14 are shown as 1.3 and 1.1.
    expect(trendChange("failures", value(1.26), value(1.14))).toBe("−0.2 points");
    expect(trendChange("compactions", value(1.24), value(1.16))).toBe("same");
    expect(trendChange("components", value(1), value(null))).toBe("–");
    expect(trendChange("context", value(100), value(1200))).toBe("+1,100");
  });
});
