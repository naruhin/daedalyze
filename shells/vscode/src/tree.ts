import type { ResultOf } from "@daedalyze/server/protocol";
import type { FileLocation } from "@daedalyze/ui/src/transport.ts";

type HarnessIR = ResultOf<"workspace/ir">;
type IRNode = HarnessIR["nodes"][number];
type NodeKind = IRNode["kind"];

export interface VendorGroup {
  type: "vendor";
  id: string;
  vendor: string;
  count: number;
  children: KindGroup[];
}

export interface KindGroup {
  type: "kind";
  id: string;
  vendor: string;
  kind: string;
  label: string;
  children: ComponentItem[];
}

export interface ComponentItem {
  type: "component";
  /** IR node id. */
  id: string;
  kind: string;
  label: string;
  description: string;
  tooltip: string;
  location: FileLocation;
}

export type TreeElement = VendorGroup | KindGroup | ComponentItem;

/** Kinds in the order of the IR, plural labels for the groups. */
export const KIND_LABELS: Record<NodeKind, string> = {
  instruction: "Instructions",
  rule: "Rules",
  skill: "Skills",
  agent: "Agents",
  command: "Commands",
  hook: "Hooks",
  mcpServer: "MCP servers",
  tool: "Tools",
  permission: "Permissions",
  plugin: "Plugins",
  document: "Documents",
};

/** Codicon per kind. */
export const KIND_ICONS: Record<NodeKind, string> = {
  instruction: "book",
  rule: "law",
  skill: "lightbulb",
  agent: "person",
  command: "terminal",
  hook: "zap",
  mcpServer: "server",
  tool: "tools",
  permission: "shield",
  plugin: "extensions",
  document: "file",
};

const KIND_ORDER = Object.keys(KIND_LABELS);

/** `950`, `1.2k`, `34k`, `1.5M`. */
export function compactCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/**
 * Token count with its origin: `≈` marks the local estimate (the UI uses the
 * same sign), plain numbers come from the provider API.
 */
export function tokenText(tokens: IRNode["tokens"]): string | undefined {
  if (!tokens) return undefined;
  return `${tokens.method === "local" ? "≈" : ""}${compactCount(tokens.count)} tokens`;
}

function describe(node: IRNode): string | undefined {
  const value = (node as { description?: unknown }).description;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function component(node: IRNode): ComponentItem {
  const line = node.source.range[0];
  const tokens = tokenText(node.tokens);
  const parts = [tokens, node.layer !== "project" ? node.layer : undefined].filter(
    (part): part is string => part !== undefined,
  );
  const tooltip = [
    `${node.name} (${node.kind}, ${node.vendor})`,
    `${node.source.file}:${line}`,
    `Layer: ${node.layer} · Load: ${node.load}`,
    node.tokens
      ? `Tokens: ${node.tokens.count} (${
          node.tokens.method === "local"
            ? "approximate, local estimate"
            : "counted by the provider API"
        })`
      : "Tokens: not counted",
    describe(node),
  ].filter((part): part is string => part !== undefined);
  return {
    type: "component",
    id: node.id,
    kind: node.kind,
    label: node.name,
    description: parts.join(" · "),
    tooltip: tooltip.join("\n"),
    location: { file: node.source.file, line },
  };
}

/** The Components tree: vendor, then kind, then node, each level sorted. */
export function buildTree(ir: Pick<HarnessIR, "vendors" | "nodes">): VendorGroup[] {
  const vendors = new Map<string, Map<string, IRNode[]>>();
  for (const vendor of ir.vendors) vendors.set(vendor, new Map());
  for (const node of ir.nodes) {
    let kinds = vendors.get(node.vendor);
    if (!kinds) {
      kinds = new Map();
      vendors.set(node.vendor, kinds);
    }
    const list = kinds.get(node.kind);
    if (list) list.push(node);
    else kinds.set(node.kind, [node]);
  }
  const rank = (kind: string) => {
    const index = KIND_ORDER.indexOf(kind);
    return index < 0 ? KIND_ORDER.length : index;
  };
  return [...vendors.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([vendor, kinds]) => {
      const children = [...kinds.entries()]
        .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
        .map(
          ([kind, nodes]): KindGroup => ({
            type: "kind",
            id: `${vendor}/${kind}`,
            vendor,
            kind,
            label: KIND_LABELS[kind as NodeKind] ?? kind,
            children: nodes
              .map(component)
              .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)),
          }),
        );
      return {
        type: "vendor" as const,
        id: vendor,
        vendor,
        count: children.reduce((sum, group) => sum + group.children.length, 0),
        children,
      };
    });
}
