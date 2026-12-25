# Copilot CLI: the files of a repository (I11, first part)

- New package `packages/adapter-copilot-cli`: `detect`, `parse`, `diagnose` and `resolveContext` for instructions, skills,
  commands, agents, hooks, MCP servers and the settings of the repository. No change of the IR.
- `scripts/copilot-context.ts` runs the real CLI (1.0.129) in a container without a network on small repositories. A stand-in
  answers for the model, so it needs no account, key or money. `test/reality` compares the adapter with the recording.
- The recording differs from the documentation in places: MCP files of one directory exclude each other, the place of a skill
  counts before its directory, patterns start from the root. `docs/ADAPTERS.md` lists them.
- Decision: Copilot reads CLAUDE.md, AGENTS.md and `.claude/`, so it would be in nearly every repository. As a full part it
  doubled the findings and made `dz optimize` refuse edits. `Detection.apart` keeps such a part next to the harness; it is
  named by `dz scan` and has a budget with `--vendor`.
- `adapter-kit`: `atImports` (moved from the Claude Code adapter), `ext.plainOutput: "ignored"` for hooks whose plain output is
  not context, and `.github/` with files for Copilot marks a harness root.
- Left: the user layer, plugins and policy, sessions, runs, editing, Live. Until then components of Copilot cannot be
  edited, and `dz optimize` proposes none of them, having no sessions to judge by. The new package has to be published once by hand
  (`docs/RELEASE.md`).
