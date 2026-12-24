import type { HookNode, IRNode } from "@daedalyze/ir";
import { type PlainOutput, plainOutput } from "./shell.ts";

/** Events where what a hook prints becomes context of the model. */
const PRINTS_CONTEXT: ReadonlySet<HookNode["event"]> = new Set(["session-start", "prompt-submit"]);

/** What a hook adds to the context by printing it; undefined when it adds nothing that way. */
export function hookOutput(node: IRNode): PlainOutput | undefined {
  if (node.kind !== "hook" || !PRINTS_CONTEXT.has(node.event)) return undefined;
  if (node.handler.type !== "command") return { files: [], known: false, whole: false };
  return plainOutput(node.handler.command);
}
