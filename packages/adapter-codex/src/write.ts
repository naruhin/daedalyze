import {
  eventMapPath,
  type HarnessAdapter,
  type Removal,
  readText,
  removalEdits,
} from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";
import { parse as parseJsonc } from "jsonc-parser";

/**
 * What taking a component out of a Codex harness means in its files. Only
 * removal exists so far, for ablation. TOML is not rewritten: components
 * defined in `config.toml` cannot be removed yet.
 */
async function removal(node: IRNode, root: string): Promise<Removal | { cannot: string }> {
  const inToml = node.source.file.endsWith("config.toml");
  switch (node.kind) {
    case "instruction":
      return "file";
    case "rule":
      return "lines";
    case "skill":
      return node.source.file.endsWith("/SKILL.md")
        ? "dir"
        : { cannot: "its SKILL.md is not in a directory of its own" };
    case "agent":
      return inToml ? { cannot: "agents in config.toml cannot be removed yet" } : "file";
    case "hook": {
      if (!node.source.file.endsWith(".json"))
        return { cannot: "hooks in config.toml cannot be removed yet" };
      const path = eventMapPath(node);
      if (!path) return { cannot: "its place in hooks.json is not known" };
      // hooks.json holds the event map either bare or under `hooks`.
      const data = parseJsonc((await readText(root, node.source.file)) ?? "{}") as unknown;
      const wrapped =
        typeof data === "object" &&
        data !== null &&
        typeof (data as Record<string, unknown>).hooks === "object";
      return { json: wrapped ? ["hooks", ...path] : path };
    }
    default:
      return { cannot: `removing a ${node.kind} is not supported yet` };
  }
}

export const write: NonNullable<HarnessAdapter["write"]> = (ir, patch, repo) =>
  removalEdits(ir, patch, repo, (node) => removal(node, repo.root));
