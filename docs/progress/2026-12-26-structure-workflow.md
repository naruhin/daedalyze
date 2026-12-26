# Workflows on the Structure screen (D4)

- On Structure: **Add skill**, **Add agent**, **Hand work to…**, **Change…**, **Take away…**. In the terminal: `dz handoff`.
- A hand-off is a numbered step in the text of a skill, command or agent (`packages/engine/src/handoff.ts`). `structure/get` has a new
  link type `asks`, also for texts written by hand; those are shown with file and line, and not changed.
- `HarnessAdapter.handsOn` says whether the vendor allows it. The task expected a list of who may start whom. After the documentation
  of December 2026 there is none that holds for every session, so every such link says that it is only asked for.
- Codex, an agent that starts an agent: `unknown`. The reference of `config.toml` has no key for the depth any more, but 0.166 contains
  `max_depth` and the answer "Agent depth limit reached. Solve the task yourself."
- The IR has the same shape as before: `asks` is made by the server, not by the adapters.
- Checked: a chain of three agents for Claude Code and Codex, built in headless Chrome from two instruction files with the buttons alone;
  `dz lint` finds nothing in it. The screen also in Opera GX and 420 px wide. Not checked: the chain in a real session, and Copilot CLI.
- Left for later: dragging, hooks and MCP servers as nodes, a saved layout.
