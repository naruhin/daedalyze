import type { HarnessAdapter } from "@daedalyze/adapter-kit";

/**
 * Subagents documentation, December 2026: Codex starts agents when the user, an
 * instruction or a skill asks for it, and has no list of who may start whom.
 * Nesting is not documented any more, but 0.166 still has `agents.max_depth`
 * and the answer "Agent depth limit reached. Solve the task yourself."
 */
export const handsOn: NonNullable<HarnessAdapter["handsOn"]> = (from) =>
  from.kind === "agent"
    ? {
        can: "unknown",
        reason:
          "Codex stops agents that start agents at a depth limit (agents.max_depth), which may be reached at once",
      }
    : { can: "yes", reason: "the main agent may start any agent" };
