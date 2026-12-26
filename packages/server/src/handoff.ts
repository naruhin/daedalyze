import { type IRPatchOp, readOnce } from "@daedalyze/adapter-kit";
import { handOffsIn, nodeText, SourceReader, withHandOff, withoutHandOff } from "@daedalyze/engine";
import type { AgentNode, IRNode } from "@daedalyze/ir";
import { realFilesOf, refusalsOf, withPatch } from "./edit.ts";
import { ADAPTERS, type Harness, type HarnessOptions, loadHarness } from "./host.ts";
import type {
  AskedLink,
  CreateNote,
  CreateRefusal,
  HandOffHold,
  HandOffParams,
  HandOffPlan,
} from "./protocol.ts";

/**
 * Who hands work to whom. A vendor at most decides whether a component may have
 * agents started at all; whom, when and in which order stands in its text. So a
 * link is a step in that text (`handoff.ts` of the engine), and it always says
 * what holds it.
 */

/** Components with a text that can ask for an agent. */
const ASKING = new Set<IRNode["kind"]>(["instruction", "skill", "command", "agent"]);
/** Those a step can be written into: an instruction is in every session, a workflow is not. */
const CHANGED = new Set<IRNode["kind"]>(["skill", "command", "agent"]);

const isAgent = (n: IRNode): n is AgentNode => n.kind === "agent";
const isOwn = (n: IRNode): boolean => n.layer === "project" || n.layer === "local";

/** The agent a vendor starts by a name. */
const agentOf = (nodes: readonly IRNode[], vendor: string, name: string): AgentNode | undefined =>
  nodes.filter(isAgent).find((n) => n.vendor === vendor && n.name === name && n.load !== "never");

function holdOf(from: IRNode, to: AgentNode): HandOffHold & { tools?: string[] } {
  const adapter = ADAPTERS.find((a) => a.id === from.vendor);
  const says = adapter?.handsOn?.(from, to) ?? {
    can: "unknown" as const,
    reason: "it is not known here whether it may start agents",
  };
  return { vendor: from.vendor, ...says };
}

export interface AskedHandOff {
  from: IRNode;
  to: AgentNode;
  asked: AskedLink;
}

/** The agents that the texts of a harness ask to start. */
export async function handOffsOf(harness: Harness): Promise<AskedHandOff[]> {
  const reader = new SourceReader(harness.repo);
  const agents = new Map<string, Map<string, AgentNode>>();
  for (const n of harness.ir.nodes) {
    if (!isAgent(n) || n.load === "never") continue;
    const names = agents.get(n.vendor) ?? new Map<string, AgentNode>();
    agents.set(n.vendor, names);
    if (!names.has(n.name)) names.set(n.name, n);
  }
  const found: AskedHandOff[] = [];
  for (const from of harness.ir.nodes) {
    const names = agents.get(from.vendor);
    if (!names || !ASKING.has(from.kind) || from.load === "never") continue;
    const text = await nodeText(from, "full", reader);
    if (!text) continue;
    const others = [...names.keys()].filter((name) => from.kind !== "agent" || name !== from.name);
    const handOffs = handOffsIn(text, others);
    if (handOffs.length === 0) continue;
    const file = (await reader.read(from.source.file))?.split("\n") ?? [];
    for (const { agent, line, quote, step } of handOffs) {
      const to = names.get(agent);
      if (!to) continue;
      const { can, reason } = holdOf(from, to);
      const at = lineIn(file, text.split("\n")[line] ?? "", line);
      const asked = { file: from.source.file, line: at, quote, ...(step ? { step } : {}) };
      found.push({ from, to, asked: { ...asked, can, reason } });
    }
  }
  return found;
}

/** Where a line of a text is in its file, from 1: there is metadata before it, or a quote around it. */
function lineIn(file: readonly string[], wanted: string, atLeast: number): number {
  const words = wanted.trim();
  const at = file.findIndex((line, i) => i >= atLeast && line.includes(words));
  return Math.max(0, at) + 1;
}

/** Whether `from` gets work from `to` already, over however many agents. */
function comesBack(asked: readonly AskedHandOff[], from: AgentNode, to: AgentNode): boolean {
  const seen = new Set<string>();
  const open = [to.id];
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    if (id === from.id) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const a of asked) if (a.from.id === id) open.push(a.to.id);
  }
  return false;
}

/** Works out how a hand-off is added, changed or taken away. Reads files, writes none. */
export const handOffPlan = (options: HarnessOptions, params: HandOffParams): Promise<HandOffPlan> =>
  readOnce(() => plan(options, params));

async function plan(options: HarnessOptions, params: HandOffParams): Promise<HandOffPlan> {
  const harness = await loadHarness(options);
  const { nodes } = harness.ir;
  const { to: name, remove, task, before } = params;
  const refuse = (reason: string): HandOffPlan => ({ refused: [{ reason }] });

  const source = nodes.find((n) => n.id === params.from);
  if (!source) return refuse(`no component ${params.from} in the harness`);
  if (!CHANGED.has(source.kind))
    return refuse(`work is handed on by a skill, a command or an agent, not by a ${source.kind}`);
  if (!isOwn(source))
    return refuse(`${source.name} is in the ${source.layer} layer, which is not changed from here`);
  if (source.kind === "agent" && source.name === name)
    return refuse(`${name} cannot hand work to itself`);

  const same = nodes.filter((n) => n.kind === source.kind && n.name === source.name && isOwn(n));
  const sources = new Map<string, IRNode>();
  for (const n of [source, ...same]) if (!sources.has(n.vendor)) sources.set(n.vendor, n);
  const asked = await handOffsOf(harness);
  const linked = (from: IRNode) => asked.find((a) => a.from.id === from.id && a.to.name === name);

  const refused: CreateRefusal[] = [];
  const notes: CreateNote[] = [];
  const wanted: IRNode[] = [];
  const named = [...new Set(params.vendors ?? [])];
  for (const vendor of named.length > 0 ? named : sources.keys()) {
    const from = sources.get(vendor);
    const missing = !from
      ? `has no ${source.kind} ${source.name}`
      : remove
        ? linked(from)
          ? undefined
          : `has no hand-off from ${source.name} to ${name}`
        : agentOf(nodes, vendor, name)
          ? undefined
          : `has no agent ${name}; create it first`;
    if (from && missing === undefined) wanted.push(from);
    else if (named.length > 0) refused.push({ vendor, reason: `it ${missing}` });
    else notes.push({ vendor, text: `${missing}, so nothing changes there` });
  }
  if (refused.length > 0) return { refused };
  if (wanted.length === 0)
    return {
      refused: notes.map(({ vendor, text }) => ({
        vendor,
        reason: `it ${text.replace(/, so nothing changes there$/, "")}`,
      })),
    };

  const reader = new SourceReader(harness.repo);
  const realFile = await realFilesOf(harness);
  const byFile = new Map<string, string>();
  const ops: IRPatchOp[] = [];
  for (const from of wanted) {
    const { vendor } = from;
    const file = realFile(from.source.file);
    const other = byFile.get(file);
    if (other !== undefined) {
      notes.push({ vendor, text: `reads the same file as ${other}` });
      continue;
    }
    byFile.set(file, vendor);
    const text = await nodeText(from, "full", reader);
    if (text === null) {
      refused.push({ vendor, reason: `${from.source.file} cannot be read` });
      continue;
    }
    const mine: IRPatchOp[] = [];
    if (remove) {
      const link = linked(from) as AskedHandOff;
      if (!link.asked.step) {
        refused.push({
          vendor,
          reason: `${link.asked.file}:${link.asked.line} was written by hand (“${link.asked.quote}”), so change the text there`,
        });
        continue;
      }
      const after = withoutHandOff(text, name);
      if (typeof after !== "string") refused.push({ vendor, reason: after.cannot });
      else mine.push({ op: "setText", id: from.id, text: after });
    } else {
      const to = agentOf(nodes, vendor, name) as AgentNode;
      const link = linked(from);
      if (link && !link.asked.step)
        notes.push({
          vendor,
          text: `asks for it already in ${link.asked.file}:${link.asked.line} (“${link.asked.quote}”), so it would stand there twice`,
        });
      if (isAgent(from) && comesBack(asked, from, to)) {
        refused.push({
          vendor,
          reason: `${name} hands work to ${from.name} already, so they would start each other without end`,
        });
        continue;
      }
      const hold = holdOf(from, to);
      if (hold.can === "no" && !hold.tools) {
        refused.push({ vendor, reason: `it would have no effect: ${hold.reason}` });
        continue;
      }
      const after = withHandOff(text, {
        agent: name,
        ...(task === undefined ? {} : { task }),
        ...(before === undefined ? {} : { before }),
      });
      if (typeof after !== "string") {
        refused.push({ vendor, reason: after.cannot });
        continue;
      }
      if (after !== text) mine.push({ op: "setText", id: from.id, text: after });
      if (hold.tools) {
        mine.push({ op: "setField", id: from.id, field: "tools", value: hold.tools });
        const more = hold.tools.filter((tool) => !(from as AgentNode).tools?.includes(tool));
        notes.push({
          vendor,
          text: `lets ${from.name} start agents only with the tool ${more.join(", ")}, which it gets. An agent it starts can do what ${from.name} itself may not, such as change files`,
        });
      }
    }
    for (const { reason } of mine.length > 0 ? await refusalsOf(harness, { ops: mine }) : [])
      refused.push({ vendor, reason });
    ops.push(...mine);
  }
  if (refused.length > 0) return { refused };

  const holds: HandOffHold[] = [];
  if (!remove) {
    const seen = await withPatch(harness, options, { ops }, async (after) => {
      for (const { id, vendor } of wanted) {
        const from = after.ir.nodes.find((n) => n.id === id);
        const to = agentOf(after.ir.nodes, vendor, name);
        if (!from || !to) continue;
        const { can, reason } = holdOf(from, to);
        holds.push({ vendor, can, reason });
      }
    });
    if ("refused" in seen) return { refused: seen.refused.map(({ reason }) => ({ reason })) };
  }
  return { patch: { ops }, vendors: wanted.map((n) => n.vendor), holds, notes };
}
