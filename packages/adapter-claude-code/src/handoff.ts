import { asStringList, type HarnessAdapter } from "@daedalyze/adapter-kit";

/** `Task` is the name of the tool in versions before 2.1.63, and still read. */
const AGENT_TOOL = /(?:^|,)\s*(?:Agent|Task)(?:\(([^)]*)\))?\s*(?=,|$)/g;

/**
 * Sub-agents documentation, December 2026: an agent starts others only with the
 * tool `Agent`. Names in brackets count only for an agent that leads the
 * session (`claude --agent`); in a subagent they are ignored. Subagents nest
 * three layers deep by default. `permissions.deny` can forbid one agent, which
 * no component shows.
 */
export const handsOn: NonNullable<HarnessAdapter["handsOn"]> = (from, to) => {
  const { context, disallowedTools } = from.raw as Record<string, unknown>;
  if (from.kind !== "agent")
    return context === "fork"
      ? {
          can: "unknown",
          reason: "it runs in an agent of its own (context: fork), whose tools decide",
        }
      : { can: "yes", reason: "the main agent may start any agent" };
  if ((asStringList(disallowedTools) ?? []).some((tool) => /^(?:Agent|Task)$/.test(tool)))
    return { can: "no", reason: "its disallowedTools forbid it to start agents" };
  const { tools } = from;
  const deep = "agents start agents up to three layers deep";
  if (!tools || tools.includes("*")) return { can: "yes", reason: `it has every tool; ${deep}` };
  // `Agent(a, b)` in a list written with commas was cut in two.
  const entries = [...tools.join(", ").matchAll(AGENT_TOOL)].map((m) => m[1]);
  if (entries.length === 0)
    return {
      can: "no",
      reason: "its list of tools has no Agent, so it cannot start one",
      tools: [...tools, "Agent"],
    };
  const names = entries.flatMap((list) => list?.split(",").map((name) => name.trim()) ?? []);
  if (entries.includes(undefined) || names.includes(to.name))
    return { can: "yes", reason: `its list of tools has Agent; ${deep}` };
  return {
    can: "yes",
    reason: `its list of tools has Agent, but started with claude --agent it may only start ${names.join(", ")}`,
    tools: [...tools, `Agent(${to.name})`],
  };
};
