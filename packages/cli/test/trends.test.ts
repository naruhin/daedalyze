import type { TrendsCompareResult, TrendsResult } from "@daedalyze/server";
import { describe, expect, it } from "vitest";
import { EXIT } from "../src/index.ts";
import { compareText, trendsText } from "../src/trends.ts";
import { dz, repo, store } from "./dead-weight.ts";

type Side = TrendsCompareResult["before"];
const values = (context: number | null, failures: number | null): Side["values"] => ({
  context: { value: context, of: 4, ...(context ? { low: context - 1, high: context + 1 } : {}) },
  failures: { value: failures, count: 1, of: 10 },
  denials: { value: 0, count: 0, of: 10 },
  compactions: { value: 0.5, count: 2, of: 4 },
  components: { value: 1.5, count: 6, of: 4 },
});
const commit = {
  sha: "0123456789abcdef0123456789abcdef01234567",
  at: "2026-12-16T12:00:00.000Z",
  title: "Shorter \u001b[31mrules",
  files: [{ file: "CLAUDE.md", change: "changed" as const }],
  fileCount: 1,
};
const trends = (over: Partial<TrendsResult> = {}): TrendsResult => ({
  weeks: [
    { from: "2026-12-07T12:00:00.000Z", to: "2026-12-14T12:00:00.000Z" },
    { from: "2026-12-14T12:00:00.000Z", to: "2026-12-21T12:00:00.000Z" },
  ],
  fewSessions: 5,
  vendors: [
    {
      vendor: "claude-code",
      sessions: 4,
      weeks: [
        { sessions: 0, few: false, values: values(null, null) },
        { sessions: 4, few: true, values: values(12_345, 2.5) },
      ],
      commits: [{ ...commit, before: 6, after: 3 }],
    },
  ],
  withoutLogs: ["cursor"],
  history: "read",
  ...over,
});
const side = (sessions: number, context: number): Side => ({
  sessions,
  few: sessions > 0 && sessions < 5,
  values: values(context, 2),
  models: [{ name: "m1", sessions }],
  versions: [],
});
const compared = (over: Partial<TrendsCompareResult> = {}): TrendsCompareResult => ({
  vendor: "claude-code",
  commit,
  limit: 20,
  before: side(6, 1000),
  after: side(3, 1500),
  alsoChanged: ["model"],
  across: 1,
  others: [{ sha: "f".repeat(40), at: commit.at, title: "Other" }],
  ...over,
});

describe("trendsText", () => {
  it("starts with the first week that has sessions and marks one with few", () => {
    const text = trendsText(trends());
    expect(text).toMatch(/2026-12-14 +few 4 +12,345 +2\.5% +0\.0% +0\.5 +1\.5/);
    expect(text).not.toContain("2026-12-07");
    expect(text).toContain("few: under 5 sessions");
    expect(text).toContain("Sessions of Cursor (Grok Build) are not read.");
  });

  it("lists the commits without what a title could do to the terminal", () => {
    const text = trendsText(trends());
    expect(text).toMatch(/2026-12-16 +0123456 +Shorter +\[31mrules +1 file +6 \| 3/);
    expect(text).not.toContain("\u001b");
  });

  it("says why there are no commits or no sessions", () => {
    expect(trendsText(trends({ history: "none" }))).toContain("No git history here");
    expect(trendsText(trends({ history: "cut" }))).toContain("shallow clone");
    expect(trendsText(trends({ vendors: [] }))).toContain("No imported sessions");
  });
});

describe("compareText", () => {
  it("shows both sides, the change, and what else may be behind it", () => {
    const text = compareText([compared()]);
    expect(text).toMatch(/Sessions +6 +few 3/);
    expect(text).toMatch(/Tokens at start +1,000 +1,500 +\+500/);
    expect(text).toMatch(/Failed tool calls +2\.0% +2\.0% +same/);
    expect(text).toContain("not why");
    expect(text).toContain("the model: m1 (6) before, m1 (3) after");
    expect(text).toContain("1 other commit to the harness between these sessions: fffffff");
    expect(text).toContain("1 session ran while the commit was made");
    expect(text).toContain("few sessions");
    // Nothing in the words makes the commit the reason.
    expect(text).not.toMatch(/because|caused|due to|thanks to/i);
  });

  it("says on which side there is nothing", () => {
    expect(compareText([compared({ after: side(0, 0) })])).toContain(
      "no imported sessions after this commit",
    );
  });
});

describe("dz trends", () => {
  it("shows the sessions of the store, as text and as JSON", async () => {
    const text = await dz(["trends", repo, "--store", store, "--weeks", "52"]);
    expect(text.code).toBe(EXIT.ok);
    expect(text.stdout).toContain("Claude Code");
    const json = await dz(["trends", repo, "--store", store, "--weeks", "52", "--format", "json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      formatVersion: 1,
      vendors: [{ vendor: "claude-code" }],
    });
  });

  it("refuses a wrong number of weeks and an unknown commit", async () => {
    for (const weeks of ["0", "53", "x"]) {
      const got = await dz(["trends", repo, "--store", store, "--weeks", weeks]);
      expect(got.code).toBe(EXIT.config);
      expect(got.stderr).toContain("--weeks must be a whole number from 1 to 52");
    }
    const got = await dz(["trends", repo, "--store", store, "--commit", "no-such-ref"]);
    expect(got.code).toBe(EXIT.config);
    expect(got.stderr).toContain("unknown git commit: no-such-ref");
  });
});
