import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type LayerSet, ReadLog, recordReads } from "@daedalyze/adapter-kit";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  ADAPTERS,
  type Harness,
  type HarnessOptions,
  homeOf,
  homeRef,
  loadHarness,
  movedHomeOf,
  traceState,
} from "../src/host.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-moved-"));
afterEach(() => vi.unstubAllEnvs());
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const VARIABLES = { CLAUDE_CONFIG_DIR: ".claude", CODEX_HOME: ".codex", COPILOT_HOME: ".copilot" };

/** Files with keys, accounts and sessions; the ones next to them are read. */
const PRIVATE = [
  ".claude/.credentials.json",
  ".claude/history.jsonl",
  ".claude/projects/-repo/session.jsonl",
  ".codex/auth.json",
  ".codex/history.jsonl",
  ".copilot/config.json",
  ".copilot/mcp-secrets/key.json",
];

function put(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

let n = 0;
/** The home of a fixture, once as it is and once with the vendor directories elsewhere. */
function homes(fixture: string, elsewhere: (home: string) => string) {
  const dir = join(tmp, String(n++));
  const [usual, home] = [join(dir, "usual"), join(dir, "home")];
  cpSync(join(fixtures, fixture, "home"), usual, { recursive: true });
  for (const file of PRIVATE) put(join(usual, file), '{"secret":"never-read"}');
  cpSync(usual, home, { recursive: true });
  const env: Record<string, string> = {};
  for (const [name, directory] of Object.entries(VARIABLES)) {
    env[name] = join(elsewhere(home), directory.slice(1));
    mkdirSync(dirname(env[name]), { recursive: true });
    renameSync(join(home, directory), env[name]);
    // What is left in the usual place belongs to nobody.
    put(join(home, directory, "skills/stale/SKILL.md"), "---\ndescription: Stale\n---\n");
  }
  const state = join(home, ".claude.json");
  if (existsSync(state)) renameSync(state, join(env.CLAUDE_CONFIG_DIR as string, ".claude.json"));
  return { usual, home, env };
}

/** The process as it runs for the owner of `home`. */
function live(home: string, env: Record<string, string>): void {
  // os.homedir() reads USERPROFILE on Windows and HOME elsewhere.
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("HOME", home);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}

const withHome = readdirSync(fixtures).filter((name) => existsSync(join(fixtures, name, "home")));

describe("vendor directories that variables move", () => {
  it.each(
    withHome.flatMap((name) => [
      [name, "outside the home", (home: string) => join(home, "../elsewhere")] as const,
      [name, "in the home", (home: string) => join(home, "work")] as const,
    ]),
  )("%s: the harness is the same %s, and private files stay closed", async (name, _, to) => {
    const { usual, home, env } = homes(name, to);
    const managed = join(fixtures, name, "managed");
    const options: HarnessOptions = {
      path: join(fixtures, name, "repo"),
      user: true,
      managedDirs: existsSync(managed) ? { "claude-code": managed } : {},
    };
    live(usual, {});
    const before = await loadHarness(options);
    live(home, env);
    const log = new ReadLog();
    const after = await recordReads(log, () => loadHarness(options));

    expect(before.ir.nodes.some((node) => node.source.file.startsWith("~/"))).toBe(true);
    expect(after.ir).toEqual(before.ir);
    expect(after.diagnostics).toEqual(before.diagnostics);
    const closed = PRIVATE.flatMap((file) => {
      const [name, directory] =
        Object.entries(VARIABLES).find(([, dir]) => file.startsWith(`${dir}/`)) ?? [];
      return name && directory
        ? [resolve(env[name] as string, file.slice(directory.length + 1))]
        : [];
    });
    expect(closed.filter((file) => log.files.has(file))).toEqual([]);
    expect(closed.every((file) => existsSync(file))).toBe(true);
  });

  it("are left alone for a home that is given", async () => {
    const { usual, home, env } = homes("workspace", (dir) => join(dir, "../elsewhere"));
    live(home, env);
    const options = { path: join(fixtures, "workspace", "repo"), user: true, managedDirs: {} };
    const given = await loadHarness({ ...options, home: usual });
    expect(given.repo.movedHome).toBeUndefined();
    vi.unstubAllEnvs();
    live(usual, {});
    expect(given.ir).toEqual((await loadHarness(options)).ir);
  });

  it("have the session logs", async () => {
    const root = join(tmp, "repo-of-sessions");
    mkdirSync(root);
    const [home, codex] = [join(tmp, "session-home"), join(tmp, "session-codex")];
    const meta = { id: "0199a213-81c0-7800-8aa1-bbab2a035a53", cwd: root };
    const file =
      "sessions/2026/12/27/rollout-2026-12-27T10-00-00-0199a213-81c0-7800-8aa1-bbab2a035a53.jsonl";
    put(
      join(codex, file),
      `${JSON.stringify({ timestamp: "2026-12-27T10:00:00Z", type: "session_meta", payload: meta })}\n`,
    );
    mkdirSync(home);
    const logs = async () => (await traceState(root, null)).find((s) => s.vendor === "codex")?.logs;
    live(home, {});
    expect(await logs()).toBe(0);
    live(home, { CODEX_HOME: codex });
    expect(await logs()).toBe(1);
  });

  it("are given by the variables: an empty one counts as not set", () => {
    expect(movedHomeOf({ CODEX_HOME: "", CLAUDE_CONFIG_DIR: undefined })).toEqual({});
    expect(movedHomeOf({ CLAUDE_CONFIG_DIR: "work" })).toEqual({
      ".claude": { path: resolve("work") },
      ".claude.json": { path: resolve("work/.claude.json"), file: true },
    });
    const declared = ADAPTERS.flatMap(({ homeVariable: v }) => (v ? [[v.name, v.directory]] : []));
    expect(Object.fromEntries(declared)).toEqual(VARIABLES);
    expect(homeRef("given")).toEqual({ homeDir: resolve("given") });
  });

  it("name the files of a session as the harness does", () => {
    const layers: LayerSet = ["user"];
    const moved = { ".codex": { path: resolve("elsewhere") } };
    const repo = { root: resolve("repo"), homeDir: resolve("home"), movedHome: moved };
    const harness = { repo, layers } as unknown as Harness;
    expect(homeOf(harness)).toEqual({ home: resolve("home"), moved });
  });
});
