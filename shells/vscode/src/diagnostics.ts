import type { Finding } from "@daedalyze/server/protocol";

export type DiagnosticSeverity = "error" | "warning" | "information";

export const DIAGNOSTIC_SOURCE = "Daedalyze";

/** A Problems-panel entry without the `vscode` types: 0-based lines. */
export interface DiagnosticSpec {
  /** 0-based line the finding points at: the first line of its range. */
  line: number;
  severity: DiagnosticSeverity;
  code: string;
  message: string;
  source: typeof DIAGNOSTIC_SOURCE;
  nodeId?: string;
}

const SEVERITY: Record<Finding["level"], DiagnosticSeverity> = {
  error: "error",
  warn: "warning",
  info: "information",
};

const RANK: Record<DiagnosticSeverity, number> = { error: 0, warning: 1, information: 2 };

/**
 * Groups findings by their repo-relative file for a `DiagnosticCollection`.
 * Findings without a location (unknown components seen only in the logs) are
 * left to the UI. A finding marks the first line of its range: underlining
 * the whole range of a node would cover entire files.
 */
export function groupFindings(findings: readonly Finding[]): Map<string, DiagnosticSpec[]> {
  const byFile = new Map<string, DiagnosticSpec[]>();
  const seen = new Set<string>();
  for (const finding of findings) {
    const location = finding.location;
    if (!location?.file) continue;
    const line = Math.max(0, (location.range?.[0] ?? 1) - 1);
    const message = finding.recommendation
      ? `${finding.message}\n${finding.recommendation}`
      : finding.message;
    // The same finding can come from several analyses of one node.
    const key = `${location.file}\u0000${line}\u0000${finding.code}\u0000${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const spec: DiagnosticSpec = {
      line,
      severity: SEVERITY[finding.level] ?? "information",
      code: finding.code,
      message,
      source: DIAGNOSTIC_SOURCE,
      ...(finding.nodeId ? { nodeId: finding.nodeId } : {}),
    };
    const list = byFile.get(location.file);
    if (list) list.push(spec);
    else byFile.set(location.file, [spec]);
  }
  for (const list of byFile.values()) {
    list.sort((a, b) => a.line - b.line || RANK[a.severity] - RANK[b.severity]);
  }
  return byFile;
}
