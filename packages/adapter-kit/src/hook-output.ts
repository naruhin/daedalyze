import type { HookNode, IRNode } from "@daedalyze/ir";
import { type PlainOutput, plainOutput } from "./shell.ts";

/** Events where what a hook prints becomes context of the model. */
const PRINTS_CONTEXT: ReadonlySet<HookNode["event"]> = new Set(["session-start", "prompt-submit"]);

/**
 * What a hook adds to the context by printing it; undefined when it adds nothing
 * that way. An adapter sets `ext.plainOutput: "ignored"` where the vendor takes
 * only a format of its own: then the text of files does not count, but a script
 * may still print that format.
 */
export function hookOutput(node: IRNode): PlainOutput | undefined {
  if (node.kind !== "hook" || !PRINTS_CONTEXT.has(node.event)) return undefined;
  if (node.handler.type !== "command") return { files: [], known: false, whole: false };
  const output = plainOutput(node.handler.command);
  if (node.ext?.plainOutput !== "ignored") return output;
  return output.known ? undefined : { files: [], known: false, whole: false };
}
