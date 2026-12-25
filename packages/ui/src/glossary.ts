/**
 * What the words of the UI mean: one sentence and one example each. The only
 * place with these texts; `Term` shows one in place, the glossary all of them.
 */
export interface GlossaryEntry {
  term: string;
  text: string;
  example: string;
}

export const GLOSSARY = {
  harness: {
    term: "Harness",
    text: "Everything in a repository that tells coding agents how to work: instruction files, rules, skills, subagents, commands, hooks and MCP servers.",
    example: "CLAUDE.md, .claude/skills/ and .mcp.json together are the harness of Claude Code.",
  },
  context: {
    term: "Context at session start",
    text: "The text an agent has read before your first prompt. It is paid for again in every session.",
    example: "CLAUDE.md in full, and the name and description of each skill.",
  },
  token: {
    term: "Token",
    text: "The unit models read and bill text in: about four letters of English.",
    example: "One screen of a CLAUDE.md file is roughly 500 tokens.",
  },
  "dead-weight": {
    term: "Dead weight",
    text: "Loaded at every session start, but never used in the imported sessions.",
    example: "A skill nobody has called in 20 sessions still costs its description each time.",
  },
  "load-mode": {
    term: "Load mode",
    text: "When a component enters the context: at every start, only with files of its path, when it is called, or never.",
    example:
      "A skill is listed by its description at the start; its full text loads when it is called.",
  },
  layer: {
    term: "Layer",
    text: "Whose setting it is: the project (shared in the repository), local (yours, in this repository), user (yours, everywhere) or managed (your organisation's).",
    example: ".claude/settings.json is project, ~/.claude/settings.json is user.",
  },
  origin: {
    term: "Origin of a number",
    text: "Where a number comes from: ◆ config is read from files, ● logs is seen in sessions, ▶ runs comes from test runs, ≈ est is counted here and not by the provider, Δ derived is worked out from others.",
    example: "Your items at session start are ≈ est: the provider may count a few percent more.",
  },
  drift: {
    term: "Drift",
    text: "The same component says different things for two vendors.",
    example: "CLAUDE.md asks for tests before a commit, AGENTS.md does not.",
  },
  ghost: {
    term: "Not in config",
    text: "The logs show it was used, but no file defines it now. It was renamed or removed since, or belongs to personal settings that are not counted.",
    example: "A skill from ~/.claude/skills, while only the project is read.",
  },
  limit: {
    term: "Token limit",
    text: "The size of the context at session start from which Daedalyze warns (warn) or fails a check in CI (fail).",
    example: "always_loaded_tokens: { warn: 2000, fail: 3000 } in .daedalyze/config.yaml.",
  },
  "what-if": {
    term: "What-if",
    text: "Items switched off on screen only, to see what a session start would save. No file changes.",
    example: "Switch off an MCP server and read the new total.",
  },
  compaction: {
    term: "Compaction",
    text: "The context was full, so the agent replaced its history with a summary. Details can get lost.",
    example: "After one, an agent may ask again for something you already told it.",
  },
  scenario: {
    term: "Scenario",
    text: "A prompt with the result you expect, run on purpose to test the harness.",
    example: "“Review this diff” should start the code-reviewer subagent.",
  },
  ablation: {
    term: "Ablation",
    text: "The same scenarios run with a component and without it. A difference that is more than chance shows whether it helps.",
    example:
      "The score falls from 1.00 to 0.40 without a skill in 3 scenarios of 5 runs: it helps.",
  },
} as const satisfies Record<string, GlossaryEntry>;

export type GlossaryId = keyof typeof GLOSSARY;

export const GLOSSARY_IDS = Object.keys(GLOSSARY) as GlossaryId[];
