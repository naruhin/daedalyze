# D2: `dz init` and blueprints

- `dz init [path] --vendor <id>` (`packages/cli/src/init.ts`, `initPlan` in `packages/server/src/init.ts`): the smallest harness. Of several
  orders of the vendors the one with the fewest files is taken; `AGENTS.md` alone does for all three.
- `--blueprint chain`: the skill `feature-chain` with the agents `chain-planner`, `chain-builder` and `chain-reviewer`. `--blueprint evaluator`: the
  skill `refine-loop` with `refine-worker` and `refine-checker`, at most three rounds. Texts and scenarios are in `packages/server/src/blueprints.ts`.
- Scenarios are written with the same preview and the same id (`Change` in `edit.ts`). They cannot be given over JSON-RPC.
- Contract: `readTools`, the tools that cannot change files. Codex has none: by its documentation a file of an agent cannot
  replace the sandbox of the session (`sandbox_mode` is ignored there), so the output names it as asked for by the text only.
- Decision: the orchestrator is a skill, not a command as `SPEC.md` said, since Codex has no commands in a repository.
- Decision: blueprints are a module, not a directory `blueprints/`: they are bundled into the CLI, the action and the shells.
- Decision: a blueprint makes no instruction file. A file with `TODO` lines would be loaded in every session.
- Decision: the names have a prefix (`chain-`, `refine-`), so that they do not meet a `reviewer` that is there already.
- Checked: tests; by hand in empty directories for Claude Code, Codex and Copilot CLI: no finding of `lint`, `drift` calls all of it the
  same, `dataset validate` without warnings, a second vendor added later.
- Checked with a real model: all four scenarios on Claude Code in the Docker sandbox, one run each, score 1.00, $0.28 together.
- Left: no real run on Codex or Copilot CLI. One run each says that the way works, not how reliably. Not in the web UI yet.
