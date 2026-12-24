# Who points at a custom harness (I10, wrong advice and double counting)

- `dead/unreferenced-instructed` advised to delete files the model does get. Now these count as pointing at a component
  of a custom source: a file printed by a `SessionStart` or `UserPromptSubmit` hook, an exact path in plain text, a
  directory such as `.ai/agents/`, and the text of agents, skills and commands, not only of instructions.
- Hook commands are read, never run. If one runs a script, the finding is a note: the output is not known.
- `foldShared` in `adapter-kit`: a file that a source describes and a vendor has in its own layout is one component, the
  vendor's. It takes over links and unresolved names; `sources/shared-files` tells about it. Files that are only imported
  with `@` stay in the source, where the team keeps them.
- `shellReadPaths` moved from the Codex adapter to `adapter-kit` and is used for Bash calls of Claude Code. It now knows
  `cd`, redirects, heredocs and the script of `sed`, which were taken for files before. `traceVersion`: Claude Code 6,
  Codex 4. Graders do not take such a read for the opening of a file that brings in path-scoped rules.
- `sources/undeclared-directory` looks three levels deep, without directories of tests and samples.
- Left for the next steps: which vendors use a source (budget, coverage of components never opened), `~/.ai`, an example
  config per layout.
