# Changelog

## Unreleased

- Sessions have names made of their files, tools and times: "Edits in packages/ui · 3 subagents · 42 min".
- Sessions can be renamed and pinned, on the session page, in Live, or with `F2` and `P` in the list.
- Hints of the Live screen, such as files read again or repeated failures, are on the session page too. `hints` in
  `.daedalyze/config.yaml` sets their thresholds.
- Fixed: a reload no longer resets the zoom and the position of the graph on Structure.

## 0.1.3 (2026-12-24)

- Fixed: Node.js 22.13 and 22.14 were accepted although the analysis server does not start on them. 22.15 or
  newer is needed.

## 0.1.2 (2026-12-24)

- **What matters now** at the top of Context: up to five statements about the whole harness, each with one
  button to the place to act.
- **Fix** in the Fix queue: shows the change of the files and writes it once you confirm. For components
  never used, rules written twice, missing descriptions and misspelt references of custom sources.
- Live: a running Claude Code session on the graph of its harness, with every call and its tokens.
- Live: past sessions can be replayed on the same graph, with pause, rewind and speed.
- Live: **Notify me** shows a message when a running session waits for you, needs a permission or
  ended in the middle of its work, while the panel is open.
- Live: hints about files read again, calls that keep failing and results that fill the context.
- More of the harness is read: files imported with `@path`, linked skills and rules, `AGENTS.md` in Claude Code
  repositories without a `CLAUDE.md`.
- The extension is on Open VSX, for Cursor, Windsurf and VSCodium.
- Fixed: findings hidden in the Fix queue came back after the next import of sessions.
- Fixed: agents started by a Claude Code workflow were missing from imported sessions.
- Fixed: the Components view could show components again after the analysis server had failed.

## 0.1.1 (2026-12-23)

First public preview.

- Context of every agent at session start, with token counts, usage in past sessions and dead
  weight.
- Fix queue ranked by token cost, component pages, sessions with a context chart, vendors side
  by side, usage map, command palette.
- Structure: the whole harness as a graph of agents, skills, instructions, hooks and MCP servers.
- Components view, findings in the Problems panel, refresh on changes of harness files.
- Import of local Claude Code and Codex session logs (sizes and digests only).
- Themes: follow the editor (default), light, dark, Daedalyze.
