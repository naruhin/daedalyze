# Changelog

One version covers the npm packages `@daedalyze/*`, the IDE shells and the GitHub Action. The shells keep
their own notes: [VS Code](shells/vscode/CHANGELOG.md), [JetBrains](shells/jetbrains/CHANGELOG.md).

## 0.6.4 (unreleased)

- `dz optimize` says how many sessions are still missing before it can propose a removal, in place of "Nothing to propose".
- `dz` alone says that skills in your home directory count with `--user` when the repository has none of its own.
- The README is a short page for a first visit. What it held besides is in [`docs/`](docs/README.md), the results of real runs in
  [`docs/RESULTS.md`](docs/RESULTS.md).

## 0.6.3 (2027-01-02)

- A collection of skills or a repository of plugins can be checked with one command, and `dz lint` names it: `dz describe --dir skills`. The entry gets
  `offered: true`, so that its skills are no longer reported as never pointed at: others install them, and their tool loads them. See
  [A collection for others](docs/custom-harness.md#a-collection-for-others).
- On Windows git may write a symlink as a text file with a path in it. `dz lint` now says so once (`sources/links-as-text`), with the remedy, in place of
  findings about each component, and `dz drift` leaves them out of the comparison.
- `dz drift` counts a skill, command or agent that only points at the file of its counterpart as the same, unless their descriptions differ.
- An OpenCode plugin for both versions is no longer reported as written for version 1.
- Words of descriptions in Chinese, Japanese and Thai are counted, so that they are not taken for one word and too short.
- A file with `<|endoftext|>` or `<|endofprompt|>` in it no longer ends `dz scan` and other commands that count tokens with an error. It counts as text.
- Tokens are counted about 35 times as fast, with the same numbers. A file with a long line of `─`, or with Chinese text without punctuation, no longer
  holds up `dz` for seconds. See [the measurements](docs/CLI.md#how-fast-it-counts).
- Experimental: `DAEDALYZE_TOKENS=blood` counts them with a module written in the language Blood, which is a little faster still. Off unless you set it. See
  [the details](docs/CLI.md#experimental-the-token-counter-in-blood).
- The GitHub Action is a smaller download: 4.9 MB in place of 8.2 MB.

## 0.6.2 (2027-01-01)

- Live shows the running sessions as a map too, in every look of the graph: arcs run around a session while it works, and a
  beacon calls when it needs you. Around each one stand the tools, MCP servers, skills and subagents it has called, larger
  with more calls. In Blocks each session is an island with a mill, a lighthouse and a machine for each of them.
- Live needs much less memory to open a long session: its log is read in parts.
- The weather on Live says how full the context is, in the looks Blocks, Isles and Night city: it gets dark while the
  context fills up, and a storm comes when a compaction is close. In Blocks a machine whose last call failed smokes red
  until you open it or a later call succeeds.
- A new look on Live, **Night city**: houses with lit windows, and long trams that ride while a call runs.
- Live has a look for the holidays, Santa: the main agent is Santa in a wreath, subagents are elves, and every kind of component is a thing of its own, from a
  present to a snow globe. Reindeer pull sleighs along a string of lights while a call runs, it snows while the session works, and at a compaction a blizzard
  takes the pages of the list. It has a sound: a music box over sleigh bells, to which every kind of component adds its own. Click Santa to hear him laugh.

## 0.6.1 (2026-12-29)

- A harness of your own may keep its files under any extension: `format: json` (`yaml`, `toml`) in an entry of `.daedalyze/config.yaml` says how to read
  them, such as `mcp/servers/*.conf`. With `entries: false` each file is one MCP server or hook. `dz lint` says which of the two is missing. See
  [Describing a custom harness](docs/custom-harness.md#hooks-and-mcp-servers).
- `dz describe --dir core --dir mcp` adds a harness in a layout of your own to the config, also when its parts are in several directories. It goes by the names of
  the directories and by the fields of the files, finds MCP servers and hooks too, says what it left out and why, and writes once you confirm.
- **Configure custom harness** in the web UI and the IDEs does the same as a form, in place of **Own directory**. It offers the directories that look like
  parts of a harness, shows what it found in them, and lets you change what a part is, or leave it out, before anything is written.
- A tool that was used in the repository without files of its own there, such as OpenCode with only `AGENTS.md`, is named by `dz scan` and the UI with the
  number of its sessions. `usedBy: [opencode]` at the top of `.daedalyze/config.yaml` counts it in, and so does `--user` for OpenCode when it is set up in
  `~/.config/opencode`. Tools in `.opencode/tool` now show that OpenCode is used.

## 0.6.0 (2026-12-29)

- A scenario can check the result with a command: the grader `script` runs your tests, compiler or linter on a copy of what the agent left, in a container
  without network and keys. Exit code 0 passes. `files` lays hidden tests over the result that the agent never sees, and `image` names your own image for a project
  with dependencies. See [Check the result with code](docs/TESTING.md#check-the-result-with-code). It works in `dz run`, `dz prove`,
  `dz optimize --verify`, on the **Tests** screen and in the GitHub Action.
- Before anything is paid for, every command is tried on the untouched code and on the `solution` of its scenario. A broken check stops the start.
  `dz dataset check` does only that, without an agent.
- `dz prove`, its card and its Markdown say what decided the cases: commands, a model, or only patterns and files.
- `dz runs compare` says when a check is not the same in both batches, because then the scores do not compare.
- `--show-output` of `dz run` prints the last lines that a failed command wrote. They are never stored.
- The duration of a run is that of the agent alone, without copying the repository and the judge, so it is a little shorter than before.
- The sandbox image is built once more.
- Fixed: Live stuttered on displays faster than 60 Hz while a call ran for long, and its look Classic drew only about 20 frames a second. The looks Space
  and OIIA open without the pause of half a second.
- Fixed: on macOS and Linux, the copy of a run stayed in the temporary directory when it held directories without the right to write.

## 0.5.2 (2026-12-28)

- Fixed: after a scenario run, links that the agent left were followed. On Linux a link to a file of your machine could bring its text into a grader and,
  with `judge`, to the model. Only files that lie in the copy of the repository are read now, and `changed_files` shows where a link leads.
- Fixed: a scenario run on Codex wrote through a link. Where `.codex` or `.codex/config.toml` of the repository is a link to a file elsewhere, such as your
  dotfiles, its `mcp_servers` were deleted from that file.
- Fixed: a named pipe left by the agent made `dz run` wait for ever.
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
- When nothing is found from where you start, `dz`, `dz scan`, `dz lint`, `dz budget` and the web UI name the directories that have a harness, with the
  `--launch` that shows it (`sources/nested-harness`).
- Plugins that a repository offers to others, in `.claude-plugin/marketplace.json` or `.cursor-plugin/marketplace.json`, are counted, and `dz lint` and the
  start screens say that they are not analysed (`sources/unread-plugins`). Both new findings are `info`: `dz lint` exits as before, unless you use `--fail-on info`.
- `dz prove` says how large an effect has to be to show, in the plan and next to "no difference": about 0.4 of the scale from 0 to 1 with its 6 cases of 5 runs.
- Fixed: Claude Code, Codex and Copilot CLI were looked for in the root only, so a harness below it was not found even with `--launch`.
- Fixed: `triggers/duplicate-description` and `triggers/short-description` warned about copies of a skill that are not loaded.
- Fixed: `dz budget` said "cut at" also of texts shorter than the limit. In the JSON `cut` says whether a text is cut.

## 0.5.0 (2026-12-28)

- OpenCode is read too: its instructions, skills, agents, commands, MCP servers and plugins, with `--user` also those of `~/.config/opencode` and of an
  organization. `scan`, `lint`, `budget`, `drift`, the web UI and the IDEs show them.
- The harness of OpenCode can be changed: `dz new`, `edit`, `transfer`, `handoff` and `init`, and the same in the web UI and the IDEs. `dz launch opencode`
  starts it after the checks, the policy checks its permissions, and `dz snapshot` compares its model and permissions. Hooks are code there and are not written.
- Sessions of OpenCode: `dz trace import` reads those of both versions from its database, with subagents, skills, MCP calls, instructions of a directory and
  compactions, and so `dz coverage`, `dz trends`, the hints and the usage in the budget count them. The Live screen and `dz live` follow a running one and replay past ones.
  The database is opened read-only, and of its tables only those of the sessions are read. OpenCode does not note which hooks ran or that it
  waits for a permission.
- Scenarios run on OpenCode 2 as well: `dz run`, `dz prove`, `dz optimize --verify` and the Tests screen, with mocks, tool lists and the cost. The
  key is that of the provider of the model, such as `ANTHROPIC_API_KEY`. Built and tried with a stand-in, not with a real model.
- The sandbox image has OpenCode in it, so it is built anew once, before your next run.
- Fixed: taking the only entry out of an object that ends with a trailing comma left a comma behind, and the config could no longer be read.
- Cursor can be changed too: `dz new`, `dz init` with its blueprints, `dz edit`, `dz handoff`, `dz transfer` in both directions, and the same in the web UI and the
  IDEs. Rules are written as `.cursor/rules/*.mdc`, hooks and MCP servers in the words of Cursor (`preToolUse`, `${env:NAME}`). It follows the
  documentation; no running Cursor has read the result.
- The policy and `dz snapshot` take in the permissions in the files of Cursor, `.cursor/permissions.json` and `.cursor/sandbox.json`. What is set in the app is
  in no file, and `policy/not-checked` says so.
- `dz budget --measure-mcp` asks the MCP servers of Cursor and OpenCode as well.
- `dz init` with a blueprint says when an agent that only reads is taken from the file of another tool, whose list of tools may not count.
- OpenCode 1 and 2 load the same files in different ways, and no file says which one you use. Version 2 is taken; for version 1 write
  `versions: { opencode: 1 }` into `.daedalyze/config.yaml`.
- Fixed: `{env:NAME}` and `{file:path}` in an MCP server, which are references, were reported by `security/secret-in-config` as a literal secret.
- Fixed: a scenario run that ended on a timeout counted as free, so a series of them could go past `--max-cost` and `max_cost_usd`. It
  counts now by its tokens, by past runs, or by all that was left of the limit.
- `dz run`, `dz runs`, `dz prove`, `dz optimize --verify`, the pull request comment and the Tests screen say when the cost of a run is not known,
  instead of showing $0.00: "at least $0.40, not known for 2 runs". In JSON it is `unpriced`.
- `dz launch` asks again when a hook, an MCP server or a script of the repository that one of them names is new or has changed, and says
  which. Before, one answer held for everything the repository ran later, and for every vendor. You are asked once more after the update.
- `dz launch` also lists other commands the settings of Claude Code run, such as `statusLine` and `apiKeyHelper`, and hooks and MCP servers in
  the header of a skill or an agent.
- `security/unrestricted-shell` also warns about a skill or command of Claude Code whose `allowed-tools` names the whole `Bash` or `PowerShell`.
  Claude Code applies the field in `-p` even in a folder nobody has trusted.
- Claude Code: `allowedMcpServers`, `deniedMcpServers` and `allowManagedMcpServersOnly` count. A server they keep out is shown as not loaded, with
  the reason, and its tools are no longer in the budget.
- The policy checks the permissions of Codex: `allow` rules in `.codex/rules/`, and a sandbox that is switched off. For what cannot be said, also for
  Copilot CLI, `policy/not-checked` gives the reason.
- `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `COPILOT_HOME` count everywhere: with `--user`, for session logs, on the Live screen and when an IDE opens
  a file. Before, only the sessions of Claude Code followed. Paths are still shown as `~/.codex/...`, `--home` goes first, and `dz doctor` says
  which directory is read and why.
- Codex runs a hook only after you have reviewed it with `/hooks`. With `--user`, `dz lint` names the hooks that wait for that, or have changed since
  (`sources/hook-not-approved`). In JSON each hook has `ext.approval`; without `--user` it is `unknown`.
- `dz trace export <id> --out <file>` writes a session as OpenTelemetry traces (OTLP in JSON) for other tools: agents, model calls and tool calls as
  spans, without texts and paths. Nothing is sent.
- `dz transfer` and **Copy to** on the Vendors screen carry hooks and MCP servers over between Claude Code, Codex and Copilot CLI. What will run
  comes first, what is lost is named, and a server with a secret in its settings is refused.
- `dz drift` leaves out an MCP server of Copilot CLI in a file that is passed over for another one with the same server.
- `dz snapshot` and `dz doctor --against` compare the model, the permission mode and the permission rules of Claude Code, Codex and Copilot CLI,
  and whether a Codex hook waits for your approval. Rules are in the file only as digests. `--hide-personal` leaves out the values of your
  settings too. Files of older versions are still read, and the output says what they lack; an older Daedalyze refuses a new file.
- The README shows `dz run --base`: whether a change of the harness made the work better or worse.
- `dz budget --measure-mcp` tells how much context the tools of an MCP server take. It starts the servers of the repository, or connects to them, and
  asks for their list of tools; it shows what will run first, and asks. No tool is called. The size is kept with its date, so Context and the other reports
  show it too. Without the flag nothing is started.
- `mcp_schema_tokens_per_server` in `budgets` is checked now, for servers whose size was measured.
- Structure creates hooks and MCP servers too, with the same form and checks as `dz new`; a selected group creates for its vendor. The details of a
  hook or a server say whether the vendor runs it by itself or the model decides.
- A node of the Structure graph stays where you put it, by mouse or with buttons in its details. **Save layout** writes the places into
  `.daedalyze/layout.json`, so that a team sees one picture; the harness is not affected.
- Structure works by dragging too: a button dropped on a vendor creates there, and the arrow of a skill or an agent, dragged to an agent, hands
  work on. The usual preview comes before anything is written, and a link that cannot be says why.
- What can be added stands on a shelf beside the graph: agent, skill, command, instruction, hook and MCP server. Drag a tile and the graph shows which
  vendors take it, or click it. An empty Structure screen has buttons to create the first file.
- The form for a new component chooses the kind with tiles, each explained in a sentence, and has two steps, "Fill in" and "Check the files", with
  their buttons in one row. What is optional is folded. **+** in the top bar is called **New**.
- Components can be deleted in the web UI and the IDEs: **Delete…** in the details on Structure and on the page of a component, the Delete key, or
  the bin that shows in the graph while a node is dragged. The dialog first says how often it was used, which texts still point to it, whether git
  can bring it back, and offers to delete it for the other vendors too.
- Soft shadows under panels, and a little light at the current screen, the main button, what is live and the nodes of the graph. With more contrast
  asked for in the system there is neither.
- A harness of your own, such as `.ai/`, can be added from the UI: Daedalyze names the directory it found and writes the entry of
  `.daedalyze/config.yaml` after you have seen it. **New**, **Own directory** does the same for any directory. `ai/`, `agentic/`, `harness/`, and
  skills and agents at the root of the repository are noticed too.
- The Fix queue says how a fix is applied: **Fix…** shows the change, **Apply** writes it. For a finding without a fix **Copy for agent** copies it as
  a task for your coding agent, and an IDE has **Open file**.
- Dialogs ask before they drop what you typed, and a form says at the field what is missing. **Stop** of runs that cost money asks too. A fix that
  deletes is called **Remove…**, and a finding or a whole group can be dismissed, with **Undo**.
- The token limit is set from a form on Context. A skill or an agent that was never used can also get a better description instead of being removed.
- Big harnesses stay readable: Context puts many small items into one part of the bar, the Usage map draws the twelve agents that carry most, with
  **Draw all** for the rest, and Vendors folds long runs of what one vendor lacks.
- Filters and views are in the address, so a link or a reload brings them back, and what leads to another screen is a link. `Alt+1` to `Alt+9` follow
  the order of the menu, so some numbers have moved.
- Live: the looks are one menu, sessions that wait for you come first, and in a narrow window the graph and the feed take turns.
- Text has more contrast in every theme.
- The forms that create and change components show their files in seconds. In a repository with many personal files it could take 16 seconds.
- Context says so when only a harness of your own was read, instead of "No agent found".
- The IDE extensions start in a repository with `.ai/`, `.agents/` or `.daedalyze/config.yaml` and refresh when a file of your own harness changes.
- Fixed: in the IDE themes the kind of a component lay over its name on Context.
- Fixed: words of a level were written "Not Loaded" and "I Info"; now "Not loaded" and "i Info".

## 0.4.1 (2026-12-26)

- The comment of the GitHub Action, `dz report --scenarios` and `dz run --base` name the expectations that were met in fewer runs after the change,
  not only the lower score.
- Fixed: after a later push the comment warned of lower scores only at its end. The warning stays at the top now.

## 0.4.0 (2026-12-26)

- `dz new <skill|agent|command|instruction> <name>` creates a component for every vendor of the repository, or for those named
  with `--vendor`. It shows the files, the findings and the tokens at session start, and writes them once you confirm. A vendor
  that reads the file of another one gets no copy, and what a vendor cannot express is refused, not left out silently.
- **+** in the top bar of the web UI and the IDE panels is the same as a form. In a repository without a harness it creates the
  first file.
- `dz new hook <event>` and `dz new mcp <name>` create a hook or an MCP server for Claude Code, Codex and Copilot CLI, also in the form
  behind **+**. First comes what will run, when and with which rights, then the files; nothing is started to try it. A secret or a package
  without an exact version is refused, and what a security rule reports as an error is written only when you insist (`--insist`).
- `dz init` starts a harness for the vendors you name, with as few files as they need. `dz init --blueprint chain` adds agents that
  plan, build and review a change, `--blueprint evaluator` one agent that does a task and one that checks it. Each comes with scenarios for
  `dz run`. The output says what a vendor has no place for, and what only the texts ask for.
- **+** in the web UI and the IDE panels makes these workflows too: choose **Workflow**, see who does what and what nothing enforces, then the
  files.
- The Structure screen changes the harness too: **Add skill**, **Add agent**, and **Hand work to…** in the details of a skill, command or
  agent, so a chain of agents can be built there for several vendors at once. A hand-off is a step in the text. Structure shows such links
  apart from the others, also those you wrote in your own words, and says what holds them: the model can leave a step out, and
  a vendor may not let an agent start another. `dz handoff <component> <agent>` does the same in the terminal.
- `dz` in a repository without a harness names the command that makes a first file.
- `dz launch [vendor]` checks the harness and starts Claude Code, Codex or Copilot CLI in this terminal: your own CLI, with your
  login. An error of `lint` or a crossed budget stops the start, `--force` starts anyway, `--check` only checks. `--live` opens
  the Live screen for this session, and what is after `--` goes to the CLI. It is no sandbox, so it lists the hooks and
  MCP servers of the repository and asks before the first start there.
- `dz launch --without <component>` and `--patch <file>` start a trial session: a git worktree of the last commit with the harness changed
  there, so you can work with a change before you write it. It names what the worktree lacks, lists at the end what the session changed,
  and deletes nothing without asking.
- `dz transfer <component> --to <vendor>` carries a skill, command, instruction, rule or agent over to Claude Code, Codex or Copilot
  CLI. It names first what is lost on the way, then shows the files and writes them once you confirm. A counterpart that is there gets
  the text; without one a new component is made, with the text files next to a skill.
- The Vendors screen has the same as buttons: **Copy to Codex** where a component is missing, an arrow each way where two differ.
- `dz run --base <ref>` runs your scenarios before and after a change, on the version of a git ref and on the present one, and shows both
  scores and whether the difference is more than chance. It needs `--max-cost` and a fixed model. `--model` sets the model of
  the runs.
- `dz run --model <id> --model <id>` runs every scenario on several models and shows whether your harness works with another one: score,
  cost, tokens and time of each, the scenarios that got worse, the rules that were followed less often, and whether the difference is
  more than chance. The plan says first how many times the cost grows, and names the scenarios whose own `model` it replaces.
- `dz runs compare` no longer takes runs on another model for a repeat.
- Fixed: `dz run` showed a cost for Claude Haiku 5.5 that was many times too high, because the Claude Code in the sandbox did not know
  its price. The sandbox has version 2.1.358 now; the next run builds a new image.
- Fixed: the result table of `dz run` shows `dataset/name` when the scenarios come from several datasets.
- The **Tests** screen runs scenarios: choose them, see the runs, the estimate and the cost limit, and start. It shows the score and the cost
  by scenario while they run, and **Stop** ends them. The runs go on when the page is reloaded or closed. Keys come from the environment of
  `dz ui` or the IDE; the page never asks for one, and names the variable that is missing.
- `dz trends` and the new **Trends** screen (`Alt+9`) show your past sessions week by week: tokens at start, failed and denied tool calls, compactions
  and used components. Commits that changed the harness are marked, and `dz trends --commit <ref>` or a click compares the sessions before and
  after one. It says what differs, not why, and names what else changed: the model, the version, other commits.
- `dz budget`, Context and the page of a component show the share of each item in the tokens at start and its place by size. The share is of what your
  harness loads, not of the window of the model. `dz budget --format json` has them as `share` and `rank`.
- `dz overview <paths...>` shows several repositories in one table: tools, tokens at start, findings and crossed budgets. Below it are skills, agents,
  commands, rule files, MCP servers and plugins of the same name whose content differs. It reads local directories only; `--format json` feeds a dashboard.
- `dz usage export` and `dz usage merge` count use for a whole team, so that "never used" no longer means "never used by me". `dz coverage`,
  `dz optimize` and `dz report` judge by the merged counts with `--usage <file>`, and the GitHub Action has the input `usage`: the comment on a pull
  request says how often a removed or edited component was used. The files hold counts only, no prompts, commands, session ids or names, and
  nothing is sent.
- `dz snapshot --out <file>` writes what your machine loads in a repository, and `dz doctor --against <file>` says how another machine differs: another
  commit, uncommitted harness files, a personal skill that overrides the one of the project, other versions, missing components. The file has names, sizes and
  digests, no texts, values or paths. Your own components are in it only with `--user`, and `--hide-personal` leaves out their names.
- `policy` in `.daedalyze/config.yaml` says which MCP servers a repository may have, which permissions are forbidden and which components it
  needs. A breach is a finding of `dz lint`, also in the web UI, in SARIF and in pull requests. A server counts by its package, address or
  command line, not by its name. Permissions are checked for Claude Code; for other tools the output says that they are not. It checks and
  does not enforce.
- `lint.exceptions` accepts one finding with a reason and, if you want, a day on which it comes back. The rule stays on for everything else.
- `extends` takes the policy and the rules from another repository at a fixed commit. `dz policy update` shows the change and writes a
  copy next to the config, so CI needs no network.
- **Changed:** `dz report --base` and the GitHub Action go by the lint rules, exceptions and policy of the base, not by those of the change. So a pull request
  cannot excuse itself; the report lists what it changes of them, which counts once it is merged.
- The GitHub Action can run the scenarios before and after a change on a pull request: name a label in `run-label`, and setting it runs the scenarios and puts the scores into
  the comment (`dz report --scenarios`). Off by default, and never for pull requests from forks.
- `dz run` stores every run as it ends, so an interrupted program no longer loses runs that were paid for.
- Live has a new look, Bunker: a shelter under a dead land, with a keeper in the command post and a room for every kind of component, and
  for tools by what they do: a terminal, a library, a radar, a periscope. Couriers run through the tunnels while a call runs, and at a compaction
  raiders break in and carry the context away. It has a sound: a slow band on the radio, a noise for every kind of room, and a siren at a
  compaction. A look can draw a compaction of its own and scenery above the graph now.
- Fixed: failures and denied calls were hardly readable on the dark looks of Live when the page has a light theme.
- Fixed: in the calm themes an MCP server had no light around it on Live while it worked.
- Fixed: a run stopped with `Ctrl+C` while its sandbox was starting went on until its timeout.
- Fixed: a run cut off by a stop counted as a failure with the score 0. It has no score now.
- Fixed: scenarios that the newest batch did not get to were shown as not run, although an older batch had their result.
- Fixed: checkboxes and radio buttons of the web UI did not follow the theme in browsers that draw their own, such as Opera GX.
- Fixed: `dz drift` compared the whole TOML file of a Codex agent, so an agent with the same instructions in Claude Code and Codex
  always counted as diverged. It now compares the instructions, and `dz budget` counts only them for the agent.
- Cursor (Grok Build): its rules, skills, subagents, commands, hooks and MCP servers are read, also those it takes from `.claude/`, `.codex/` and
  `.agents/`, with what wins over what, and compared with the other tools. `dz lint` names rules Cursor leaves out, such as a `.md` file in
  `.cursor/rules`. What is set in the app or by a team is not in files, and the output says so. It follows the documentation and was not compared
  with a running Cursor; sessions are not read, and nothing is written for it. If you described `.cursor` as a custom source, you can remove that
  entry; until then its files count once.
- `dz drift` compares the component that is in effect, not one that another of the same tool replaces, and no longer calls a copy with the
  same text missing.

## 0.3.0 (2026-12-26)

- `dz prove <component>`: does a skill, agent or rule help? It runs your scenarios with the component and without it, in the
  Docker sandbox, has the results graded and gives a verdict: helps, helps in one case, harms, no difference, not used, or not
  enough data. Where scenarios are missing, a model writes them once you agree. It shows the plan and the cost first, and
  `--dry-run` stops there. `--card result.svg` draws the result as a picture for light and dark pages, `--format markdown` writes
  it for a pull request. Tried with a real model on Claude Code only.
- `dz run --ablate` goes by the result. Graders that only ask whether the component was used no longer count into the score,
  since without it their answer is known beforehand; how often it was used is shown apart. The comparison has a verdict that
  says whether the difference is more than chance, which cases carry it, and which say nothing because they always pass or
  always fail. `dz optimize --verify` and the Tests screen say the same.
- The judge sees the changed files along with the reply (`focus: result`), edited ones as a diff, and gives a reason.
- `dz dataset generate` reads the component and gives each case a criterion for the result, not only "was it called".
- The cost estimate counts the judge. A run that lost its connection is started once more, and says so.
- Fixed: in the sandbox `npm install` tried the closed registry for ever, at full CPU, until the time limit. It now fails at once.
  Cases written by a model may take 30 turns instead of 10.
- **Notify me** on the Live screen has a switch for each event and a new one, a session close to a compaction; it also works in
  JetBrains IDEs. The room before a compaction says how many compactions it is based on, and needs three of them.
- The project has a [page](https://naruhin.github.io/daedalyze/); the demo moved to
  [`demo/`](https://naruhin.github.io/daedalyze/demo/). Old links to a screen of it still work.
- `dz ui` and the IDE shells can import new sessions when they open a repository. It is off until you agree, in the
  settings menu or after the first import, and holds for one repository.
- An import that finds nothing new no longer loads every screen again.
- The pull request comment of the GitHub Action and `dz report` say first what the change does: more or fewer tokens at
  start, and where they come from. New: the components that were added, removed or edited, also when that costs nothing at
  session start; what to do about each new finding; which agent is over its budget and by how much. What was there before
  the change is folded.
- The action marks the lines of new findings in the files when code scanning does not take them, says in the log why the
  check failed, and replaces the comment when the harness could not be analysed. Before, an outdated report stayed.
- `dz report --json <file>` writes the report as JSON beside the Markdown.
- A harness file saved while the harness was being read could bring two notes of one change, the first with the old
  number of tokens. Every file is now read once per reading, so all vendors see the same state.

## 0.2.0 (2026-12-25)

Not checked against a real model yet: runs on Codex, and Copilot CLI as a whole, which was compared with the real CLI
1.0.129 and a stand-in for the model.

- First steps: the first screen shows one fact about the repository and one button, and says what stands out once the
  sessions are in. After that a line on Context names the next step, until nothing is left or you hide it.
- A help menu (`?`) with a glossary and the keys. Words such as dead weight or drift explain themselves on a click.
- Four groups in the navigation instead of eight screens: Context, Structure, Sessions, Tests. Addresses and
  `Alt+1`…`Alt+8` stay. A dot at Sessions says that one is running.
- The numbers say when your personal files (`~/.claude`, `~/.codex`) are not counted, and a button in the
  browser counts them in.
- In a repository without a harness the UI says where it looked and gives a small file to start with.
- Fewer false alarms in the Fix queue: a rule is a duplicate only between files that load together, a skill of yours
  that is not in the repository is a note while your personal files are not read, and notes are folded and not counted.
- `dz ui` uses the same port for a repository every time, so that the browser keeps your settings.
- Sessions have names: `Edits in packages/ui · 3 subagents · 42 min`, made of files, tools and times, never of
  prompts or replies. They are in Sessions, on the session page, in the palette, in Live and in `dz trace list`.
- Sessions can be renamed and pinned, on the session page, in Live, or with `F2` and `P` in the list. Pinned ones
  come first. Own names are kept in the user data directory and survive deleting the cache.
- Lists of sessions show the time with work in it: pauses of more than 10 minutes are left out.
- `dz trace list` has the terminal layout of the other commands. In a pipe each line ends with the name; JSON has
  `summary` and `label` per session.
- `dz optimize`: a plan of what to remove so that sessions start with fewer tokens, with the saving, the evidence and
  the risk of each proposal. `--only` and `--skip` pick, `--apply` shows the change and writes it once you confirm.
  If you choose so, it also limits a file of `.claude/rules` to the paths its rules name, or moves a long section of an
  instruction to a new skill. `--verify` runs your scenarios with and without the plan, after showing the cost and
  asking; a lower score ends with exit code 1.
- Hints (files read again, repeated failures, heavy results and more) are no longer only on the Live screen: they are on
  the session page, in `dz live` and in `dz trace show`. `hints` in `.daedalyze/config.yaml` sets their thresholds or
  switches them off.
- Fixed: on the Live screen, sessions of more than 5,000 events with subagents could show hints and sizes counted in the
  wrong order.
- `dz ui` and `dz serve` watch the harness files: the screens refresh by themselves after a change, keep the agent,
  filters and scroll position, and a note says "CLAUDE.md changed, +320 tokens at start". `--no-watch` switches it off.
  With `--tokens api` only `--watch` switches it on, since every save would send the text to the provider.
- Fixed: a reload no longer resets the zoom and the position of the graph on Structure.
- `dz doctor`: whether the machine and the repository are ready (Node.js, config, harness, stores, session logs, the CLI
  for model calls, Docker, credentials) and what to do where they are not, as text or JSON. It changes nothing and never
  prints a key. `dz run` points to it when Docker or credentials are missing.
- On a Node.js that is too old every command now says so, instead of failing with a missing export.
- Fixed: **Fix** offered to remove a never-used skill that an agent of Claude Code preloads with `skills`, or an MCP
  server named in the tools of an agent, skill or command.
- `dz lint` has four new security rules. Warnings: an MCP server started from a package without an exact version
  (`security/unpinned-mcp-package`), one reached over plain HTTP at another machine (`security/insecure-mcp-url`), and
  a hook whose script is not in the repository (`security/missing-hook-script`). And
  `security/unrestricted-shell`, when the settings of Claude Code or Codex let the agent run any command: a warning, or
  an error when nothing is asked at all (`bypassPermissions`; full access with `approval_policy = "never"`). Settings of
  your own count with `--user`. `lint.rules` in `.daedalyze/config.yaml` changes the levels or switches rules off.
  The GitHub Action uses them too, so a pull request can get findings it did not get before.
- The context of Codex is computed as Codex 0.180 builds it, compared with the prompt of the real CLI. Skills are also
  read from `.codex/skills` and from nested directories, and a skill without a description is not counted, since Codex
  drops it. An empty `AGENTS.override.md` hides the `AGENTS.md` next to it. `project_doc_fallback_filenames`,
  `allow_implicit_invocation: false`, `omit_skill_descriptions` and `skills.include_instructions` are taken into account.
- Hooks, MCP servers and agents of Codex are read from `.codex/` of every directory from the root to the launch
  directory, not only of the launch directory, and combined as Codex does it. Agents declared as `[agents.<name>]` in
  `config.toml` are read too. `dz lint` reports a `hooks.json` that Codex drops as a whole.
- With `--user` the personal settings of Codex count in full, not only plugins: `~/.codex/AGENTS.md`, skills (also
  `~/.agents/skills` and those that come with Codex), agents, hooks and MCP servers. Secret values of MCP servers are
  redacted and `auth.json` is never opened. What Codex leaves out of a project marked as untrusted is shown as not
  loaded.
- What an organization deploys for Codex is read with `--user` too: `/etc/codex`, `managed_config.toml` and
  `requirements.toml`. MCP servers, hooks and plugins it forbids are shown as not loaded, its instructions count, and
  `security/unrestricted-shell` stays silent where it rules out full access.
- Live has 14 looks for its graph, from Classic to Blocks, Concert and a spinning cat. In all of them only what works now
  moves: a link while a call runs on it, a component while it works. Three of them have a sound, with a button to switch
  it off.
- Live shows as much as you want: Everything, In use, Used a lot or Main only. Components can be found by name and taken
  off the graph, and labels no longer cover each other.
- Live names what needs you: a session that waits, a call that runs far longer than usual, calls that keep failing. A
  click flies there.
- `dz serve --frame-ancestor http://127.0.0.1:<port>` lets one local page show the UI in a frame; that page can put its
  builds and deploys under the graph of Live. `--exit-with <pid>` stops the server together with another program.
- Running and past Claude Code sessions are also found in the directory named by `CLAUDE_CONFIG_DIR`.
- Live follows running sessions of Codex too, with their subagents, on the screen and in `dz live`. What Codex does not
  tell is named: when it waits for a permission or an answer, and when hooks run.
- Fixed: subagents of Codex were missing in imported sessions. The sessions are imported again by themselves, so
  numbers of sessions with subagents change.
- Fixed: hooks of Codex counted as never run, although Codex does not log their runs. They are now "not observable".
- Custom harnesses: `dz lint` no longer advises to delete a file that a hook prints into the context, or that an
  instruction, agent, skill or command names in plain text or by its directory. When a hook runs a script, it says that
  the output is not known.
- A file that a custom source describes and a vendor reads itself (`root: .claude`) is counted once, as the vendor's.
  Scenarios that name the component by the id of the source need the id of the vendor.
- Files read with `cat`, `head` and the like count as read in Claude Code sessions too. Sessions are imported anew.
- `dz budget` and the Context screen show the files of a custom source that the agent reads only by following a link,
  with their size and what leads there. What a hook prints when a session starts is counted at start, so the total of such
  a repository grows.
- `usedBy` in a custom source names the tools that work with it, for the budget and for coverage.
- `dz coverage` lists the agents, skills and commands of a custom source that no session opened, and no longer calls a
  file unused that a hook prints or a vendor has a copy of.
- A custom source can be a directory in your home directory (`root: ~/.ai`). It is read only when the config names it and
  you ask for your personal files (`--user`); without that `dz lint` says that it was left out. Places of keys, such as
  `~/.ssh`, are refused, and nothing there is changed.
- Files read as `cat ~/...` in a session count as read.
- Files of a tool without an adapter (`usedBy: [cursor]`) are no longer called unused: the tool may load them by itself.
- Example configs for eight layouts of a custom harness: `docs/custom-harness-examples.md`.
- The hint about a harness that no source describes looks into the packages of a monorepo as well.
- GitHub Copilot CLI: its instructions, skills, agents, hooks and MCP servers are read as the CLI loads them, wherever the
  repository has files for it (`.github/copilot-instructions.md`, `.github/skills`, ...). `dz lint` tells which skills
  and agents it refuses because of their header. Where Copilot would only read the files of other tools, `dz scan` says so
  and `dz budget --vendor copilot-cli` counts them. With `--user`
  come `~/.copilot`, installed plugins and the policy files of an organization. Files with accounts and keys are not
  opened.
- Past sessions of Copilot CLI: `dz trace import` reads them, with tokens, tools, subagents, skills, MCP servers and hooks, and
  `dz coverage` tells which components they used.
- Live follows running sessions of Copilot CLI too, on the screen and in `dz live`, with their subagents and
  hooks, and says when one waits for a permission or an answer.
- `dz run` runs scenarios on Copilot CLI, with a token in `COPILOT_GITHUB_TOKEN`, and its components can be edited, created
  and removed like those of the other tools. Runs are checked with a stand-in for the model, not with a real account yet.

## 0.1.3 (2026-12-24)

- Node.js 22.15 or later is required. 0.1.2 declared 22.13 but did not start on 22.13 and 22.14: it needs the
  zstd support that Node.js got in 22.15.

## 0.1.2 (2026-12-24)

**New: change the harness**

- **Fix** in the Fix queue and on the page of a component (key `F`): shows the change of the files and what
  follows from it, and writes it once you confirm. For components never used in 20 or more sessions, rules
  written twice, missing descriptions and misspelt references of custom sources; other findings keep their
  recommendation.
- `dz lint --fix`: shows the fixes that leave nothing to decide as one change and writes it once you
  confirm, or with `--confirm <id>` in a script.
- `dz edit`: changes the text, description, model, tools or paths of a component, removes it, or creates new
  ones from a patch file, for Claude Code and Codex. It shows the diff and what changes in findings and
  tokens, and writes only the change you confirm. Comments and formatting stay.

**New: watch a running Claude Code session**

- Web UI: the **Live** screen (Alt+8) lists the sessions running in the repository, follows one or waits for
  the next, and shows it on the graph of its harness: calls fly to their tool, skill, MCP server or subagent
  and back, nodes grow with the tokens they added, failures, denials and compactions have effects of their
  own. Next to it: what the context is made of, a feed with the tokens of every call, and the components by
  tokens. Every group of subagents has a node and a colour of its own; the phases of a workflow are groups.
- **Replay**: an ended session on the same graph, from its page or from the Live screen. Pause, drag to any
  moment, step between prompts, failures and compactions, and choose the speed. A running session can be
  paused, wound back and brought to the present again.
- Hints: files read again without a change, calls that keep failing or being denied, hooks that block,
  results that fill the context. Each one leads to its moment in the session.
- **Notify me**, off by default, in the browser and in VS Code: a session waits for you, needs a permission or
  an answer, ended in the middle of its work, or, if it is open on the screen, keeps failing.
- **Show commands**, off by default: the command, search pattern or URL of each call. Known kinds of secrets
  and home paths are cut out, and the text is never stored.
- `dz live`: the same in the terminal, with tools, skills, agents, hooks and tokens as they are logged.
  Nothing is stored.
- Both show how much room the context has before a compaction, learned from earlier compactions of the
  same model in the imported sessions, and tell when a session is stopped until you give a permission or
  answer a question.

**New: what matters first**

- "What matters now" at the top of the Context screen: up to five statements about the whole harness, the most
  important first, each with one button to the place to act.
- `dz` without arguments is a start screen: the harness at a glance, what matters now, the next command.
- `scan`, `lint`, `budget`, `drift` and `coverage` have a layout with colours in a terminal. In files and pipes
  their text is unchanged; `NO_COLOR` is respected.

**New: where it runs**

- A plugin for JetBrains IDEs, 2025.3.1 and later, on the JetBrains Marketplace: the UI in a tool window,
  findings in the editor.
- The VS Code extension is on Open VSX, for Cursor, Windsurf and VSCodium.
- The `.vsix` and the `.zip` of the plugin are attached to the GitHub release.

**More of the harness is read**

- Claude Code: files imported with `@path` count towards the context, and links to skills and rules are
  followed. Budgets of repositories that use them grow. Codex: links to skill folders are followed.
- Claude Code: `AGENTS.md` is read when there is no `CLAUDE.md`, as the CLI does since 2.1.277. Repositories
  with `AGENTS.md` only now show a Claude Code context; `dz drift` and `dz run` do not add the vendor.
- With `--user`: the managed layer of Claude Code (instructions, skills, agents, settings and MCP servers set by
  an organisation), and the plugins of Codex with their skills, hooks and MCP servers.
- A component replaced by another of the same name is marked as overridden and no longer counts towards the
  context.
- Custom sources read YAML, JSON and TOML, several components from one file (`entries`), nested fields, hooks
  and MCP servers. See `docs/custom-harness.md`.
- Custom sources: `root` and `index.file` may no longer lead outside the repository. Links inside it are
  followed. A skill in `<name>/SKILL.md` without a `name` is called after its directory, which changes its
  id. Edge lists accept relative paths and objects.
- New lint rules `sources/*`: globs that match nothing, metadata that is not valid YAML, links that are not
  followed, and directories such as `.ai/` that no source describes.

**Also changed**

- The search on the page of a session covers the whole session, not only its first 5,000 events.
- In the browser, Settings → "Open files in" makes a click on a file open it in the editor you choose.
- Server: new methods `live/list`, `live/events`, `live/limits`, `edit/preview` and `edit/apply`.

**Fixed**

- Findings dismissed in the Fix queue came back after the next import of sessions.
- Agents started by a Claude Code workflow were missing from imported sessions, with all their calls and
  tokens. Sessions already imported are read again on the next import.
- In the copy of the repository made for a run, absolute links led to the original files. They lead into the
  copy now. Repositories with junctions can be copied on Windows.
- Ablation of a skill whose directory is a link removes the link, not the files it leads to.
- VS Code: the Components view could show components again after the analysis server had failed.

## 0.1.1 (2026-12-23)

- The VS Code extension is published on the VS Code Marketplace.
- Web UI: a new **Structure** screen, the whole harness as a graph folded into groups by vendor,
  kind and folder. Links used in the sessions, set by the config and only possible differ in colour
  and dash. The server has a new method for it, `structure/get`.
- Web UI: the **Usage map** groups components the same way and colours rows and wires by tokens
  or by uses.
- A calmer look: rows instead of cards, new light and dark palettes. The theme `redline` is now
  `daedalyze`; the old name still works.
- Fixed: two processes opening a new store at the same time (two editor windows, or the CLI next
  to one) no longer fail with `database is locked`.
- New logo and icons.

## 0.1.1-rc.0 (2026-12-22)

A pre-release that checks publishing from GitHub Actions (npm trusted publishing and
provenance). The packages are the same as 0.1.0. On npm under the tag `next`.

## 0.1.0 (2026-12-22)

First public preview.

### See and measure

- Adapters for Claude Code and Codex, and a `custom` adapter for a vendor-neutral layout
  described in `.daedalyze/config.yaml`. They only read files: hooks, plugins and MCP servers of
  the analysed repository never run.
- `scan`: inventory by vendor, layer and load mode, with token estimates. `--launch` sets the
  directory the vendor CLI starts in; `--user` adds the user layer, including the contents of
  enabled Claude Code plugins.
- `budget`: the context every agent loads at session start; `--base <ref>` shows the change
  against a git ref.
- `lint` with text, JSON and SARIF output; `drift` between vendors; `graph` as JSON, DOT or
  Mermaid.

### Past sessions

- `trace import` of Claude Code and Codex session logs: sizes, digests, names and paths, never
  prompt text. `trace list`, `trace show`, `coverage` of used, unused and unknown components.

### Testing a harness

- Scenarios in `.daedalyze/scenarios/` with deterministic graders and a model `judge`;
  `dataset validate`, `grade`, `import`, `mine`, `generate`, `accept`.
- `run`: the real vendor CLI in a Docker sandbox on a copy of the repository, with mocked MCP
  servers, a cost estimate, `--max-cost` and confirmation before anything is spent.
  `--ablate` compares runs without a component. `runs compare` checks repeat runs.
- Rule checks in `.daedalyze/rules/` and a status per rule (`rules`, `rules suggest`).

### Interfaces

- `serve` (JSON-RPC over stdio, HTTP and WebSocket on loopback) and `ui`, the web UI in the
  browser.
- `report` for pull requests and the GitHub Action `naruhin/daedalyze/action@v0`: lint findings,
  budget change and drift, as a comment and in code scanning.
