import { isOutsideRepo } from "@daedalyze/adapter-kit";
import { LINT_RULES, type LintFinding, type LintLevel } from "./lint.ts";

const SARIF_LEVEL: Record<LintLevel, "error" | "warning" | "note"> = {
  error: "error",
  warn: "warning",
  info: "note",
};

/**
 * Findings as a SARIF 2.1.0 log, the format GitHub code scanning ingests.
 * Files of the user and managed layers are outside the repository and get no
 * physical location.
 */
export function toSarif(findings: readonly LintFinding[], toolVersion = "0.0.0"): object {
  const used = new Set(findings.map((finding) => finding.code));
  const rules = LINT_RULES.filter((rule) => used.has(rule.code));
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "daedalyze",
            version: toolVersion,
            rules: rules.map((rule) => ({
              id: rule.code,
              shortDescription: { text: rule.description },
              defaultConfiguration: { level: SARIF_LEVEL[rule.defaultLevel] },
              properties: { category: rule.category },
            })),
          },
        },
        results: findings.map((finding) => ({
          ruleId: finding.code,
          ruleIndex: rules.findIndex((rule) => rule.code === finding.code),
          level: SARIF_LEVEL[finding.level],
          message: { text: `${finding.message}. ${finding.recommendation}` },
          ...(isOutsideRepo(finding.source.file)
            ? {}
            : {
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri: finding.source.file },
                      region: {
                        startLine: finding.source.range[0],
                        endLine: finding.source.range[1],
                      },
                    },
                  },
                ],
              }),
          properties: {
            ...(finding.nodeId ? { nodeId: finding.nodeId } : {}),
            ...(finding.related ? { related: finding.related } : {}),
          },
        })),
      },
    ],
  };
}
