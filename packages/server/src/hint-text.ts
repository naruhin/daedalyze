/** What a hint says: what happened, and what can be done about it. Pure. */
import type { Hint } from "./hints.ts";
import type { Call, LiveModel } from "./live-model.ts";
import { repoPath, shortPath, shortTokens, toolShort } from "./words.ts";

/** What a call is: its tool, and the component it goes to when that says more. */
export function callText(model: LiveModel, call: Call, root: string | undefined): [string, string] {
  const target = model.nodes.get(call.target);
  const path = call.path ? repoPath(call.path, root) : "";
  if (path) return [call.tool, path];
  if (target && target.kind !== "tool" && target.kind !== "mcpServer") {
    return [call.tool, target.label];
  }
  return [toolShort(call.tool), ""];
}

/** A hint as what happened and what can be done about it. */
export function hintText(model: LiveModel, h: Hint, root: string | undefined): [string, string] {
  const [tool, what] = h.call ? callText(model, h.call, root) : ["", ""];
  const call = [tool, shortPath(what, 40)].filter(Boolean).join(" ");
  const node = h.node ? (model.nodes.get(h.node)?.label ?? "") : "";
  const tokens = `${h.call?.measured ? "" : "≈"}${shortTokens(h.tokens)}`;
  switch (h.kind) {
    case "reread":
      return [
        `${call}: the same part ${h.count} times`,
        `The result was the same size each time. The repeats put ≈${shortTokens(h.tokens)} tokens into the context, which already had it.`,
      ];
    case "same-failure":
      return [
        `${call} failed ${h.count} times with the same input`,
        "If there is a right way to call it here, a line in the instructions saves the tries.",
      ];
    case "stuck":
      return [
        `Nothing worked for ${h.count} replies in a row`,
        `The last call was ${call}. Every try stays in the context; a word from you may be cheaper.`,
      ];
    case "heavy":
      return [
        `${call} took ${Math.round((h.share ?? 0) * 100)}% of the context`,
        `${tokens} tokens in one result, sent again with every request. ${
          h.agent === model.mainKey
            ? "A part of it, or a subagent that reads it, costs less."
            : "A part of it may have been enough."
        }`,
      ];
    case "denied":
      return [
        `${node || tool} was denied ${h.count} times`,
        "Allow it in the settings, or say in the instructions what to use instead.",
      ];
    case "hook-blocks":
      return [
        `Hook ${node} blocked ${h.count} of ${h.of} runs`,
        "Every block costs a reply. State the rule in the instructions, so that the agent knows it up front.",
      ];
    case "refilled":
      return [
        `Context full again ${h.count} replies after a compaction`,
        "Look at what came in since, the largest first.",
      ];
  }
}
