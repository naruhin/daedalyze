import type { DriftItem, DriftReport } from "@daedalyze/engine";
import type { IRNode } from "@daedalyze/ir";
import { driftReport } from "@daedalyze/server";
import { type Command, Option } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  hookLabel,
  type IO,
  json,
  LEVELS,
  pad,
  withCommon,
} from "./common.ts";
import { loadHarness } from "./harness.ts";
import { driftView } from "./views.ts";

const where = (s: DriftItem["sides"][number]) => `${s.source.file}:${s.source.range[0]}`;
type Nodes = ReadonlyMap<string, IRNode>;
const label = (s: DriftItem["sides"][number], nodes: Nodes) => {
  const full = s.kind === "hook" ? hookLabel(nodes.get(s.nodeId), s.name) : s.name;
  const name = full.length > 50 ? `${full.slice(0, 49)}…` : full;
  return `${name} (${where(s)})`;
};

/** The items that concern a pair of vendors: matched between them, or missing in one of them. */
export function itemsBetween(
  report: DriftReport,
  va: string | undefined,
  vb: string | undefined,
): DriftItem[] {
  return report.items.filter((item) => {
    const vendors = item.sides.map((s) => s.vendor);
    if (item.sides.length === 2) return vendors.includes(va ?? "") && vendors.includes(vb ?? "");
    return (
      (vendors[0] === va && item.missingIn === vb) || (vendors[0] === vb && item.missingIn === va)
    );
  });
}

function driftText(report: DriftReport, all: boolean, nodes: Nodes): string {
  if (report.vendors.length < 2) {
    return `${report.vendors.length === 0 ? "no vendor" : `only ${report.vendors[0]}`} configured here: nothing to compare\n`;
  }
  const out: string[] = [];
  for (let i = 0; i < report.vendors.length; i++) {
    for (let j = i + 1; j < report.vendors.length; j++) {
      const [va, vb] = [report.vendors[i], report.vendors[j]];
      const items = itemsBetween(report, va, vb);
      const count = (status: DriftItem["status"]) =>
        items.filter((x) => x.status === status).length;
      out.push(
        `${va} ↔ ${vb}: ${count("same")} same, ${count("diverged")} diverged, ${count("only")} in one only${count("no-counterpart") > 0 ? `, ${count("no-counterpart")} without a counterpart kind` : ""}`,
      );
      const pairs = (status: DriftItem["status"], title: string) => {
        const list = items.filter((x) => x.status === status);
        if (list.length === 0) return;
        out.push("", `${title}:`);
        for (const x of list) {
          const [a, b] = x.sides;
          if (!a || !b) continue;
          const how = `${x.by === "name" ? "" : `, by ${x.by}`}${x.stub ? ", one only points at the other" : ""}`;
          out.push(
            `  ${pad(x.family, 11)} ${label(a, nodes)}  ↔  ${label(b, nodes)}  ${x.similarity?.toFixed(2)}${how}`,
          );
        }
      };
      pairs("diverged", "diverged");
      for (const vendor of [va, vb]) {
        for (const status of ["only", "no-counterpart"] as const) {
          const list = items.filter((x) => x.status === status && x.sides[0]?.vendor === vendor);
          if (list.length === 0) continue;
          const other = list[0]?.missingIn;
          out.push(
            "",
            status === "only"
              ? `only in ${vendor} (missing in ${other}):`
              : `only in ${vendor} (${other} has no such kind):`,
          );
          for (const x of list) {
            const s = x.sides[0];
            if (s)
              out.push(
                `  ${pad(s.kind, 11)} ${label(s, nodes)}${x.intended ? "  (drift.single)" : ""}`,
              );
          }
        }
      }
      if (all) pairs("same", "same");
      else if (count("same") > 0) out.push("", `${count("same")} same (--all lists them)`);
      out.push("");
    }
  }
  const unknown = report.findings.filter((f) => f.code === "drift/unknown-id");
  for (const f of unknown) out.push(`warn  ${f.message}  [${f.code}]`);
  return `${out.join("\n").trimEnd()}\n`;
}

export function registerDriftCommand(root: Command, io: IO, onExit: (code: number) => void): void {
  withCommon(
    root
      .command("drift")
      .description("components that differ between the vendors configured in the repository"),
    ["text", "json"],
  )
    .option("--all", "also list the components that are the same")
    .addOption(
      new Option("--fail-on <level>", "lowest finding level that makes the exit code 1")
        .choices([...LEVELS, "never"])
        .default("error"),
    )
    .action(async (path: string, options: CommonOptions & { all?: boolean; failOn: string }) => {
      const harness = await loadHarness(harnessOptions(path, options));
      const report = await driftReport(harness);
      for (const { code, message } of harness.diagnostics)
        if (code === "links-as-text") io.stderr(`daedalyze: ${message}\n`);
      const nodes = new Map(harness.ir.nodes.map((n) => [n.id, n]));
      const all = options.all === true;
      if (options.format === "json") io.stdout(json(report));
      else if (io.terminal) io.stdout(driftView(report, all, nodes, io.terminal));
      else io.stdout(driftText(report, all, nodes));
      const failing = LEVELS.slice(
        0,
        LEVELS.indexOf(options.failOn as (typeof LEVELS)[number]) + 1,
      );
      onExit(
        report.findings.some((f) => (failing as readonly string[]).includes(f.level))
          ? EXIT.findings
          : EXIT.ok,
      );
    });
}
