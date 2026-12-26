// Прогоняет адаптеры на репозитории и печатает, что они нашли.
// Запуск из корня daedalyze:
//   pnpm tsx scripts/scan.ts <путь к репозиторию> [--launch <каталог>] [--user] [--home <каталог>]
import { adapter as claudeCode } from "../packages/adapter-claude-code/src/index.ts";
import { adapter as codex } from "../packages/adapter-codex/src/index.ts";
import { adapter as copilotCli } from "../packages/adapter-copilot-cli/src/index.ts";
import { adapter as cursor } from "../packages/adapter-cursor/src/index.ts";
import { adapter as custom } from "../packages/adapter-custom/src/index.ts";
import {
  defaultResolveContext,
  discoverRoots,
  type LayerSet,
  linkReferences,
  mergeIR,
  type RepoRef,
} from "../packages/adapter-kit/src/index.ts";
import type { HarnessIR } from "../packages/ir/src/index.ts";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const root =
  args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")) ?? process.cwd();
const launchDir = flag("--launch");
const homeDir = flag("--home");
const layers: LayerSet = args.includes("--user")
  ? ["user", "project", "local"]
  : ["project", "local"];
const repo: RepoRef = {
  root,
  ...(launchDir ? { launchDir } : {}),
  ...(homeDir ? { homeDir } : {}),
};

console.log(`репозиторий: ${root}`);
console.log(`каталог запуска: ${launchDir ?? "."}, слои: ${layers.join(", ")}`);
console.log(`корни харнесса: ${(await discoverRoots(repo)).join(", ")}`);

const parts: HarnessIR[] = [];
for (const adapter of [claudeCode, codex, copilotCli, cursor, custom]) {
  if (!(await adapter.detect(repo))) {
    console.log(`\n${adapter.id}: не найден`);
    continue;
  }
  const ir = await adapter.parse(repo, layers);
  parts.push(ir);
  const counts = new Map<string, number>();
  for (const node of ir.nodes) {
    const key = `${node.kind} (${node.load})`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  console.log(`\n${adapter.id} [${ir.vendors.join(", ")}]: ${ir.nodes.length} узлов`);
  for (const [key, count] of [...counts].sort()) console.log(`  ${key}: ${count}`);
  const atStart = adapter.resolveContext(ir, { phase: "session-start" });
  console.log(`  в контексте на старте: ${atStart.length}`);
}

if (parts.length === 0) process.exit(0);
const ir = await linkReferences(mergeIR(parts), repo);

console.log(`\nобъединённый IR: ${ir.nodes.length} узлов, ${ir.edges.length} рёбер`);
const edgeCounts = new Map<string, number>();
for (const edge of ir.edges) edgeCounts.set(edge.type, (edgeCounts.get(edge.type) ?? 0) + 1);
for (const [type, count] of [...edgeCounts].sort()) console.log(`  ${type}: ${count}`);

console.log("\nузлы (без правил):");
for (const node of ir.nodes) {
  if (node.kind === "rule") continue;
  const scope = node.scope ? `  scope=${node.scope.paths.join(",")}` : "";
  console.log(
    `  ${node.kind.padEnd(11)} ${node.load.padEnd(11)} ${node.layer.padEnd(7)} ${node.source.file}${scope}`,
  );
}

const unresolved = ir.nodes.filter((node) => node.ext && "unresolved" in node.ext);
if (unresolved.length > 0) {
  console.log("\nнеразрешённые ссылки (ext.unresolved):");
  for (const node of unresolved)
    console.log(`  ${node.id}: ${JSON.stringify(node.ext?.unresolved)}`);
}

const instructed = ir.nodes.filter((node) => node.load === "instructed" && node.kind !== "rule");
const orphans = instructed.filter(
  (node) => !ir.edges.some((edge) => edge.type === "references" && edge.to === node.id),
);
console.log(`\ninstructed-узлов: ${instructed.length}, без входящих references: ${orphans.length}`);
for (const node of orphans) console.log(`  ${node.id}`);

const rules = ir.nodes.filter((node) => node.kind === "rule");
const low = rules.filter((node) => node.ext?.ruleConfidence === "low").length;
console.log(`\nправил: ${rules.length} (low: ${low})`);
console.log(
  `в контексте на старте (общий resolveContext): ${defaultResolveContext(ir, { phase: "session-start" }).length}`,
);
