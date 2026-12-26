/**
 * Posts the Daedalyze report as one pull request comment and updates that
 * comment on later runs. Run by the action after `daedalyze report`:
 *
 *   node dist/comment.mjs <report.md>
 *
 * Environment: DAEDALYZE_TOKEN, GITHUB_API_URL, GITHUB_REPOSITORY,
 * GITHUB_EVENT_PATH. A token without write access (a pull request from a
 * fork) is not an error: the report stays in the job summary.
 */
import { readFileSync } from "node:fs";

/** First line of the report, as `REPORT_MARKER` of the CLI writes it. */
export const MARKER = "<!-- daedalyze-report -->";

/** Around the scores of the scenarios, as the CLI writes them. */
export const SCENARIOS = ["<!-- daedalyze-scenarios -->", "<!-- /daedalyze-scenarios -->"] as const;
const OUTDATED =
  "_From an earlier run: a later push is not in these scores. To run the scenarios again, remove the label and set it again._";

/** GitHub rejects comment bodies longer than this. */
export const MAX_BODY = 65536;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface CommentTarget {
  api: string;
  /** `owner/name`. */
  repository: string;
  issue: number;
  token: string;
}

export type CommentResult =
  { action: "created" | "updated"; id: number } | { action: "skipped"; reason: string };

/** The report cut to the size GitHub accepts, with a note where it was cut. */
export function fitBody(body: string): string {
  if (body.length <= MAX_BODY) return body;
  const note = "\n\n_The report is cut here; the job summary has all of it._\n";
  return body.slice(0, MAX_BODY - note.length) + note;
}

/** A row of the table of scores that ends in this word, as the CLI writes it. */
export const LOWER = "🔻 lower";

/**
 * The report of a push knows nothing of the scores further down, and its title
 * would read as if all were well: so the warning stays at the top.
 */
function warnOfLower(body: string, block: string): string {
  const lower = block.split("\n").filter((line) => line.endsWith(`| ${LOWER} |`)).length;
  if (lower === 0) return body;
  const lines = body.split("\n");
  const title = lines.findIndex((line) => line.startsWith("### "));
  const what = lower === 1 ? "1 scenario" : `${lower} scenarios`;
  lines.splice(
    title + 1,
    0,
    "",
    "> [!WARNING]",
    `> - ${what} scored lower in an earlier run on this pull request. The scores are below; a later push is not in them.`,
  );
  return lines.join("\n");
}

function scenariosOf(body: string): string | undefined {
  const start = body.indexOf(SCENARIOS[0]);
  const end = body.indexOf(SCENARIOS[1], start);
  return start < 0 || end < 0 ? undefined : body.slice(start, end + SCENARIOS[1].length);
}

/**
 * The scenarios cost money and run only when somebody asks, the report runs on
 * every push: scores of an earlier version stay in the comment, marked as such.
 */
export function keepScenarios(body: string, earlier: string): string {
  const old = scenariosOf(earlier);
  if (old === undefined || scenariosOf(body) !== undefined) return body;
  const block = old.includes(OUTDATED)
    ? old
    : old.replace(SCENARIOS[0], () => `${SCENARIOS[0]}\n${OUTDATED}\n`);
  return `${warnOfLower(body, block).trimEnd()}\n\n${block}\n`;
}

/** The pull request number of a `pull_request` or `pull_request_target` event payload. */
export function issueOf(event: unknown): number | undefined {
  if (typeof event !== "object" || event === null) return undefined;
  const e = event as { pull_request?: { number?: unknown }; number?: unknown };
  const n = e.pull_request?.number ?? e.number;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
}

export async function upsertComment(
  target: CommentTarget,
  body: string,
  fetchImpl: Fetch = fetch,
): Promise<CommentResult> {
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${target.token}`,
    "content-type": "application/json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "daedalyze-action",
  };
  const base = `${target.api.replace(/\/$/, "")}/repos/${target.repository}`;

  let existing: { id: number; body?: string } | undefined;
  for (let page = 1; page <= 50 && existing === undefined; page++) {
    const res = await fetchImpl(
      `${base}/issues/${target.issue}/comments?per_page=100&page=${page}`,
      { headers },
    );
    if (!res.ok) return skipped(res, "list comments");
    const comments = (await res.json()) as { id: number; body?: string }[];
    existing = comments.find((c) => c.body?.startsWith(MARKER));
    if (comments.length < 100) break;
  }

  const text = fitBody(keepScenarios(body, existing?.body ?? ""));
  const res =
    existing === undefined
      ? await fetchImpl(`${base}/issues/${target.issue}/comments`, {
          method: "POST",
          headers,
          body: JSON.stringify({ body: text }),
        })
      : await fetchImpl(`${base}/issues/comments/${existing.id}`, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ body: text }),
        });
  if (!res.ok) return skipped(res, existing === undefined ? "create the comment" : "update it");
  const { id } = (await res.json()) as { id: number };
  return { action: existing === undefined ? "created" : "updated", id };
}

function skipped(res: Response, what: string): CommentResult {
  const why =
    res.status === 403 || res.status === 404
      ? "the token cannot write to this pull request (a fork, or `pull-requests: write` is missing)"
      : `GitHub answered ${res.status}`;
  return { action: "skipped", reason: `could not ${what}: ${why}` };
}

async function main(): Promise<number> {
  const file = process.argv[2];
  const { DAEDALYZE_TOKEN, GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_EVENT_PATH } = process.env;
  if (!file || !DAEDALYZE_TOKEN || !GITHUB_REPOSITORY || !GITHUB_EVENT_PATH) {
    console.log("::warning::Daedalyze: no report, token or event; the comment is skipped");
    return 0;
  }
  const issue = issueOf(JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8")));
  if (issue === undefined) {
    console.log("Daedalyze: not a pull request; the report is in the job summary only");
    return 0;
  }
  const result = await upsertComment(
    {
      api: GITHUB_API_URL ?? "https://api.github.com",
      repository: GITHUB_REPOSITORY,
      issue,
      token: DAEDALYZE_TOKEN,
    },
    readFileSync(file, "utf8"),
  );
  if (result.action === "skipped") console.log(`::warning::Daedalyze: ${result.reason}`);
  else console.log(`Daedalyze: comment ${result.id} ${result.action}`);
  return 0;
}

// Run only as the bundled entry point, not when a test imports the module.
if (process.argv[1] && /comment\.m?js$/.test(process.argv[1])) {
  main().then(
    (code) => process.exit(code),
    (error: Error) => {
      // A failed comment never fails the check: the summary has the report.
      console.log(`::warning::Daedalyze: the comment failed: ${error.message}`);
      process.exit(0);
    },
  );
}
