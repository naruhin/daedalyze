# Changelog

## 0.6.3 (2027-01-02)

- Tokens are counted about 35 times as fast, with the same numbers. A long line of `─`, or Chinese text without punctuation, no longer holds it up for
  seconds, and a file with `<|endoftext|>` in it no longer ends in an error.
- **Configure custom harness** marks a collection of skills or plugins as offered to others (`offered: true`), so that its skills are no longer reported as
  never pointed at.
- Symlinks that git wrote as text files, as on Windows, are named once with the remedy, in place of findings about each component.
- Fewer false findings: an OpenCode plugin for both versions, a description in Chinese or Japanese, and a skill that only points at its copy for another tool.

## 0.6.2 (2027-01-01)

- **Live** shows the running sessions as a map too: **Map** next to **List**. You see which one works, which one waits for your permission or answer, and which one
  was left an hour ago. Around each stand the tools, MCP servers, skills and subagents it has called, larger with more calls.
- The weather on Live says how full the context is, in the looks Blocks, Isles and Night city: it gets dark while the context fills up, and a storm comes when a
  compaction is close. In Blocks a machine whose last call failed smokes red until you open it or a later call succeeds.
- Two new looks on Live: **Night city**, where trams ride between lit houses while a call runs, and **Santa** for the holidays, with a sound.
- Live needs much less memory to open a long session.

## 0.6.1 (2026-12-29)

- A harness of your own may keep its files under any extension, such as `mcp/servers/*.conf`: `format` in `.daedalyze/config.yaml` says how to read them, and
  `entries: false` that each file is one MCP server or hook.
- **Configure custom harness**, on the start screen and under **New**, takes the place of **Own directory**. It takes several directories, such as `core/` and
  `mcp/`, also finds MCP servers, hooks and agents in data files, and lets you change what a part is, or leave it out, before the config is written.
- A tool that was used in the repository without files of its own there, such as OpenCode with only `AGENTS.md`, is named with the number of its sessions.
  `usedBy: [opencode]` in `.daedalyze/config.yaml` counts it in, and so do your personal settings when OpenCode is set up there.

## 0.6.0 (2026-12-29)

- A scenario can check the result with a command: the grader `script` runs your tests, compiler or linter on a copy of what the agent left, in a container
  without network and keys. **Tests** runs such scenarios too.
- Before anything is paid for, **Tests** tries every command on the untouched code and on the solution of its scenario, and shows what it found. A broken
  check stops the start.
- The duration of a run is that of the agent alone, without copying the repository and the judge, so it is a little shorter than before.
- The sandbox image is built once more.
- Fixed: Live stuttered on displays faster than 60 Hz while a call ran for long, and its look Classic drew only about 20 frames a second. The looks Space
  and OIIA open without the pause of half a second.
- Fixed: on macOS and Linux, the copy of a run stayed in the temporary directory when it held directories without the right to write.

## 0.5.2 (2026-12-28)

- Fixed: after a scenario run from **Tests**, links that the agent left were followed. On Linux a link to a file of your machine could bring its text into a grader and,
  with `judge`, to the model. Only files that lie in the copy of the repository are read now, and `changed_files` shows where a link leads.
- Fixed: a scenario run on Codex wrote through a link. Where `.codex` or `.codex/config.toml` of the repository is a link to a file elsewhere, such as your
  dotfiles, its `mcp_servers` were deleted from that file.
- Fixed: a named pipe left by the agent made a scenario run wait for ever.
- Fixed: on Windows, copies of the repository in which an agent had made a link to a directory stayed in the temporary directory.

## 0.5.1 (2026-12-28)

- **Structure** stays readable with hundreds of components. A group of more than 12 opens as a list in columns, with the names beside the nodes, and lines go
  around it.
- A group opens in its place: only what it grows over moves aside, and closing it brings the nodes and the view back. The view no longer jumps; it moves
  only to show what you opened or picked. Dragging a node moves only what it lies on.
- Many links into one list are one line until you point at their end, and three or more links between two open groups run together. What loads at
  start and what a file only refers to look different, and lines stand out better in every theme.
- Tags at the edge name the ends of links that are off the screen; a click goes there.
- The outline of Structure has a filter by name or path and works with the arrow keys. **Show in Structure** on the page of a component leads to its node,
  and the graph is as you left it when you come back from another page.
- Structure zooms with buttons, the keys `+`, `−` and `0`, and two fingers. In a narrow window the details lie over the graph, and **Add** folds.
- The table of Structure has the filter too, sorts by its columns and shows 100 rows at a time.
- The details of the main agent, or of a component from outside the repository, say why it has no arrow to hand work on.
- Orange, green and yellow of the light theme are darker on all screens, so they are easier to read.
- When the project has no setup but directories in it do, the start screen names them. Before, it said only that there was none.
- Plugins that a repository offers to others are counted, and a note says that they are not analysed.
- Fixed: warnings about the same or a short description named copies of a skill that are not loaded.

## 0.5.0 (2026-12-28)

- OpenCode: its instructions, skills, agents, commands, MCP servers and plugins are shown, for version 2 or, with `versions: { opencode: 1 }` in
  `.daedalyze/config.yaml`, for version 1.
  They can be created, edited and carried over to and from other tools, except hooks, which are code of a plugin there. Its past sessions can be imported, and **Live** follows a running one.
- Components can be created, changed, deleted and copied for Cursor too, in `.cursor/`. It follows the documentation; no running Cursor has read the
  result.
- **Structure** creates by dragging: a shelf with agent, skill, command, instruction, hook and MCP server beside the graph, and an arrow from a skill or an
  agent to an agent hands work on. A node stays where you put it, and **Save layout** keeps the places for your team.
- Components can be deleted: **Delete…** in the details, the Delete key, or the bin in the graph. The dialog says first how often it was used and whether
  git can bring it back.
- The Vendors screen carries over hooks and MCP servers too; OpenCode takes only the servers.
- The form for a new component has two steps, and its files come in seconds. **+** is called **New** now. Dialogs ask before they drop what you typed.
- The token limit is set from a form on Context, and big harnesses stay readable on Context, the Usage map and Vendors.
- **Live**: the looks are one menu, and sessions that wait for you come first.
- The Tests screen says when the cost of a run is not known, instead of $0.00.
- With your personal files counted, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `COPILOT_HOME` are followed.
- A harness of your own, such as `.ai/`, can be added from the panel: **Add it…** where it is named, or **New**, **Own directory** for any
  directory. You see the change of `.daedalyze/config.yaml` before it is written, and the panel refreshes when these files change.
- The Fix queue says how a fix is applied: **Fix…** shows the change, **Apply** writes it. Findings without a fix have **Open file** and
  **Copy for agent**.
- Fixed: `{env:NAME}` in an MCP server of OpenCode is a reference and no longer reported as a secret.
- Fixed: on Context the kind of a component lay over its name.
- The extension starts in a repository that has only `.ai/`, `.agents/` or `.daedalyze/config.yaml`.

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
