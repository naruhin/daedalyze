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
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LabelStore } from "@daedalyze/store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Terminal } from "../src/common.ts";
import { EXIT, program, run } from "../src/index.ts";
import { Page } from "../src/page.ts";
import { cliCommand, uiPort } from "../src/serve.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const basic = join(fixtures, "basic/repo");
const tmp = mkdtempSync(join(tmpdir(), "dz-views-"));
const previous = process.env.XDG_CACHE_HOME;
process.env.XDG_CACHE_HOME = join(tmp, "cache");
const previousData = process.env.XDG_DATA_HOME;
process.env.XDG_DATA_HOME = join(tmp, "data");
afterAll(() => {
  if (previous === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = previous;
  if (previousData === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = previousData;
  rmSync(tmp, { recursive: true, force: true });
});

const ESC = "\u001b";
const WIDE: Terminal = { columns: 120, color: false };

async function dz(terminal: Terminal | undefined, ...argv: string[]) {
  let out = "";
  const io = { stdout: (t: string) => (out += t), stderr: () => {} };
  const code = await run(argv, terminal ? { ...io, terminal } : io);
  return { code, out };
}

/** A copy of the fixture with sessions in a store of its own. */
const repo = join(tmp, "basic");
const store = join(tmp, "store.sqlite");
beforeAll(async () => {
  cpSync(basic, repo, { recursive: true });
  const logs = join(tmp, "home/.claude/projects", repo.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(logs, { recursive: true });
  for (const name of ["S1.jsonl", "S2.jsonl"]) {
    const text = readFileSync(join(fixtures, "traces/claude-code/project", name), "utf8");
    writeFileSync(join(logs, name), text.replaceAll("/w/basic", repo.replace(/\\/g, "/")));
  }
  const args = ["trace", "import", repo, "--home", join(tmp, "home"), "--store", store];
  expect((await dz(undefined, ...args)).code).toBe(EXIT.ok);
}, 20_000);

const COMMANDS: Record<string, () => string[]> = {
  scan: () => ["scan", repo],
  lint: () => ["lint", repo],
  budget: () => ["budget", repo],
  drift: () => ["drift", repo, "--all"],
  coverage: () => ["coverage", repo, "--store", store],
  "trace list": () => ["trace", "list", repo, "--store", store],
};

describe("commands in a terminal", () => {
  it("show what they show in a pipe, laid out", async () => {
    const scan = (await dz(WIDE, "scan", repo)).out;
    expect(scan).toMatch(/Claude Code · 13 nodes ─/);
    expect(scan).toMatch(/instruction\s+always\s+1\s+152 tokens/);
    expect(scan).toContain("Edges: contains 9, references 1.");

    const lint = (await dz(WIDE, "lint", repo)).out;
    expect(lint).toMatch(/• info {3}src\/api\/AGENTS\.md:1\n/);
    expect(lint).toContain("→ It only applies when the session starts");
    expect(lint).toContain("[context/never-loaded]");
    expect(lint).toContain("0 errors · 0 warnings · 1 info");

    const budget = (await dz(WIDE, "budget", repo)).out;
    expect(budget).toMatch(/Claude Code, main agent · 195 tokens at session start/);
    expect(budget).toMatch(/Codex, agent reviewer · 180 tokens at session start/);
    // The largest first, unknown sizes last.
    expect(budget).toMatch(
      /1 {2}152 {2}78% {2}instruction .*\n.*2 {3}25 {2}13% {2}skill .*\n.*3 {3}18 {3}9% {2}agent .*\n.* \? {7}MCP/,
    );
    expect(budget).toContain("cut at 1556 chars");
    expect(budget).toContain("not of the window of the model");

    const drift = (await dz(WIDE, "drift", repo)).out;
    expect(drift).toMatch(/Claude Code ↔ Codex ─/);
    expect(drift).toContain("9 same   1 diverged   3 in one only");
    expect(drift).toMatch(/↔ AGENTS\.md .* {2}96% alike/);
    // The same instructions, though one is Markdown and the other TOML.
    expect(drift).not.toContain("reviewer");
    expect(drift).toContain("Only in Claude Code (missing in Codex)");
    expect(drift).toContain("9 same; --all lists them.");

    const coverage = (await dz(WIDE, ...(COMMANDS.coverage as () => string[])())).out;
    expect(coverage).toMatch(/Coverage · 2 sessions, 20\d\d-/);
    expect(coverage).toMatch(/skill\s+security-checklist\s+1\s+1 /);
    expect(coverage).toContain("Used but not in the config");
    expect(coverage).toContain("n/a: the vendor does not log this");
  });

  it("show the change of the budget against a ref", async () => {
    const { budgetDeltaView } = await import("../src/views.ts");
    const line = { nodeId: "x", kind: "skill" as const, name: "deploy", file: "a" };
    const out = budgetDeltaView(
      {
        ref: "main",
        commit: "0123456789abcdef",
        entries: [
          {
            vendor: "codex",
            agent: null,
            base: 100,
            head: 1300,
            delta: 1200,
            lines: [{ ...line, change: "added", base: null, head: 1200, delta: 1200 }],
          },
          { vendor: "codex", agent: "a", base: 5, head: 5, delta: 0, lines: [] },
        ],
      } as unknown as Parameters<typeof budgetDeltaView>[0],
      WIDE,
    );
    expect(out).toContain("Budget against main (0123456789)");
    expect(out).toContain("Codex, main agent  100 → 1,300  +1,200");
    expect(out).toMatch(/\+1,200 {2}skill {2}deploy {2}added/);
    expect(out).toContain("Codex, agent a  unchanged, 5 tokens");
  });

  for (const [name, args] of Object.entries(COMMANDS)) {
    it(`${name}: keeps its text and exit code in a pipe, and its JSON in a terminal`, async () => {
      const piped = await dz(undefined, ...args());
      const shown = await dz({ columns: 120, color: true }, ...args());
      expect(shown.code).toBe(piped.code);
      expect(piped.out).not.toContain(ESC);
      expect(piped.out).not.toContain("─");
      expect(shown.out).toContain(ESC);
      const json = await dz({ columns: 120, color: true }, ...args(), "--format", "json");
      expect(() => JSON.parse(json.out)).not.toThrow();
    });

    it(`${name}: fits a terminal of 60 and 80 columns`, async () => {
      for (const columns of [80, 60]) {
        const { out } = await dz({ columns, color: false }, ...args());
        const wide = out.split("\n").filter((l) => l.length >= columns);
        // A path stays whole: the terminal links it, and it can be copied.
        expect(wide.filter((l) => !/[\\/]/.test(l))).toEqual([]);
      }
    });
  }

  it("dz ui shows the logo and the whole address, serve stays as it is", async () => {
    const start = async (command: string) => {
      let out = "";
      let url = "";
      const io = { stdout: (t: string) => (out += t), stderr: () => {} };
      await program({ ...io, terminal: { columns: 60, color: false } }, () => {}, {
        stopped: async () => {},
        openUrl: (u) => {
          url = u;
        },
      }).parseAsync([command, basic, "--no-cache", "--store", join(tmp, "ui.sqlite")], {
        from: "user",
      });
      return { out, url };
    };
    const ui = await start("ui");
    expect(ui.out).toContain("Daedalyze");
    expect(ui.url).toMatch(/^http:/);
    expect(ui.out.split("\n")).toContain(`  ${ui.url}`);
    expect((await start("serve")).out).toMatch(/^daedalyze server on http/);
    // The browser keeps its settings by address: the same one at every start, if it is free.
    const port = String(uiPort(resolve(basic)));
    expect(new URL((await start("ui")).url).port).toBe(port);
    const blocker = createServer();
    await new Promise<void>((done) => blocker.listen(Number(port), "127.0.0.1", done));
    const other = await start("ui");
    blocker.close();
    expect(other.url).toMatch(/^http:/);
    expect(new URL(other.url).port).not.toBe(port);
  });
});

describe("commands the UI shows", () => {
  it("start the CLI in a way that works where it was started", () => {
    expect(cliCommand(false, {})).toBe("daedalyze");
    expect(cliCommand(false, { npm_command: "exec" })).toBe("npx @daedalyze/cli");
    expect(cliCommand(false, { npm_command: "run-script" })).toBe("daedalyze");
    expect(cliCommand(true, {})).toBe("npx @daedalyze/cli");
  });
});

describe("tables", () => {
  it("shorten the column that gives way, and clean what a repository wrote", () => {
    const page = new Page({ columns: 40, color: false });
    page.table([
      [
        { text: "skill" },
        { text: `a${ESC}[2J${"x".repeat(60)}`, flex: true },
        { text: "12", right: true },
      ],
      [{ text: "agent" }, { text: "short", flex: true }, { text: "1", right: true }],
    ]);
    const [first = "", second = ""] = page.text().split("\n");
    expect(first).toHaveLength(39);
    expect(first).toMatch(/^ {2}skill {2}a \[2Jx+… {2}12$/);
    expect(second).toMatch(/^ {2}agent {2}short +1$/);
  });
});

describe("trace list", () => {
  const list = (terminal?: Terminal, ...more: string[]) =>
    dz(terminal, "trace", "list", repo, "--store", store, ...more);
  const labels = join(tmp, "data", "daedalyze", "labels.sqlite");

  it("shows names, own ones and pins first, and says what is left out", async () => {
    const before = (await list(WIDE)).out;
    expect(before).toMatch(/Sessions · 2 imported ─/);
    expect(before.indexOf("Reads in src/api/users.ts")).toBeLessThan(before.indexOf("  S2 · "));
    expect(before).toMatch(
      / {2}S1 · Claude Code · 20\d\d-\d\d-\d\d \d\d:\d\d · main · claude-opus-5-5 · \d+ events\n/,
    );
    // Reading makes no file.
    expect(existsSync(labels)).toBe(false);

    const own = await LabelStore.open(labels);
    own.set("claude-code", "S2", { name: "Release dry run", pinned: true });
    own.close();
    const { out } = await list(WIDE, "--limit", "1");
    expect(out).toContain("  pinned  Release dry run\n  S2 · Claude Code · ");
    expect(out).not.toContain("S1 · ");
    expect(out).toContain("1 more session: --limit 2 shows all.");

    // Pipes and scripts keep the newest first.
    const pipe = (await list()).out.trimEnd().split("\n");
    expect(pipe[0]).toContain("S1");
    expect(pipe[1]).toMatch(/Release dry run {2}\(pinned\)$/);
    const { sessions } = JSON.parse((await list(WIDE, "--format", "json")).out);
    expect(sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(["S1", "S2"]);
    expect(sessions[1].label).toEqual({ name: "Release dry run", pinned: true });
  });

  it("lists the sessions when the own names cannot be read", async () => {
    writeFileSync(labels, "not a database ".repeat(100));
    let errors = "";
    let out = "";
    const io = { stdout: (t: string) => (out += t), stderr: (t: string) => (errors += t) };
    expect(await run(["trace", "list", repo, "--store", store], io)).toBe(EXIT.ok);
    expect(out).toContain("S2");
    expect(errors).toContain("own session names left out");
  });
});
