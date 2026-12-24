import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { HarnessService, type SessionHint } from "@daedalyze/server";
import { hintText, LiveModel } from "@daedalyze/server/live-model";
import { afterAll, describe, expect, it, vi } from "vitest";
import { EXIT, program, run } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-cli-hints-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let count = 0;
function setup() {
  const base = join(tmp, String(count++));
  const repo = join(base, "repo");
  const home = join(base, "home");
  const store = join(base, "store.sqlite");
  cpSync(join(fixtures, "basic/repo"), repo, { recursive: true });
  const logs = join(home, ".claude", "projects", encodeProjectDir(repo));
  const sessions = join(home, ".claude", "sessions");
  for (const dir of [logs, sessions]) mkdirSync(dir, { recursive: true });
  const entry = join(sessions, `${process.pid}.json`);
  writeFileSync(
    entry,
    JSON.stringify({ sessionId: "s1", cwd: repo, startedAt: Date.now(), status: "busy" }),
  );
  let n = 0;
  const line = (value: object) =>
    `${JSON.stringify({
      timestamp: new Date(1_800_000_000_000 + n++ * 1000).toISOString(),
      sessionId: "s1",
      uuid: `u${n}`,
      cwd: repo,
      ...value,
    })}\n`;
  /** A reply with one call, and its result. */
  const step = (tool: string, input: object, result: string, failed = false) => {
    const id = `t${n}`;
    const message = {
      id: `m${n}`,
      model: "claude-x",
      content: [{ type: "tool_use", id, name: tool, input }],
      usage: { input_tokens: 1000, output_tokens: 1 },
    };
    const content = [
      {
        type: "tool_result",
        tool_use_id: id,
        content: result,
        ...(failed ? { is_error: true } : {}),
      },
    ];
    appendFileSync(
      join(logs, "s1.jsonl"),
      line({ type: "assistant", message }) +
        line({ type: "user", message: { role: "user", content } }),
    );
  };
  const fail = () => step("Bash", { command: "make secret-target" }, "no such target", true);
  const read = () => step("Read", { file_path: join(repo, "src/a.ts") }, "const a = 1;\n");
  return { repo, home, store, fail, read, end: () => rmSync(entry) };
}

async function daedalyze(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(argv, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) });
  return { code, stdout, stderr };
}

/** Starts `live` and leaves it running. */
function live(...argv: string[]) {
  const out = { stdout: "" };
  const done = program({ stdout: (t) => (out.stdout += t), stderr: () => {} }, () => {}, {
    stopped: () => new Promise(() => {}),
  }).parseAsync(["live", ...argv], { from: "user" });
  return { out, done };
}

const shown = async (t: ReturnType<typeof setup>, ...more: string[]) => {
  await daedalyze("trace", "import", t.repo, "--home", t.home, "--store", t.store);
  return daedalyze("trace", "show", "s1", t.repo, "--store", t.store, ...more);
};
const facts = (h: SessionHint) => [h.kind, h.title, h.advice, h.ts, h.event];

describe("hints in the CLI", () => {
  it("are the same in every place, while the session runs and after its import", async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) t.fail();
    const text = live(t.repo, "--home", t.home);
    const lines = live(t.repo, "--home", t.home, "--format", "json");
    // From before attaching: after the summary.
    await vi.waitFor(() => expect(text.out.stdout).toContain("failed 3 times"), 5000);
    expect(text.out.stdout).toMatch(
      /events so far[\s\S]*\d\d:\d\d:\d\d {3}! {2}Bash failed 3 times/,
    );
    await vi.waitFor(() => expect(lines.out.stdout).toContain('"hint"'), 5000);

    for (let i = 0; i < 2; i++) t.read();
    await vi.waitFor(() => expect(text.out.stdout).toContain("tool.result"), 5000);
    expect(text.out.stdout).not.toContain("the same part");
    t.read();
    // Then once, right after the event that brought it.
    await vi.waitFor(() => expect(text.out.stdout).toContain("the same part 3 times"), 5000);
    t.read();
    await vi.waitFor(
      () => expect(text.out.stdout.match(/tool\.result/g)?.length).toBeGreaterThanOrEqual(4),
      5000,
    );
    t.end();
    await Promise.all([text.done, lines.done]);
    expect(text.out.stdout.match(/the same part/g)).toHaveLength(1);

    const told = lines.out.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .flatMap((l): SessionHint[] => (l.hint ? [l.hint] : []));
    const { hints } = JSON.parse((await shown(t, "--format", "json")).stdout) as {
      hints: SessionHint[];
    };
    expect(hints.map((h) => [h.kind, h.count])).toEqual([
      ["same-failure", 3],
      ["stuck", 3],
      ["reread", 4],
    ]);
    // The session page asks the server; the Live screen folds the events of the log itself.
    const service = new HarnessService({ path: t.repo, store: t.store, logsHome: t.home });
    try {
      const ref = { vendor: "claude-code", sessionId: "s1" };
      expect((await service.hints(ref)).hints).toEqual(hints);
      const screen = new LiveModel(await service.structure(), ref.vendor);
      screen.fold((await service.liveEvents({ ...ref, past: true })).events);
      expect(
        screen.hints.list.map((h) => [h.kind, ...hintText(screen, h, t.repo), h.ts, h.count]),
      ).toEqual(hints.map((h) => [h.kind, h.title, h.advice, h.ts, h.count]));
    } finally {
      await service.close();
    }
    // `live` tells of the third read when it comes, the import knows of the fourth.
    expect(told.map(facts).slice(0, 2)).toEqual(hints.map(facts).slice(0, 2));
    expect(told[2]).toMatchObject({ kind: "reread", count: 3, ts: hints[2]?.ts });
  });

  it("come after the timeline, and say so when there are none", async () => {
    const t = setup();
    t.fail();
    expect((await shown(t)).stdout).toMatch(/\nhints: none\n$/);
    for (let i = 0; i < 2; i++) t.fail();
    const { code, stdout } = await shown(t);
    expect(code).toBe(EXIT.ok);
    expect(stdout).toMatch(
      /\nhints:\n +\+5s {2}Bash failed 3 times with the same input\n +If there/,
    );
    expect(stdout).not.toContain("secret-target");
  });

  it("follow the thresholds of the config, and a wrong one is an error with its path", async () => {
    const t = setup();
    for (let i = 0; i < 2; i++) t.fail();
    mkdirSync(join(t.repo, ".daedalyze"), { recursive: true });
    const config = join(t.repo, ".daedalyze/config.yaml");
    writeFileSync(config, "hints:\n  same_failure: 2\n  stuck: off\n");
    const { hints } = JSON.parse((await shown(t, "--format", "json")).stdout);
    expect(hints.map((h: SessionHint) => h.kind)).toEqual(["same-failure"]);
    writeFileSync(config, "hints:\n  heavy: { share: 20 }\n");
    for (const command of [
      ["trace", "show", "s1", t.repo, "--store", t.store],
      ["live", t.repo, "--home", t.home],
    ]) {
      const { code, stderr } = await daedalyze(...command);
      expect(code).toBe(EXIT.config);
      expect(stderr).toContain("hints.heavy.share");
    }
  });
});
