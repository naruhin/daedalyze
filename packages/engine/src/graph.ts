import type { HarnessIR, IRNode } from "@daedalyze/ir";

export interface GraphOptions {
  /** Include rule nodes and their `contains` edges. Default false: rules make graphs unreadable. */
  rules?: boolean;
}

/** Nodes and edges to draw: without rules unless asked, edges only between drawn nodes. */
export function graphView(ir: HarnessIR, options: GraphOptions = {}): HarnessIR {
  const nodes = ir.nodes.filter((node) => options.rules || node.kind !== "rule");
  const ids = new Set(nodes.map((node) => node.id));
  return { ...ir, nodes, edges: ir.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) };
}

const label = (node: IRNode): string => `${node.kind}\n${node.name}\n(${node.load})`;
const dotString = (text: string): string =>
  `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;

const SHAPES: Partial<Record<IRNode["kind"], string>> = {
  instruction: "note",
  rule: "plaintext",
  agent: "box3d",
  skill: "component",
  command: "cds",
  hook: "hexagon",
  mcpServer: "cylinder",
  document: "folder",
  plugin: "tab",
};

/** Graphviz DOT, one cluster per vendor. Dashed nodes are `instructed`. */
export function toDot(ir: HarnessIR, options: GraphOptions = {}): string {
  const view = graphView(ir, options);
  const lines = [
    "digraph harness {",
    "  rankdir=LR;",
    '  node [fontname="Helvetica", fontsize=10];',
  ];
  const vendors = [...new Set(view.nodes.map((node) => node.vendor))].sort();
  vendors.forEach((vendor, i) => {
    lines.push(`  subgraph cluster_${i} {`, `    label=${dotString(vendor)};`);
    for (const node of view.nodes.filter((n) => n.vendor === vendor)) {
      const style = node.load === "instructed" ? ', style="dashed"' : "";
      lines.push(
        `    ${dotString(node.id)} [label=${dotString(label(node))}, shape=${SHAPES[node.kind] ?? "box"}${style}];`,
      );
    }
    lines.push("  }");
  });
  for (const edge of view.edges) {
    lines.push(
      `  ${dotString(edge.from)} -> ${dotString(edge.to)} [label=${dotString(edge.type)}];`,
    );
  }
  lines.push("}");
  return `${lines.join("\n")}\n`;
}

const mermaidText = (text: string): string =>
  text.replace(/"/g, "#quot;").replace(/</g, "#lt;").replace(/>/g, "#gt;").replace(/\n/g, "<br/>");

/** Mermaid flowchart, one subgraph per vendor. Ids are positional (`n0`, `n1`, ...). */
export function toMermaid(ir: HarnessIR, options: GraphOptions = {}): string {
  const view = graphView(ir, options);
  const key = new Map(view.nodes.map((node, i) => [node.id, `n${i}`]));
  const lines = ["flowchart LR"];
  const vendors = [...new Set(view.nodes.map((node) => node.vendor))].sort();
  vendors.forEach((vendor, i) => {
    lines.push(`  subgraph v${i}["${mermaidText(vendor)}"]`);
    for (const node of view.nodes.filter((n) => n.vendor === vendor)) {
      lines.push(`    ${key.get(node.id)}["${mermaidText(label(node))}"]`);
    }
    lines.push("  end");
  });
  for (const edge of view.edges) {
    const arrow = edge.type === "references" ? "-.->" : "-->";
    lines.push(`  ${key.get(edge.from)} ${arrow}|${edge.type}| ${key.get(edge.to)}`);
  }
  return `${lines.join("\n")}\n`;
}
