import {
  eventMapPath,
  type HarnessAdapter,
  type Removal,
  removalEdits,
} from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";

/**
 * What taking a component out of a Claude Code harness means in its files.
 * Only removal exists so far, for ablation.
 */
function removal(node: IRNode): Removal | { cannot: string } {
  switch (node.kind) {
    case "instruction":
    case "agent":
    case "command":
      return "file";
    case "rule":
      return "lines";
    case "skill":
      // A skill is its directory: SKILL.md and the files next to it.
      return node.source.file.endsWith("/SKILL.md")
        ? "dir"
        : { cannot: "its SKILL.md is not in a directory of its own" };
    case "hook": {
      const path = node.source.file.endsWith(".json") ? eventMapPath(node) : null;
      return path
        ? { json: ["hooks", ...path] }
        : { cannot: "its place in the settings file is not known" };
    }
    default:
      return { cannot: `removing a ${node.kind} is not supported yet` };
  }
}

export const write: NonNullable<HarnessAdapter["write"]> = (ir, patch, repo) =>
  removalEdits(ir, patch, repo, removal);
