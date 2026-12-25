import type { watch as fsWatch } from "node:fs";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ReadLog } from "@daedalyze/adapter-kit";
import { localCounter } from "@daedalyze/engine";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { type ChangedNotification, HarnessService, HarnessWatcher } from "../src/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-watch-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const QUIET = 100;
// The machines of the CI are up to ten times slower than a desktop.
const PATIENCE = { timeout: 20_000, interval: 20 };
vi.setConfig({ testTimeout: 60_000 });
/**
 * On macOS the watches of a process share one stream of events, which starts anew with
 * every new or closed watch: cases side by side would lose each other's changes.
 */
const suite = process.platform === "darwin" ? describe : describe.concurrent;
/** Shared: each one loads its tables for most of a second, with everything else standing still. */
const counter = localCounter();

/** Called after a file was read, by its path. One hook for all cases, which run side by side. */
const afterRead = new Map<string, () => void>();
const noteFile = ReadLog.prototype.file;
ReadLog.prototype.file = function (root, path, text) {
  noteFile.call(this, root, path, text);
  if (typeof text === "string") afterRead.get(path)?.();
};
afterAll(() => {
  ReadLog.prototype.file = noteFile;
});

function put(root: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

const skill = (name: string) => `---\nname: ${name}\ndescription: About ${name}.\n---\nDo it.\n`;

async function start(
  files: Record<string, string>,
  options: { recursive?: boolean; watch?: typeof fsWatch; home?: Record<string, string> } = {},
) {
  const dir = mkdtempSync(join(tmp, "case-"));
  const [root, home] = [join(dir, "repo"), join(dir, "home")];
  mkdirSync(home, { recursive: true });
  put(root, files);
  if (options.home) put(home, options.home);
  const service = new HarnessService({
    path: root,
    home,
    logsHome: home,
    store: ":memory:",
    counter,
    ...(options.home ? { user: true } : {}),
  });
  onTestFinished(() => service.close());
  const notes: ChangedNotification[] = [];
  service.onChanged((note) => notes.push(note));
  await service.initialize();
  const { recursive, watch } = options;
  await service.watch({
    quiet: QUIET,
    ...(recursive === undefined ? {} : { recursive }),
    ...(watch ? { watch } : {}),
  });
  const state = service.watchState;
  // The first watches bring one more look at the files.
  await sleep(QUIET * 4);
  expect(notes).toEqual([]);
  const next = async (count = 1) => {
    await vi.waitFor(() => expect(notes).toHaveLength(count), PATIENCE);
    // Nothing comes after it.
    await sleep(QUIET * 4);
    expect(notes).toHaveLength(count);
    return notes[count - 1];
  };
  /** Waits long enough for a notification that must not come. */
  const silence = async () => {
    await sleep(QUIET * 8);
    expect(notes).toEqual([]);
  };
  const names = async () => (await service.ir({})).nodes.map((n) => n.name);
  return { root, home, service, notes, next, silence, names, state };
}

const BASIC = { "CLAUDE.md": "# Rules\n\nBe brief.\n", "src/index.ts": "export {};\n" };

suite.each([
  ["as the platform does by default", {}],
  ["one watch per directory", { recursive: false }],
])("watching, %s", (_name, mode) => {
  it("reports a change once, however many writes it took", async () => {
    const { root, next, service } = await start(BASIC, mode);
    for (let i = 0; i < 5; i++) put(root, { "CLAUDE.md": `# Rules ${i}\n` });
    expect(await next()).toEqual({
      reason: "files",
      files: [{ file: "CLAUDE.md", change: "changed" }],
      tokens: [{ vendor: "claude-code", before: expect.any(Number), after: expect.any(Number) }],
    });
    expect(service.watchState).toEqual({ state: "on" });
  });

  it("sees a new file, in a new directory too, and goes on watching there", async () => {
    const { root, next, names } = await start(BASIC, mode);
    put(root, { ".claude/skills/deploy/SKILL.md": skill("deploy") });
    expect(await next()).toMatchObject({
      files: [{ file: ".claude/skills/deploy/SKILL.md", change: "added" }],
    });
    expect(await names()).toContain("deploy");
    put(root, { ".claude/skills/deploy/SKILL.md": skill("ship") });
    expect(await next(2)).toMatchObject({
      files: [{ file: ".claude/skills/deploy/SKILL.md", change: "changed" }],
    });
  });

  it("sees a deleted file and a deleted directory that comes back", async () => {
    const file = ".claude/skills/deploy/SKILL.md";
    const { root, next, names } = await start({ ...BASIC, [file]: skill("deploy") }, mode);
    rmSync(join(root, ".claude/skills"), { recursive: true });
    expect(await next()).toMatchObject({ files: [{ file, change: "removed" }] });
    expect(await names()).not.toContain("deploy");
    put(root, { [file]: skill("deploy") });
    expect(await next(2)).toMatchObject({ files: [{ file, change: "added" }] });
  });

  it("sees an editor that writes a new file and renames it over the old one", async () => {
    const { root, next } = await start(BASIC, mode);
    for (const count of [1, 2]) {
      put(root, { "CLAUDE.md.tmp": `# Rules, version ${count}\n` });
      renameSync(join(root, "CLAUDE.md.tmp"), join(root, "CLAUDE.md"));
      expect(await next(count)).toMatchObject({
        files: [{ file: "CLAUDE.md", change: "changed" }],
      });
    }
  });

  it("sees what the harness reads by reference: imports, scenarios, the config", async () => {
    const { root, next } = await start(
      { ...BASIC, "CLAUDE.md": "See @docs/style.md\n", "docs/style.md": "Short.\n" },
      mode,
    );
    put(root, { "docs/style.md": "Shorter.\n" });
    expect(await next()).toMatchObject({ files: [{ file: "docs/style.md", change: "changed" }] });
    put(root, { ".daedalyze/scenarios/a.yaml": "name: a\n" });
    expect(await next(2)).toMatchObject({
      files: [{ file: ".daedalyze/scenarios/a.yaml", change: "added" }],
    });
  });

  it("is silent about other files and about a file written with the same text", async () => {
    const { root, silence } = await start(BASIC, mode);
    put(root, {
      "src/index.ts": "export const a = 1;\n",
      "src/new.ts": "export {};\n",
      "src/deep/er.ts": "export {};\n",
      "node_modules/x/CLAUDE.md": "# Not ours\n",
      "CLAUDE.md": BASIC["CLAUDE.md"],
    });
    await silence();
  });

  it("keeps the last good harness while the config is broken", async () => {
    const { root, service, silence, next, names } = await start(BASIC, mode);
    put(root, { ".daedalyze/config.yaml": "lint: [" });
    await vi.waitFor(() => expect(service.watchState.message).toMatch(/config\.yaml/), PATIENCE);
    await silence();
    expect(await names()).toContain("CLAUDE.md");
    put(root, { ".daedalyze/config.yaml": "{}\n" });
    expect(await next()).toMatchObject({ reason: "files" });
    expect(service.watchState).toEqual({ state: "on" });
  });

  it("watches the user layer when it is read, not the state kept next to it", async () => {
    const { home, notes, next } = await start(BASIC, {
      ...mode,
      home: { ".claude/CLAUDE.md": "# Mine\n", ".claude.json": "{}" },
    });
    put(home, { ".claude.json": '{"numStartups":2}', ".claude/projects/p/s.jsonl": "{}\n" });
    await sleep(QUIET * 8);
    expect(notes).toEqual([]);
    put(home, { ".claude/CLAUDE.md": "# Mine, new\n" });
    expect(await next()).toMatchObject({
      files: [{ file: "~/.claude/CLAUDE.md", change: "changed" }],
    });
  });

  it("names the file in every note when it changes in the middle of a reading", async () => {
    const { root, service, notes } = await start(BASIC, mode);
    const file = join(root, "CLAUDE.md");
    onTestFinished(() => void afterRead.delete(file));
    // Several adapters read the file: written after the first, the second, ... of them.
    for (const turn of [1, 2, 3, 4, 5]) {
      let reads = 0;
      afterRead.set(file, () => {
        if (++reads === turn) writeFileSync(file, `# Rules\n${"\nBe brief.\n".repeat(turn + 1)}`);
      });
      notes.length = 0;
      put(root, { "CLAUDE.md": `# Turn ${turn}\n` });
      // One note, or two when the first text was read as well; none about nothing.
      await vi.waitFor(() => expect(reads).toBeGreaterThan(turn), PATIENCE);
      await sleep(QUIET * 8);
      expect(notes.length).toBeGreaterThan(0);
      for (const { files } of notes)
        expect(files).toEqual([{ file: "CLAUDE.md", change: "changed" }]);
    }
    expect(service.watchState).toEqual({ state: "on" });
  });

  it("does not report again what a reload has read", async () => {
    const { root, service, notes } = await start(BASIC, mode);
    put(root, { "CLAUDE.md": "# Other\n" });
    await service.reload();
    await sleep(QUIET * 8);
    expect(notes).toEqual([{ reason: "reload" }]);
  });
});

suite("watching", () => {
  it("is off until it is asked for", () => {
    expect(new HarnessService({ path: tmp }).watchState).toEqual({ state: "off" });
  });

  it("counts the start of every vendor before and after, one change after the other", async () => {
    const { root, next, service } = await start(BASIC);
    const total = async (vendor: string) =>
      (await service.overview()).contexts.find((b) => b.vendor === vendor && b.agent === null)
        ?.total;
    const first = await total("claude-code");
    put(root, { "CLAUDE.md": `# Rules\n\n${"Be brief and clear. ".repeat(40)}\n` });
    const longer = (await next())?.tokens;
    const second = await total("claude-code");
    expect(longer).toEqual([{ vendor: "claude-code", before: first, after: second }]);
    expect(second).toBeGreaterThan(first as number);
    put(root, { ".codex/config.toml": 'model = "gpt-5"\n', "AGENTS.md": "# Agents\n" });
    expect((await next(2))?.tokens).toEqual([
      { vendor: "claude-code", before: second, after: await total("claude-code") },
      { vendor: "codex", before: null, after: await total("codex") },
    ]);
  });

  it("follows the user layer from the moment it is switched on", async () => {
    const { home, service, notes, next } = await start(BASIC);
    put(home, { ".claude/CLAUDE.md": "# Mine\n" });
    await sleep(QUIET * 4);
    expect(notes).toEqual([]);
    await service.layers({ user: true });
    await sleep(QUIET * 8);
    expect(notes).toEqual([{ reason: "reload" }]);
    put(home, { ".claude/CLAUDE.md": "# Mine, new\n" });
    expect(await next(2)).toMatchObject({
      reason: "files",
      files: [{ file: "~/.claude/CLAUDE.md", change: "changed" }],
    });
  });

  it("says when the system refuses, and the server goes on", async () => {
    const refuse = (() => {
      throw Object.assign(new Error("ENOSPC: no watches left"), { code: "ENOSPC" });
    }) as unknown as typeof fsWatch;
    const { root, service, notes, names, state } = await start(BASIC, { watch: refuse });
    expect(state.state).toBe("failed");
    expect(service.watchState).toEqual({ state: "failed", message: "ENOSPC: no watches left" });
    expect((await service.initialize()).watch).toEqual(service.watchState);
    put(root, { "AGENTS.md": "# Agents\n" });
    await service.reload();
    expect(notes).toEqual([{ reason: "reload" }]);
    expect(await names()).toContain("AGENTS.md");
  });

  it("keeps a change that comes while the harness is being read", async () => {
    const root = mkdtempSync(join(tmp, "case-"));
    put(root, { "a.md": "a", "sub/b.md": "b" });
    const report: ((event: string, name: string) => void)[] = [];
    const watch = ((_path: string, _options: unknown, listener: (typeof report)[number]) => {
      report.push(listener);
      return { on: () => {}, close: () => {} };
    }) as unknown as typeof fsWatch;
    let due = 0;
    const options = { quiet: 50, recursive: true, watch, onFail: () => {} };
    const watcher = new HarnessWatcher(root, { ...options, onDue: () => due++ });
    onTestFinished(() => watcher.close());
    const read = (...files: string[]) => {
      const log = new ReadLog();
      log.dir(root, root, [], () => false);
      for (const file of files) log.file(root, join(root, file), "text");
      return log;
    };
    await watcher.begin()(read("a.md"));
    // The first watch asks for one more look.
    await vi.waitFor(() => expect(due).toBe(1), PATIENCE);

    // Something else starts the wait, which ends in the middle of the reading.
    report[0]?.("change", "other.md");
    const done = watcher.begin();
    report[0]?.("change", join("sub", "b.md"));
    await sleep(150);
    expect(due).toBe(1);
    await done(read("a.md", "sub/b.md"));
    await vi.waitFor(() => expect(due).toBe(2), PATIENCE);
  });

  it("looks again after a watch is closed: macOS may have lost a change", async () => {
    const root = mkdtempSync(join(tmp, "case-"));
    put(root, { "a.md": "a", "sub/b.md": "b" });
    const watch = (() => ({ on: () => {}, close: () => {} })) as unknown as typeof fsWatch;
    let due = 0;
    const options = { quiet: 50, recursive: false, watch, onFail: () => {} };
    const watcher = new HarnessWatcher(root, { ...options, onDue: () => due++ });
    onTestFinished(() => watcher.close());
    const read = (...files: string[]) => {
      const log = new ReadLog();
      for (const file of files) log.file(root, join(root, file), "text");
      return log;
    };
    await watcher.begin()(read("a.md", "sub/b.md"));
    await vi.waitFor(() => expect(due).toBe(1), PATIENCE);
    await watcher.begin()(read("a.md"));
    await vi.waitFor(() => expect(due).toBe(2), PATIENCE);
    // Nothing came or went: no further look.
    await watcher.begin()(read("a.md"));
    await sleep(200);
    expect(due).toBe(2);
  });
});
