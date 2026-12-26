import type { RunFacts } from "@daedalyze/adapter-kit";

/** For the preview of a new hook or server that Cursor starts too; documentation of December 2026. */
export const runs: RunFacts = {
  hookTools: () => ["Shell", "Read", "Write", "Grep", "Delete", "Task"],
  rights: {
    hook: "Cursor runs hooks of a project without asking, with all rights of your account.",
    program:
      "Its documentation names no sandbox for servers, so count on all rights of your account.",
    address: "What its tools are called with is sent to this address.",
  },
};
