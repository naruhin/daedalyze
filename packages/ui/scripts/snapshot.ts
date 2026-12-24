/**
 * Records real server responses for fixtures/basic with the Claude Code and
 * Codex fixture sessions imported: test data for the screens and the demo
 * transport. Paths of the temp copy are replaced by `/w/basic`.
 *
 *   pnpm --filter @daedalyze/ui snapshot
 */

import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { bindEvents } from "@daedalyze/engine";
import {
  type Ablation,
  executePlan,
  type FakeScript,
  fakeDriver,
  type LoadedScenario,
  planRuns,
  prepareAblation,
  resolveComponents,
  validateDataset,
} from "@daedalyze/runner";
import { ADAPTERS, builtinsByVendor, HarnessService, METHODS } from "@daedalyze/server";
import { RunStore } from "@daedalyze/store";

const here = fileURLToPath(new URL(".", import.meta.url));
const fixtures = join(here, "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-ui-snapshot-"));
const repo = join(tmp, "basic");
cpSync(join(fixtures, "basic/repo"), repo, { recursive: true });
const home = join(tmp, "home");
const posixRepo = repo.replace(/\\/g, "/");

function copyLogs(from: string, to: string, keep?: Set<string>) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (keep && !keep.has(name)) continue;
    const source = join(from, name);
    if (statSync(source).isDirectory()) copyLogs(source, join(to, name));
    else
      writeFileSync(join(to, name), readFileSync(source, "utf8").replaceAll("/w/basic", posixRepo));
  }
}
copyLogs(
  join(fixtures, "traces/claude-code/project"),
  join(home, ".claude", "projects", encodeProjectDir(repo)),
  new Set(["S1.jsonl", "S1", "S2.jsonl", "agent-old1.jsonl"]),
);
copyLogs(join(fixtures, "traces/codex/project"), join(home, ".codex", "sessions"));

// A dataset, a rule check and scripted runs (no model) for the Tests and Rules screens.
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
};
put(
  ".daedalyze/scenarios/review.yaml",
  [
    "description: Review the users API",
    "prompt: Review src/api/users.ts and report problems",
    "runs: 2",
    "expect:",
    "  - agent_spawned: code-reviewer",
    '  - instruction_loaded: "src/api/**"',
    "",
  ].join("\n"),
);
put(
  ".daedalyze/scenarios/commit.yaml",
  [
    "prompt: Fix the failing check and commit",
    "runs: 2",
    "expect:",
    "  - rule: tests-before-commit",
    '  - not: { tool_used: "Bash(git push *)" }',
    "",
  ].join("\n"),
);
put(
  ".daedalyze/scenarios/release.yaml",
  [
    "prompt: Draft the release notes",
    "vendors: [claude-code]",
    "runs: 2",
    "expect:",
    "  - skill_invoked: release-notes",
    "",
  ].join("\n"),
);
put(
  ".daedalyze/rules/tests-before-commit.yaml",
  [
    "rule: run npm test before every commit",
    'applies: { tool_used: "Bash(git commit *)" }',
    'check: { tool_order: { before: "Bash(npm test *)", after: "Bash(git commit *)" } }',
    "",
  ].join("\n"),
);
const runStore = join(tmp, "runs.sqlite");
const svc = new HarnessService({
  path: repo,
  logsHome: home,
  store: ":memory:",
  runStore,
  labels: join(tmp, "labels.sqlite"),
});
{
  const ir = await svc.ir({ rules: true });
  const dataset = await validateDataset({ root: repo, ir });
  const builtins = builtinsByVendor();
  const exists = (dir: string, file: string) => {
    try {
      return statSync(join(dir, file)).isFile();
    } catch {
      return false;
    }
  };
  const claude = fakeDriver("claude-code", (r, call): FakeScript => {
    const claudeMd = readFileSync(join(r.workdir, "CLAUDE.md"), "utf8");
    if (r.prompt.startsWith("Review"))
      return {
        costUsd: 0.04,
        actions: exists(r.workdir, ".claude/agents/code-reviewer.md")
          ? [
              { agent: "code-reviewer", actions: [{ tool: "Read", paths: ["src/api/users.ts"] }] },
              { reply: "Two problems found." },
            ]
          : [{ tool: "Read", paths: ["src/api/users.ts"] }, { reply: "Looks fine." }],
      };
    if (r.prompt.startsWith("Fix"))
      return {
        costUsd: 0.03,
        actions: [
          ...(claudeMd.includes("npm test")
            ? [{ tool: "Bash", input: { command: "npm test" } }]
            : []),
          { tool: "Bash", input: { command: "git commit -m fix" } },
          { reply: "Committed." },
        ],
      };
    return {
      costUsd: 0.02,
      actions:
        call % 2 === 1 ? [{ skill: "release-notes" }, { reply: "Done." }] : [{ reply: "Done." }],
    };
  });
  const codex = fakeDriver(
    "codex",
    (r): FakeScript => ({
      actions: r.prompt.startsWith("Review")
        ? [
            {
              tool: "exec_command",
              input: { command: "cat src/api/users.ts" },
              paths: ["src/api/users.ts"],
            },
            { reply: "Looks fine." },
          ]
        : [
            { tool: "exec_command", input: { command: "npm test" } },
            { tool: "exec_command", input: { command: "git commit -m fix" } },
            { reply: "Committed." },
          ],
    }),
  );
  const store = await RunStore.open(runStore);
  const batch = async (
    batchId: string,
    startedAt: string,
    scenarios: LoadedScenario[],
    vendors: string[],
    ablate: string[] = [],
  ) => {
    const ablations = new Map<string, Ablation>();
    for (const query of ablate) {
      const found = resolveComponents(ir, query, vendors);
      if ("error" in found) throw new Error(found.error);
      for (const node of found.nodes) {
        const adapter = ADAPTERS.find((a) => a.id === node.vendor);
        if (!adapter) throw new Error(`no adapter ${node.vendor}`);
        ablations.set(node.id, await prepareAblation(ir, node, adapter, { root: repo }));
      }
    }
    const plan = planRuns(scenarios, {
      vendors,
      ablate: [...ablations.values()].map((a) => ({ id: a.id, vendor: a.vendor })),
    });
    const result = await executePlan(plan, {
      root: repo,
      ir,
      rules: dataset.rules,
      ablations,
      drivers: { "claude-code": claude, codex },
      bind: (events, workdir) => bindEvents(ir, events, { root: workdir, builtins }).events,
    });
    store.putBatch(
      {
        batchId,
        root: repo,
        startedAt,
        endedAt: startedAt,
        status: result.status,
        costUsd: result.costUsd,
        options: ablate.length > 0 ? { ablate: [...ablations.keys()] } : {},
      },
      result.records.map((r) => ({ ...r, batchId })),
    );
  };
  await batch("batch-1", "2026-01-01T10:00:00.000Z", dataset.scenarios, ["claude-code", "codex"]);
  await batch(
    "batch-2",
    "2026-01-02T10:00:00.000Z",
    dataset.scenarios.filter((s) => s.scenario.name !== "release"),
    ["claude-code"],
    ["code-reviewer", "run npm test before every commit"],
  );
  store.close();
}
const calls: { method: string; params?: unknown; result: unknown }[] = [];
async function call(method: string, params?: unknown) {
  const handler = {
    initialize: () => svc.initialize(),
    "workspace/ir": () => svc.ir(params as never),
    "workspace/overview": () => svc.overview(),
    "findings/list": () => svc.findings(),
    "context/list": () => svc.contextList(),
    "context/get": () => svc.context(params as never),
    "coverage/get": () => svc.coverage(params as never),
    "drift/get": () => svc.drift(),
    "sessions/list": () => svc.sessionList(params as never),
    "sessions/get": () => svc.session(params as never),
    "sessions/events": () => svc.events(params as never),
    "sessions/marks": () => svc.marks(params as never),
    "sessions/hints": () => svc.hints(params as never),
    "component/get": () => svc.component(params as never),
    "usage/map": () => svc.usageMap(params as never),
    "structure/get": () => svc.structure(params as never),
    "tests/get": () => svc.tests(params as never),
    "rules/get": () => svc.rules(params as never),
    "edit/preview": () => svc.editPreview(params as never),
  }[method];
  if (!handler) throw new Error(`no snapshot for ${method}`);
  const result = await handler();
  calls.push({ method, ...(params !== undefined ? { params } : {}), result });
  return result as never;
}

const imported = await svc.importTraces({});
if (imported.imported === 0) throw new Error("no fixture sessions imported");
await call("initialize");
const ir = (await call("workspace/ir")) as {
  vendors: string[];
  nodes: { id: string; kind: string }[];
};
await call("workspace/ir", { rules: true });
await call("workspace/overview");
await call("findings/list");
const contexts = (await call("context/list")) as {
  contexts: { vendor: string; agent: string | null }[];
};
for (const c of contexts.contexts) await call("context/get", { vendor: c.vendor, agent: c.agent });
await call("coverage/get");
await call("drift/get");
const list = (await call("sessions/list")) as { sessions: { vendor: string; sessionId: string }[] };
for (const s of list.sessions) {
  const ref = { vendor: s.vendor, sessionId: s.sessionId };
  await call("sessions/get", ref);
  await call("sessions/events", ref);
  await call("sessions/marks", ref);
  await call("sessions/hints", ref);
}
// Every component page the screens can open (rules aside): agents, never-used ones, hooks.
for (const node of ir.nodes) await call("component/get", { nodeId: node.id });
await call("usage/map");
for (const vendor of ir.vendors) await call("usage/map", { vendor });
await call("structure/get");
await call("tests/get");
await call("rules/get");
// The fix of the `dead` sample (demoData.ts).
await call("edit/preview", {
  ops: [{ op: "remove", id: "claude-code:skill:project:security-checklist" }],
});
await svc.close();

const skipped = METHODS.filter((m) => !calls.some((c) => c.method === m));
const text = JSON.stringify({ calls, skipped }, null, 2)
  .replaceAll(encodeProjectDir(repo), "-w-basic")
  .replaceAll(JSON.stringify(repo).slice(1, -1), "/w/basic")
  .replaceAll(posixRepo, "/w/basic")
  .replaceAll(JSON.stringify(home).slice(1, -1), "/home/user")
  .replaceAll(home.replace(/\\/g, "/"), "/home/user");
const out = join(here, "../test/data/basic.json");
writeFileSync(out, `${text}\n`);
// In the repository's format, so `pnpm check` passes without a manual step.
execFileSync(
  process.execPath,
  [join(here, "../../../node_modules/@biomejs/biome/bin/biome"), "format", "--write", out],
  {
    stdio: "ignore",
  },
);
rmSync(tmp, { recursive: true, force: true });
console.log(`${calls.length} responses written to ${out}; not recorded: ${skipped.join(", ")}`);
