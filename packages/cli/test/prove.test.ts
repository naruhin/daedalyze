import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ModelCall } from "@daedalyze/adapter-kit";
import { type FakeAction, fakeDriver, type ModelFn } from "@daedalyze/runner";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

/**
 * `dz prove` on a harness with a skill that helps, one that does nothing, one
 * that does harm and one that is never called, with a scripted agent.
 */

const tmp = mkdtempSync(join(tmpdir(), "dz-cli-prove-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let repo = "";
let runStore = "";
let started: string[] = [];
let broken = false;
let noJudge = false;
/** Attempts that lose their connection before one gets through. */
let offline = 0;
let seen = new Map<string, number>();

const write = (rel: string, text: string) => {
  const file = join(repo, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const scenario = (name: string, prompt: string, expected: string[]) =>
  write(
    `.daedalyze/scenarios/${name}.yaml`,
    `prompt: ${prompt}\nexpect:\n${expected.map((e) => `  - ${e}\n`).join("")}`,
  );

beforeEach(() => {
  repo = mkdtempSync(join(tmp, "repo-"));
  runStore = join(repo, "..", `${Date.now()}-${Math.random()}.sqlite`);
  started = [];
  broken = false;
  noJudge = false;
  offline = 0;
  seen = new Map();
  write("CLAUDE.md", "# Shop\n\n- Always answer in one sentence.\n");
  for (const name of ["helpful", "useless", "harmful", "ignored", "unproven"]) {
    write(
      `.claude/skills/${name}/SKILL.md`,
      `---\nname: ${name}\ndescription: The ${name} skill.\n---\n\nDo it the ${name} way.\n`,
    );
  }
  for (const name of ["helpful", "useless", "harmful", "ignored"]) {
    for (const n of [1, 2, 3]) {
      scenario(`${name}-${n}`, `Do ${name} work ${n}`, ["regex: good", `skill_invoked: ${name}`]);
    }
  }
});

/** Results as a real agent has them: not the same in every run. */
const agent = fakeDriver("claude-code", ({ workdir, prompt }) => {
  if (broken) throw new Error("the CLI did not start");
  if (offline > 0) {
    offline -= 1;
    throw new Error("API Error: Can't reach the API server (EAI_AGAIN)");
  }
  const dir = join(workdir, ".claude/skills");
  const skills = existsSync(dir) ? readdirSync(dir) : [];
  started.push(prompt);
  const skill = /helpful|useless|harmful|ignored/.exec(prompt)?.[0] ?? "unproven";
  const there = skills.includes(skill);
  // Counted by case and side: the order in which parallel runs start does not matter.
  const key = `${prompt} ${there}`;
  const nth = (seen.get(key) ?? 0) + 1;
  seen.set(key, nth);
  const mostly = nth % 5 !== 0;
  const good = prompt.includes("too hard")
    ? false
    : prompt.includes("too easy") ||
      (skill === "helpful" || skill === "unproven"
        ? there || !mostly
        : skill === "harmful"
          ? !there || !mostly
          : mostly);
  const uses = there && skill !== "ignored" && !/neighbour|unnoticed/.test(prompt);
  const actions: FakeAction[] = [
    ...(uses ? [{ skill }] : []),
    { reply: good ? "a good result" : "a poor result" },
  ];
  return { costUsd: 0.1, actions };
});

const CASES = JSON.stringify({
  cases: [
    ...[1, 2, 3, 4, 5].map((n) => ({
      polarity: "positive",
      prompt: `Handle the refund request number ${n}.`,
      criterion: "PASS if the result is good.",
    })),
    ...[1, 2].map((n) => ({
      polarity: "negative",
      prompt: `Handle the neighbour task number ${n}.`,
      criterion: "PASS if the result is good.",
    })),
  ],
});

let calls: ModelCall[] = [];
/** Writes the cases and judges the replies. */
const model: ModelFn = async (call) => {
  calls.push(call);
  if (call.prompt.includes("<component")) return { text: CASES, costUsd: 0.02 };
  if (noJudge) throw new Error("Credit balance is too low");
  const good = call.prompt.includes("a good result");
  return { text: JSON.stringify({ verdict: good ? "PASS" : "FAIL", reason: "r" }), costUsd: 0 };
};

async function prove(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const [component = "", ...rest] = argv;
  calls = [];
  const code = await run(
    ["prove", component, repo, "--run-store", runStore, "--parallel", "8", ...rest],
    { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) },
    { drivers: { "claude-code": agent }, model },
  );
  return { code, stdout, stderr };
}

describe("daedalyze prove", () => {
  it("tells a helpful, a useless, a harmful and an unused skill apart, each time", async () => {
    const verdicts = async () => {
      const out: Record<string, string> = {};
      for (const name of ["helpful", "useless", "harmful", "ignored"]) {
        const { code, stdout } = await prove(name, "--yes", "--format", "json");
        expect(code).toBe(EXIT.ok);
        const shown = JSON.parse(stdout);
        out[name] = shown.verdict.kind;
        expect(shown.verdict).toMatchObject({ alpha: 0.05, minDelta: 0.1, cases: 3, runs: 5 });
      }
      return out;
    };
    const expected = {
      helpful: "helps",
      useless: "no-difference",
      harmful: "harms",
      ignored: "not-used",
    };
    expect(await verdicts()).toEqual(expected);
    expect(await verdicts()).toEqual(expected);
  }, 120_000);

  it("shows the cases and the plan, and says how sure the answer is", async () => {
    const refused = await prove("helpful");
    expect(refused.code).toBe(EXIT.config);
    expect(refused.stderr).toContain("3 cases for skill helpful on claude-code: 3 of the dataset");
    expect(refused.stderr).toContain("default/helpful-1 (should use it)\n      Do helpful work 1");
    expect(refused.stderr).toContain("30 runs: 3 scenarios on claude-code (15 of them without");
    expect(refused.stderr).toContain("not started");
    expect(started).toEqual([]);

    const { stdout } = await prove("helpful", "--yes");
    expect(stdout).toContain("skill helpful on claude-code: helps");
    expect(stdout).toMatch(/score {3}1\.00 with it, 0\.\d\d without it \(-0\.\d\d\)/);
    expect(stdout).toMatch(/spread {2}single runs: 1\.00 to 1\.00 with it, 0\.00 to 1\.00 without/);
    expect(stdout).toMatch(/chance {2}p .*a difference counts at 0\.05 or less and from 0\.1 up/);
    expect(stdout).toContain("used    in 15 of 15 runs that should use it");
    expect(stdout).toContain("runs    30: 3 cases scored on both sides, at least 5 runs of each");
    expect(stdout).toContain("cost    $3.00");
    expect(calls).toEqual([]);

    const none = await prove("useless", "--yes");
    expect(none.stdout).toContain("useless on claude-code: no difference");
    expect(none.stdout).toContain(
      "Only these 3 cases were tested: it may still help with other work",
    );
    const unused = await prove("ignored", "--yes");
    expect(unused.stdout).toContain("work on that before you delete it");
    expect(unused.stdout).toContain("used    in 0 of 15 runs that should use it");
    const few = await prove("helpful", "--yes", "--runs", "1");
    expect(few.stderr).toContain('note: "no difference" needs at least 5 runs');
    expect(few.stdout).toContain("There is no verdict yet: 1 of 5 runs of each.");
  }, 120_000);

  it("writes the result as a card and as Markdown, with nothing of the prompts in them", async () => {
    // What a repository may call things.
    const name = "a&b-<script>";
    write(".claude/skills/odd/SKILL.md", `---\nname: "${name}"\ndescription: Odd.\n---\n\nx\n`);
    const card = join(repo, "card.svg");
    const made = await prove(name, "--yes", "--card", card, "--format", "markdown");
    expect(made.code).toBe(EXIT.ok);
    const odd = readFileSync(card, "utf8");
    expect(odd).toContain("skill a&amp;b-&lt;script&gt;");
    expect(odd).not.toContain("<script");

    const { stdout, stderr } = await prove(
      "helpful",
      ...["--yes", "--runs", "6", "--card", card, "--format", "markdown"],
    );
    const svg = readFileSync(card, "utf8");
    expect(stderr).toContain("36 runs: 3 scenarios");
    expect(stderr).toContain("card written to");
    for (const text of [
      ">Helps<",
      "36, 6+ per case and side",
      "runs 1.00 to 1.00",
      "in 18 of 18 runs that should",
      "$3.60",
      ">fake<",
      "@anthropic-ai/claude-code@",
      "prefers-color-scheme:dark",
      "npx @daedalyze/cli prove helpful --vendor claude-code --runs 6<",
    ]) {
      expect(svg).toContain(text);
    }
    expect(stdout).toContain("### skill helpful: helps");
    expect(stdout).toMatch(/\| mean score \| \*\*1\.00\*\* \| \*\*0\.\d\d\*\* \|/);
    expect(stdout).toContain("| single runs | 1.00 to 1.00 | 0.00 to 1.00 |");
    expect(stdout).toContain("- Runs: 36 (3 cases scored on both sides, at least 6 runs of each");
    expect(stdout).toContain("prove helpful --vendor claude-code --runs 6\n```");
    for (const text of [svg, stdout]) {
      expect(text).not.toContain("Do helpful work");
      expect(text).not.toContain("a good result");
      expect(text).not.toContain(".claude/");
      expect(text).not.toContain("SKILL.md");
    }
    // The command on the card starts the same test.
    const args = /prove (.*)\n/.exec(stdout)?.[1]?.split(" ") as string[];
    expect((await prove(...args, "--dry-run")).stderr).toContain("36 runs: 3 scenarios");
  }, 120_000);

  it("says how many cases carry the result, and which show nothing", async () => {
    const extra = (name: string, prompt: string) =>
      scenario(name, prompt, ["regex: good", "skill_invoked: helpful"]);
    extra("hard", "Do helpful work that is too hard");
    extra("easy", "Do helpful work that is too easy");
    const card = join(repo, "card.svg");
    const names = ["helpful-1", "helpful-3", "hard", "easy"];
    const args = ["--yes", "--card", card, "--scenario", ...names];
    const line =
      "The score differs in 2 of 4 cases; 1 always failed and 1 always passed, with it and without it.";
    const hint = "A case that always fails shows nothing";

    const { stdout } = await prove("helpful", ...args);
    expect(stdout).toContain(line);
    expect(stdout).toContain(hint);
    expect(stdout).toContain("default/hard: 0.00 -> 0.00, failed in every run, used in 5 of 5");
    expect(stdout).toContain("default/easy: 1.00 -> 1.00, passed in every run, used in 5 of 5");
    const svg = readFileSync(card, "utf8").replace(/<\/text>\n<text [^>]*>/g, " ");
    expect(svg).toContain(line);

    const page = (await prove("helpful", "--format", "markdown", ...args)).stdout;
    expect(page).toContain(`${line} ${hint}`);
    const { scenarios } = JSON.parse((await prove("helpful", "--format", "json", ...args)).stdout);
    const always = Object.fromEntries(
      scenarios.map((s: { scenario: string; always?: string }) => [s.scenario, s.always]),
    );
    expect(always).toEqual({ hard: "failed", easy: "passed" });
  }, 120_000);

  it("says that a skill was rarely used", async () => {
    const card = join(repo, "card.svg");
    const text = async (cases: number) => {
      for (const n of [1, 2, 3])
        scenario(`useless-${n}`, `Do useless work ${n}${n <= cases ? " unnoticed" : ""}`, [
          "regex: good",
          "skill_invoked: useless",
        ]);
      return (await prove("useless", "--yes", "--card", card)).stdout;
    };
    expect(await text(1)).not.toContain("It was used in only");
    const rare = "It was used in only 5 of 15 runs that should use it, so the scores say little";
    expect(await text(2)).toContain(`${rare} about it: its description may not say when`);
    expect(readFileSync(card, "utf8")).toContain(rare);
    // Never used is a verdict of its own.
    expect(await text(3)).not.toContain("It was used in only");
  }, 60_000);

  it("does not say that nothing differs when the cases always fail", async () => {
    for (const n of [1, 2, 3])
      scenario(`useless-${n}`, `Do useless work ${n} that is too hard`, [
        "regex: good",
        "skill_invoked: useless",
      ]);
    const { stdout } = await prove("useless", "--yes");
    expect(stdout).toContain("useless on claude-code: not enough data");
    expect(stdout).toContain("no verdict yet: 0 of 3 scenarios that do not always fail.");
  }, 60_000);

  it("says when one case makes the verdict", async () => {
    for (const n of [2, 3])
      scenario(`helpful-${n}`, `Do helpful work ${n} that is too easy`, [
        "regex: good",
        "skill_invoked: helpful",
      ]);
    const card = join(repo, "card.svg");
    const args = ["--yes", "--card", card];
    const { stdout } = await prove("helpful", ...args);
    expect(stdout).toContain("skill helpful on claude-code: helps in one case");
    expect(stdout).toContain("Only default/helpful-1 is worse without it by more than chance.");
    const svg = readFileSync(card, "utf8");
    expect(svg).toContain(">Helps in one case<");
    expect(svg).toContain("Only default/helpful-1 is worse without it");
    const page = await prove("helpful", ...args, "--format", "markdown");
    expect(page.stdout).toContain("### skill helpful: helps in one case");
    const { verdict } = JSON.parse((await prove("helpful", ...args, "--format", "json")).stdout);
    expect(verdict).toMatchObject({ kind: "helps", onlyIn: "default/helpful-1" });
  }, 60_000);

  it("runs a case again when its connection was lost", async () => {
    offline = 1;
    const { stdout, stderr } = await prove("helpful", "--yes", "--parallel", "1");
    expect(stderr).toMatch(/#1 score .*; second try, the first ended with: API Error: Can't reach/);
    expect(stdout).toContain("helpful on claude-code: helps");
    expect(stdout).not.toContain("ended in an error");
    expect(started).toHaveLength(30);
  }, 60_000);

  it("checks where the card goes before anything runs", async () => {
    const at = async (file: string) => (await prove("helpful", "--yes", "--card", file)).stderr;
    expect(await at(join(repo, "card.png"))).toContain("a file name ending in .svg");
    expect(await at(join(repo, "no/card.svg"))).toContain("its directory does not exist");
    write("logo.svg", "<svg/>");
    expect(await at(join(repo, "logo.svg"))).toContain("exists and is not a card");
    expect(readFileSync(join(repo, "logo.svg"), "utf8")).toBe("<svg/>");
    expect(started).toEqual([]);
  });

  it("gives no verdict when the runs break", async () => {
    broken = true;
    const { stdout } = await prove("helpful", "--yes");
    expect(stdout).toContain("skill helpful on claude-code: not enough data");
    expect(stdout).toContain("30 runs ended in an error and did not count: the CLI did not start");
  }, 60_000);

  it("stops the runs when the judge does not answer, and says why", async () => {
    noJudge = true;
    const { code, stdout } = await prove("unproven", "--yes", "--parallel", "1");
    expect(code).toBe(EXIT.partial);
    // Three votes each: two runs without a verdict are enough.
    expect(started).toHaveLength(2);
    expect(stdout).toContain("partial: the judge does not answer: Credit balance is too low");
  }, 60_000);

  it("has missing cases written, asks for each cost, and leaves the dataset alone", async () => {
    const dry = await prove("unproven", "--dry-run");
    expect(dry.code).toBe(EXIT.ok);
    expect(dry.stderr).toContain("no scenario of the dataset can prove skill unproven");
    expect(dry.stderr).toContain("a model can write 6 cases: 4 that should use it, 2 that should");
    expect(dry.stderr).toContain("the text of each skill asked for (known kinds of secrets cut");
    expect(dry.stderr).toContain("then 60 runs: 6 cases, 5 times each with it and without it");
    const planned = JSON.parse((await prove("unproven", "--dry-run", "--format", "json")).stdout);
    expect(planned).toMatchObject({ generate: { positive: 4, negative: 2 }, plannedRuns: 60 });
    const refused = await prove("unproven");
    expect(refused.code).toBe(EXIT.config);
    expect(calls).toEqual([]);
    expect(existsSync(join(repo, ".daedalyze/proposals"))).toBe(false);

    const { code, stdout, stderr } = await prove("unproven", "--yes");
    expect(code).toBe(EXIT.ok);
    expect(calls.filter((c) => c.prompt.includes("<component"))).toHaveLength(1);
    // One of the five positive cases is more than was asked for.
    expect(stderr).toContain(
      "6 cases for skill unproven on claude-code: 6 just written by a model",
    );
    expect(stderr).toContain("generated/unproven-neg (should not use it)");
    expect(started).toHaveLength(60);
    expect(stdout).toContain("skill unproven on claude-code: helps");
    expect(stdout).toContain(
      "in 20 of 20 runs that should use it, in 0 of 10 runs that should not",
    );
    expect(stdout).toContain("$0.02 for writing the cases");
    expect(existsSync(join(repo, ".daedalyze/scenarios/generated"))).toBe(false);

    const file = /dataset accept (\S+) --all/.exec(stderr)?.[1] as string;
    const io = { stdout: () => {}, stderr: () => {} };
    expect(await run(["dataset", "accept", resolve(file), "--all"], io)).toBe(EXIT.ok);
    const again = await prove("unproven", "--dry-run");
    expect(again.stderr).toContain("6 cases for skill unproven on claude-code: 6 of the dataset");
  }, 120_000);

  it("fills up a dataset too small for a verdict, within the cost limit", async () => {
    scenario("one", "Handle the refund", ["regex: good", "skill_invoked: unproven"]);
    scenario("call", "Handle the call", ["skill_invoked: unproven"]);
    const dry = await prove("unproven", "--dry-run");
    expect(dry.stderr).toContain(
      "left out, because they only ask whether it was used: default/call",
    );
    expect(dry.stderr).toContain(
      "a model can write 5 cases: 3 that should use it, 2 that should not",
    );
    const spent = await prove("unproven", "--yes", "--max-cost", "0.02");
    expect(spent.code).toBe(EXIT.config);
    expect(spent.stderr).toContain("writing the cases took all of --max-cost");
    expect(started).toEqual([]);
    const partial = await prove("unproven", "--yes", "--max-cost", "0.25");
    expect(partial.code).toBe(EXIT.partial);
    expect(partial.stdout).toContain("not enough data");
    expect(partial.stdout).toContain("partial: ");
  }, 120_000);

  it("finds accepted cases of a rule, and names what it cannot test", async () => {
    write(
      ".claude/settings.json",
      '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"x"}]}]}}',
    );
    scenario("hook", "Handle it", ["hook_fired: Stop"]);
    const rule = "answer in one sentence";
    expect((await prove(rule, "--dry-run")).stderr).toContain("a model can write 6 cases");
    for (const n of ["", "-2", "-3"]) {
      write(
        `.daedalyze/scenarios/generated/rule-always-answer-in-one-pos${n}.yaml`,
        "prompt: Say what this shop sells\ntags: [generated, rule, positive]\nexpect:\n  - judge: PASS if it is one sentence.\n",
      );
    }
    expect((await prove(rule, "--dry-run")).stderr).toContain("3 of the dataset");

    const hook = await prove("Stop:*:0.0", "--dry-run");
    expect(hook.code).toBe(EXIT.config);
    expect(hook.stderr).toMatch(/a model writes cases for skills, agents, and rules only/);
    const own = await prove("Stop:*:0.0", "--dry-run", "--scenario", "helpful-1");
    expect(own.stderr).toContain("1 case for hook Stop:*:0.0 on claude-code");
    expect(own.stderr).toContain("a verdict needs at least 3 cases");
    expect((await prove("nothing", "--dry-run")).stderr).toContain('no component "nothing"');
  }, 60_000);
});
