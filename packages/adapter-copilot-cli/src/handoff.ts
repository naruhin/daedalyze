import type { HarnessAdapter } from "@daedalyze/adapter-kit";
import { isListed, reachOf } from "./agents.ts";

/**
 * Custom agents documentation, December 2026: the tool `agent` lets an agent
 * start others, all or none. An agent with `disable-model-invocation` is started
 * by the user alone.
 */
export const handsOn: NonNullable<HarnessAdapter["handsOn"]> = (from, to) => {
  if (!isListed(to))
    return { can: "no", reason: `${to.name} is kept from the model, only the user can start it` };
  if (from.kind !== "agent") return { can: "yes", reason: "the main agent may start any agent" };
  return reachOf(from).agents
    ? { can: "yes", reason: from.tools ? "its list of tools has agent" : "it has every tool" }
    : {
        can: "no",
        reason: "its list of tools has no agent, so it cannot start one",
        tools: [...(from.tools ?? []), "agent"],
      };
};
