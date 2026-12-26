# Changelog

## 0.4.1 (2026-12-26)

- Nothing new in the extension: this version changes the GitHub Action and the command line.

## 0.4.0 (2026-12-26)

- **New component**, the **+** at the top of the panel: a form that creates a skill, an agent, a command or an instruction for the
  vendors of the repository. It shows the files and writes them once you confirm.
- **Hook** and **MCP server** in the same form. It shows what will run, when and with which rights before the files, and writes no secrets.
- **Workflow** in the same form: agents that plan, build and review a change, or do a task and check it.
- **Structure** builds workflows: **Add skill**, **Add agent**, and **Hand work to…** in the details of a component. It shows which links
  only a text asks for, and whether the vendor allows them.
- The Vendors screen carries a component over to another vendor: **Copy to Codex** where it is missing, an arrow each way where two
  differ. It names what is lost on the way before anything is written.
- The **Tests** screen runs scenarios in Docker: it shows the runs, the estimate and the cost limit first, then the progress, and can stop them.
  The key comes from the environment of the IDE.
- **Trends**, a new screen under Sessions: past sessions week by week, and before and after a commit that changed the harness.
- Cursor (Grok Build): its rules, skills, subagents, commands, hooks and MCP servers are shown, also those it takes from `.claude/` and `.codex/`.
  What is set in the app or by a team is not in files, and Context says so. Its sessions are not read.
- Fixed: the panel did not refresh after a change of the files of Copilot CLI in `.github/`.
- Fixed: an agent with the same instructions in Claude Code and Codex always counted as diverged.
- Context and the page of a component show the share of each item in the tokens at start, and its place by size.
- Live has a new look, Bunker, with a sound of its own.
- Fixed: failures and denied calls were hardly readable on the dark looks of Live in a light theme.
- Fixed: scenarios that the newest batch did not get to were shown as not run, although an older batch had their result.

## 0.3.0 (2026-12-26)

- The Tests screen says for a component that was taken out whether the difference is more than chance, how often it was used, and
  which cases carry the result.
- **Notify me** on the Live screen has a switch for each event, and a new one: the open session is close to a compaction.
- The room before a compaction says how many compactions it is based on, and needs three of them.
- New sessions can be imported in the background when a folder opens. It is off until you agree, with the command **Turn On Import of New Sessions on Opening** or
  after an import by hand, and holds for that folder only.
- A harness file saved while the harness was being read could bring two notes of one change, the first with the old
  number of tokens.

## 0.2.0 (2026-12-25)

- A walkthrough, **Get Started with Daedalyze**: also under **Daedalyze: Getting Started**.
- The empty Components view says what to do without a folder, a harness or Node.js, with a button for it.
- First steps: the first screen shows one fact about the repository and one button, and says what stands out once the
  sessions are in. After that a line on Context names the next step, until nothing is left or you hide it.
- A help menu (`?`) with a glossary and the keys. Words such as dead weight or drift explain themselves on a click.
- Four groups in the navigation instead of eight screens: Context, Structure, Sessions, Tests. Addresses and
  `Alt+1`…`Alt+8` stay. A dot at Sessions says that one is running.
- The numbers say when your personal files (`~/.claude`, `~/.codex`) are not counted, with a link to the setting.
- In a repository without a harness the UI says where it looked and gives a small file to start with.
- Fewer false alarms in the Fix queue: a rule is a duplicate only between files that load together, a skill of yours
  that is not in the repository is a note while your personal files are not read, and notes are folded and not counted.
- Sessions have names made of their files, tools and times: "Edits in packages/ui · 3 subagents · 42 min".
- Sessions can be renamed and pinned, on the session page, in Live, or with `F2` and `P` in the list.
- Hints of the Live screen, such as files read again or repeated failures, are on the session page too. `hints` in
  `.daedalyze/config.yaml` sets their thresholds.
- Fixed: a reload no longer resets the zoom and the position of the graph on Structure.
- New security findings in the Fix queue: MCP servers started without an exact version or reached over plain HTTP, hooks
  whose script is missing, and settings that let the agent run any command.
- Live has 14 looks for its graph, from Classic to Blocks, Concert and a spinning cat. In all of them only what works now
  moves. Three of them have a sound, with a button to switch it off.
- Live shows as much as you want: Everything, In use, Used a lot or Main only. It names what needs you: a session that
  waits, a call that runs far longer than usual, calls that keep failing. A click flies there.
- Live follows running sessions of Codex too, with their subagents. What Codex does not
  tell is named: when it waits for a permission or an answer, and when hooks run.
- Fixed: subagents of Codex were missing in imported sessions. The sessions are imported again by themselves, so
  numbers of sessions with subagents change.
- Fixed: hooks of Codex counted as never run, although Codex does not log their runs. They are now "not observable".
- Context shows the files of a custom harness that the agent reads only by following a link, with their size. What a hook
  prints when a session starts is counted at start.
- With the setting for personal files on, a custom harness in the home directory (`root: ~/.ai` in the config) is read too.
- GitHub Copilot CLI: its instructions, skills, agents, hooks and MCP servers are read as the CLI loads them, wherever the
  repository has files for it (`.github/copilot-instructions.md`, `.github/skills`, ...). With the user layer come
  `~/.copilot`, installed plugins and the policy files of an organization.
- Past sessions of Copilot CLI are imported too, and coverage tells which components they used.
- Live follows running sessions of Copilot CLI too, with their subagents and hooks, and says when one waits for a permission
  or an answer.
- Components of Copilot CLI can be edited, created and removed.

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
