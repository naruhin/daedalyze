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
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { HarnessService, METHODS } from "@daedalyze/server";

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

const svc = new HarnessService({ path: repo, logsHome: home, store: ":memory:" });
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
    "component/get": () => svc.component(params as never),
    "usage/map": () => svc.usageMap(params as never),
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
}
// Every component page the screens can open (rules aside): agents, never-used ones, hooks.
for (const node of ir.nodes) await call("component/get", { nodeId: node.id });
await call("usage/map");
for (const vendor of ir.vendors) await call("usage/map", { vendor });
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
