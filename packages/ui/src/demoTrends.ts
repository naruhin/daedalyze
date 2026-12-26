/** Made-up weeks for the demo and the tests: the recorded sessions of the fixture are too few for a trend. */
import type {
  HarnessCommit,
  TrendsCompareParams,
  TrendsCompareResult,
  TrendsParams,
  TrendsResult,
} from "@daedalyze/server/protocol";

type Vendor = TrendsResult["vendors"][number];
type Week = Vendor["weeks"][number];
type Side = TrendsCompareResult["before"];

const FEW = 5;
const LIMIT = 20;
const HOUR = 3_600_000;

/** Sessions, tokens at start, tool calls, failures, denials, compactions, used components. */
type Row = [number, number, number, number, number, number, number];
const NONE: Row = [0, 0, 0, 0, 0, 0, 0];

// Newest last.
const CLAUDE: Row[] = [
  [6, 27_900, 402, 14, 6, 3, 17],
  [9, 28_100, 655, 21, 9, 5, 27],
  [8, 28_050, 590, 22, 8, 5, 23],
  [3, 28_900, 171, 9, 2, 1, 8],
  [11, 31_600, 804, 35, 13, 11, 36],
  [12, 31_900, 911, 38, 12, 13, 41],
  [10, 32_050, 760, 30, 11, 10, 35],
  NONE,
  [9, 32_300, 640, 27, 9, 8, 30],
  [13, 24_800, 990, 24, 4, 6, 49],
  [12, 24_600, 902, 19, 3, 5, 47],
  [7, 24_900, 515, 12, 2, 3, 27],
];
const CODEX: Row[] = [
  ...Array<Row>(6).fill(NONE),
  [2, 9_100, 64, 5, 0, 0, 2],
  [5, 9_200, 210, 11, 1, 1, 6],
  [4, 9_150, 166, 8, 1, 0, 5],
  [6, 9_800, 270, 9, 0, 1, 9],
  [6, 9_750, 251, 9, 1, 1, 10],
  [3, 9_900, 120, 4, 0, 0, 5],
];

/** Commits by the week they are in, counted back from the newest, and hours into it. */
const COMMITS: Record<string, (Omit<HarnessCommit, "at"> & { back: number; hours: number })[]> = {
  "claude-code": [
    {
      sha: "4be1c07d92aa5c1be0b7a0c6d0f1e2a3b4c5d6e7",
      back: 3,
      hours: 9,
      title: "Move the API conventions into a rule for src/api",
      files: [
        { file: "CLAUDE.md", change: "changed" },
        { file: ".claude/rules/api.md", change: "added" },
      ],
      fileCount: 2,
    },
    {
      sha: "a90f3e51b7c84d2e9f60718293a4b5c6d7e8f901",
      back: 6,
      hours: 40,
      title: "Allow npm test and git diff without asking",
      files: [{ file: ".claude/settings.json", change: "changed" }],
      fileCount: 1,
    },
    {
      sha: "17d6b2f8c3e94a5b8d7c6b5a493827160f1e2d3c",
      back: 8,
      hours: 20,
      title: "Add the GitHub MCP server and the release-notes skill",
      files: [
        { file: ".mcp.json", change: "changed" },
        { file: ".claude/skills/release-notes/SKILL.md", change: "added" },
      ],
      fileCount: 2,
    },
  ],
  codex: [
    {
      sha: "5c2e8a9017f64b3d8e2a1b0c9d8e7f6a5b4c3d2e",
      back: 2,
      hours: 30,
      title: "AGENTS.md: how to run the checks",
      files: [{ file: "AGENTS.md", change: "changed" }],
      fileCount: 1,
    },
  ],
};

function valuesOf(rows: readonly Row[]): Week["values"] {
  const sum = (i: number) => rows.reduce((total, row) => total + (row[i] ?? 0), 0);
  const sessions = sum(0);
  const calls = sum(2);
  const per = (count: number, of: number, scale = 1) => ({
    value: of > 0 ? (count / of) * scale : null,
    count,
    of,
  });
  const start = Math.round(rows.reduce((total, r) => total + r[0] * r[1], 0) / (sessions || 1));
  return {
    context:
      sessions > 0
        ? { value: start, low: start - 420, high: start + 760, of: sessions }
        : { value: null, of: 0 },
    failures: per(sum(3), calls, 100),
    denials: per(sum(4), calls, 100),
    compactions: per(sum(5), sessions),
    components: per(sum(6), sessions),
  };
}

const isFew = (sessions: number) => sessions > 0 && sessions < FEW;

function weeksUntil(now: number, count: number): TrendsResult["weeks"] {
  const day = new Date(now);
  const monday = (back: number) =>
    new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate() - ((day.getDay() + 6) % 7) - back * 7,
    ).toISOString();
  return Array.from({ length: count }, (_, i) => ({
    from: monday(count - 1 - i),
    to: monday(count - 2 - i),
  }));
}

const ROWS: Record<string, Row[]> = { "claude-code": CLAUDE, codex: CODEX };

/** Sessions on both sides of a commit, as whole weeks from the nearest on: enough for a sample. */
function sidesOf(vendor: string, back: number) {
  const rows = ROWS[vendor] ?? [];
  const at = rows.length - back;
  const upTo = (nearest: readonly Row[]) => {
    const taken: Row[] = [];
    for (const row of nearest) if (sessionsOf([...taken, row]) <= LIMIT) taken.push(row);
    return taken;
  };
  return { before: upTo(rows.slice(0, at).reverse()), after: upTo(rows.slice(at)) };
}
const sessionsOf = (rows: readonly Row[]) => rows.reduce((total, row) => total + row[0], 0);

export function demoTrends(params: TrendsParams = {}, now = Date.now()): TrendsResult {
  const count = params.weeks ?? 12;
  const weeks = weeksUntil(now, count);
  return {
    weeks,
    fewSessions: FEW,
    vendors: Object.entries(ROWS)
      .filter(([vendor]) => !params.vendor || params.vendor === vendor)
      .map(([vendor, known]) => {
        const rows = Array.from({ length: count }, (_, i) => known[i - count + 12] ?? NONE);
        return {
          vendor,
          sessions: sessionsOf(rows),
          weeks: rows.map((row) => ({
            sessions: row[0],
            few: isFew(row[0]),
            values: valuesOf([row]),
          })),
          commits: (COMMITS[vendor] ?? []).map(({ back, hours, ...commit }) => {
            const { before, after } = sidesOf(vendor, back);
            return {
              ...commit,
              at: timeOf(weeks, back, hours),
              before: sessionsOf(before),
              after: sessionsOf(after),
            };
          }),
        };
      }),
    withoutLogs: [],
    history: "read",
  };
}

const timeOf = (weeks: TrendsResult["weeks"], back: number, hours: number): string =>
  new Date(Date.parse(weeks.at(-back)?.from ?? "") + hours * HOUR).toISOString();

export function demoCompare(
  { vendor, commit: id }: TrendsCompareParams,
  now = Date.now(),
): TrendsCompareResult | undefined {
  const commits = COMMITS[vendor] ?? [];
  const found = commits.find((c) => c.sha.startsWith(id));
  if (!found) return undefined;
  const weeks = weeksUntil(now, 12);
  const { back, hours, ...commit } = found;
  const sides = sidesOf(vendor, back);
  const side = (rows: Row[], models: Side["models"], versions: Side["versions"]): Side => ({
    sessions: sessionsOf(rows),
    few: isFew(sessionsOf(rows)),
    values: valuesOf(rows),
    models,
    versions,
  });
  const claude = vendor === "claude-code";
  const [model, old, current] = claude
    ? ["claude-opus-5-5", "2.1.340", "2.1.353"]
    : ["gpt-5.5-codex", "0.128.0", "0.131.0"];
  const n = { before: sessionsOf(sides.before), after: sessionsOf(sides.after) };
  return {
    vendor,
    commit: { ...commit, at: timeOf(weeks, back, hours) },
    limit: LIMIT,
    before: side(
      sides.before,
      [{ name: model, sessions: n.before }],
      [{ name: old, sessions: n.before }],
    ),
    after: side(
      sides.after,
      [{ name: model, sessions: n.after }],
      [{ name: current, sessions: n.after }],
    ),
    alsoChanged: ["version"],
    across: 1,
    others: commits
      .filter((c) => c !== found && Math.abs(c.back - back) <= 2)
      .map((c) => ({ sha: c.sha, title: c.title, at: timeOf(weeks, c.back, c.hours) })),
  };
}
