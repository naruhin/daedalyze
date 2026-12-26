import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LOWER as CLI_LOWER, REPORT_MARKER, SCENARIOS_END, SCENARIOS_START } from "@daedalyze/cli";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  fitBody,
  issueOf,
  keepScenarios,
  LOWER,
  MARKER,
  MAX_BODY,
  SCENARIOS,
  upsertComment,
} from "../src/comment.ts";
import { annotations, finish, type ReportJson } from "../src/result.ts";

const here = dirname(fileURLToPath(import.meta.url));

interface Call {
  url: string;
  method: string;
  body?: string;
}

/** A GitHub API stand-in: pages of existing comments, then the write. */
function github(pages: { id: number; body: string }[][], status = 200) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    if (method === "GET") {
      const page = Number(new URL(url).searchParams.get("page"));
      return Response.json(pages[page - 1] ?? [], { status });
    }
    return Response.json({ id: method === "POST" ? 99 : 7 }, { status });
  };
  return { calls, fetchImpl };
}

const target = { api: "https://api.github.test", repository: "o/r", issue: 5, token: "t" };

describe("pull request comment", () => {
  it("uses the marker the CLI writes", () => {
    expect(MARKER).toBe(REPORT_MARKER);
    expect(LOWER).toBe(CLI_LOWER);
  });

  it("creates the comment on the first run", async () => {
    const { calls, fetchImpl } = github([[{ id: 1, body: "LGTM" }]]);
    const result = await upsertComment(target, `${MARKER}\nreport`, fetchImpl);
    expect(result).toEqual({ action: "created", id: 99 });
    const post = calls.at(-1);
    expect(post?.method).toBe("POST");
    expect(post?.url).toBe("https://api.github.test/repos/o/r/issues/5/comments");
    expect(JSON.parse(post?.body ?? "{}").body).toBe(`${MARKER}\nreport`);
  });

  it("updates its earlier comment, also on a later page", async () => {
    const first = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, body: "other" }));
    const { calls, fetchImpl } = github([first, [{ id: 7, body: `${MARKER}\nold` }]]);
    const result = await upsertComment(target, `${MARKER}\nnew`, fetchImpl);
    expect(result).toEqual({ action: "updated", id: 7 });
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(2);
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      url: "https://api.github.test/repos/o/r/issues/comments/7",
    });
  });

  it("keeps the scores of an earlier run, marked once as such, until there are new ones", async () => {
    expect(SCENARIOS).toEqual([SCENARIOS_START, SCENARIOS_END]);
    const scores = (text: string) => `${SCENARIOS_START}\n${text}\n${SCENARIOS_END}`;
    const old = `${MARKER}\nold\n${scores("1.00 → 0.33")}\nmore\n`;
    const { calls, fetchImpl } = github([[{ id: 7, body: old }]]);
    await upsertComment(target, `${MARKER}\nnew\n`, fetchImpl);
    const { body } = JSON.parse(calls.at(-1)?.body ?? "{}") as { body: string };
    expect(body).toMatch(/^<!-- daedalyze-report -->\nnew\n/);
    expect(body).toContain("1.00 → 0.33");
    expect(body).not.toContain("more");
    expect(body.match(/From an earlier run/g)).toHaveLength(1);

    expect(keepScenarios("next", body).match(/From an earlier run/g)).toHaveLength(1);
    const fresh = `${MARKER}\n${scores("0.33 → 1.00")}\n`;
    expect(keepScenarios(fresh, body)).toBe(fresh);
    expect(keepScenarios("next", `${MARKER}\n${SCENARIOS_START} cut`)).toBe("next");
  });

  it("keeps the warning about lower scores at the top after a push", () => {
    const old = `${MARKER}\n### Daedalyze: 2 of 3 scenarios score lower than before\n\n${SCENARIOS_START}\n| \`a\` | 1.00 | 0.25 | ${LOWER} |\n| \`b\` | 1.00 | 0.50 | ${LOWER} |\n| \`c\` | 1.00 | 1.00 | same |\n${SCENARIOS_END}\n`;
    const next = `${MARKER}\n### Daedalyze: 1 component changed\n\n#### Components\n`;
    const once = keepScenarios(next, old);
    expect(once).toMatch(
      /^<!-- daedalyze-report -->\n### Daedalyze: 1 component changed\n\n> \[!WARNING\]\n> - 2 scenarios scored lower in an earlier run/,
    );
    // Every push starts from a new report, so the warning does not add up.
    expect(keepScenarios(next, once)).toBe(once);
    expect(keepScenarios(next, old.replaceAll(LOWER, "same"))).not.toContain("WARNING");
  });

  it("skips without failing when the token cannot write", async () => {
    const { fetchImpl } = github([[]], 403);
    const result = await upsertComment(target, `${MARKER}\nr`, fetchImpl);
    expect(result.action).toBe("skipped");
    expect(result.action === "skipped" && result.reason).toContain("fork");
  });

  it("cuts a body GitHub would reject", () => {
    const body = fitBody("x".repeat(MAX_BODY + 10));
    expect(body.length).toBeLessThanOrEqual(MAX_BODY);
    expect(body).toContain("job summary");
    expect(fitBody("short")).toBe("short");
  });

  it("finds the pull request number of the event", () => {
    expect(issueOf({ pull_request: { number: 12 } })).toBe(12);
    expect(issueOf({ number: 3 })).toBe(3);
    expect(issueOf({ ref: "refs/heads/main" })).toBeUndefined();
    expect(issueOf(null)).toBeUndefined();
  });
});

const report = (over: Partial<ReportJson> = {}): ReportJson => ({
  base: { commit: "abc" },
  budget: { delta: { entries: [{ vendor: "codex", agent: null, delta: 1200 }] } },
  lint: {
    added: [
      {
        code: "a/b",
        level: "error",
        message: "50% wrong\n::error::forged",
        recommendation: "Fix it.",
        source: { file: "x,y/CLAUDE.md", range: [3, 4] },
      },
    ],
    fixed: [],
    kept: [],
  },
  drift: { findings: { added: [], fixed: [] } },
  failures: ["1 new finding at level error"],
  ...over,
});

describe("result", () => {
  it("marks new findings in the files, without letting a message start a command", () => {
    expect(annotations(report(), "./app/")).toEqual([
      "::error file=app/x%2Cy/CLAUDE.md,line=3,title=Daedalyze%3A a/b::50%25 wrong%0A::error::forged%0AFix it.",
    ]);
    expect(annotations(report(), ".github")[0]).toContain("file=.github/x");
  });

  it("leaves out what GitHub would not show", () => {
    const [f] = report().lint.added;
    if (!f) throw new Error("no finding");
    const lint = { added: Array.from({ length: 12 }, () => f), fixed: [], kept: [] };
    expect(annotations(report({ lint }))).toHaveLength(10);
    const home = {
      ...f,
      source: { file: "~/.claude/CLAUDE.md", range: [1, 1] as [number, number] },
    };
    expect(annotations(report({ lint: { ...lint, added: [home] } }))).toEqual([]);
  });

  it("says why the check failed", () => {
    const { lines, exit } = finish(1, report(), { annotate: false });
    expect(exit).toBe(1);
    expect(lines).toEqual([
      "codex: +1,200 tokens at session start",
      "findings: 1 new, 0 fixed",
      "::error title=Daedalyze::1 new finding at level error; the report is in the job summary",
    ]);
  });

  it("passes on 0 and fails on everything it does not know", () => {
    expect(finish(0, report({ failures: [] }), { annotate: false }).exit).toBe(0);
    expect(finish(3, undefined, { annotate: true }).exit).toBe(3);
    expect(finish(0, undefined, { annotate: true }).exit).toBe(3);
    expect(finish(Number.NaN, undefined, { annotate: true }).exit).toBe(3);
  });
});

describe("action.yml", () => {
  const action = parse(readFileSync(join(here, "..", "action.yml"), "utf8")) as {
    inputs: Record<string, { default?: string }>;
    outputs: Record<string, { value: string }>;
    runs: {
      using: string;
      steps: { id?: string; if?: string; run?: string; uses?: string; env?: object }[];
    };
  };
  const steps = action.runs.steps;

  it("is a composite action whose scripts never interpolate expressions", () => {
    expect(action.runs.using).toBe("composite");
    // Inputs and event fields reach scripts through env, never as ${{ }} in the script text.
    for (const step of steps) if (step.run) expect(step.run).not.toContain("${{");
  });

  it("runs the bundled CLI and comment script of the action", () => {
    const scripts = steps.map((s) => s.run ?? "").join("\n");
    expect(scripts).toContain('"$GITHUB_ACTION_PATH/dist/daedalyze.mjs"');
    expect(scripts).toContain('"$GITHUB_ACTION_PATH/dist/comment.mjs"');
    expect(scripts).toContain('"$GITHUB_ACTION_PATH/dist/result.mjs"');
    // The report of a failed analysis is written by the script itself.
    expect(scripts).toContain(MARKER);
  });

  it("references only step outputs that some step writes", () => {
    const text = readFileSync(join(here, "..", "action.yml"), "utf8");
    const ids = new Set(steps.map((s) => s.id).filter(Boolean));
    for (const [, id, name] of text.matchAll(/steps\.([a-z-]+)\.outputs\.([a-z-]+)/g)) {
      expect(ids.has(id)).toBe(true);
      const writer = steps.find((s) => s.id === id);
      expect(writer?.run ?? "").toContain(`${name}=`);
    }
  });

  it("runs scenarios only for the label, never for a fork or on another event", () => {
    const paid = steps.filter((s) => s.run?.includes("args=(run "));
    expect(paid.map((s) => s.id)).toEqual(["scenarios"]);
    const conditions = paid[0]?.if?.split("&&").map((c) => c.trim());
    expect(conditions).toEqual([
      "inputs.run-label != ''",
      "github.event_name == 'pull_request'",
      "github.event.action == 'labeled'",
      "github.event.label.name == inputs.run-label",
      "github.event.pull_request.head.repo.full_name == github.repository",
    ]);
    for (const name of ["run-label", "max-cost", "model"])
      expect(action.inputs[name]?.default).toBe("");
  });

  it("asks for the usage file only when it is there", () => {
    expect(action.inputs.usage?.default).toBe("");
    const report = steps.find((s) => s.id === "report");
    expect(report?.run).toContain('[ -f "$INPUT_PATH/$INPUT_USAGE" ]');
    expect(report?.run).toContain("::warning::Daedalyze: there is no usage file");
  });

  it("defaults to failing on new errors only", () => {
    expect(action.inputs["fail-on"]?.default).toBe("error");
    expect(action.inputs["fail-scope"]?.default).toBe("new");
  });
});
