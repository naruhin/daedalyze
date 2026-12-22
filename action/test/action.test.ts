import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { REPORT_MARKER } from "@daedalyze/cli";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { fitBody, issueOf, MARKER, MAX_BODY, upsertComment } from "../src/comment.ts";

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

describe("action.yml", () => {
  const action = parse(readFileSync(join(here, "..", "action.yml"), "utf8")) as {
    inputs: Record<string, { default?: string }>;
    outputs: Record<string, { value: string }>;
    runs: { using: string; steps: { id?: string; run?: string; uses?: string; env?: object }[] };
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

  it("defaults to failing on new errors only", () => {
    expect(action.inputs["fail-on"]?.default).toBe("error");
    expect(action.inputs["fail-scope"]?.default).toBe("new");
  });
});
