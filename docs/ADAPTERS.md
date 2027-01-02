# Adapters

Which files are read for each vendor, and how to write a new adapter. A layout of your own needs no new
adapter: see [Custom harness](custom-harness.md).

## Supported agents

|                                            | Claude Code | Codex                              | Copilot CLI                        | Cursor (Grok Build)                 | OpenCode                                   |
| ------------------------------------------ | ----------- | ---------------------------------- | ---------------------------------- | ----------------------------------- | ------------------------------------------ |
| Instructions, rules, skills, agents, hooks | ✅          | ✅                                 | ✅                                 | ✅, not compared with a running one | ✅, versions 1 and 2                       |
| MCP servers and plugins                    | ✅          | ✅                                 | ✅                                 | ✅, not those of a marketplace      | ✅, hooks found in the text of plugins     |
| Your personal files, with `--user`         | ✅          | ✅                                 | ✅                                 | ✅                                  | ✅                                         |
| Files an organization sets, with `--user`  | ✅          | ✅                                 | ✅                                 | hooks only                          | ✅                                         |
| Import of past sessions                    | ✅          | ✅, without hook runs              | ✅                                 | —                                   | ✅, without hook runs                      |
| Watching a running session                 | ✅          | ✅, without waits and hook runs    | ✅                                 | —                                   | ✅, without permission waits and hook runs |
| Changing the harness                       | ✅          | ✅                                 | ✅                                 | ✅, not tried with a running one    | ✅, no hooks                               |
| Scenario runs in Docker                    | ✅          | built, not tried with a real model | built, not tried with a real model | —                                   | version 2, not tried with a real model     |

Copilot CLI, Cursor and OpenCode also read the files of other tools, so each counts as a tool of the repository only when a file is
written for it, such as `.github/copilot-instructions.md`, `.cursor/rules/style.mdc` or `opencode.json`. Otherwise `dz budget --vendor copilot-cli`,
`--vendor cursor` or `--vendor opencode` shows what it would load. Rules set in the Cursor app or by a team are not in files, so they are not counted.

OpenCode 1 (`opencode-ai`) and 2 (`@opencode/cli`) load the same files in different ways, and no file says which one you use. Version 2 is taken;
for version 1 write `versions: { opencode: 1 }` into `.daedalyze/config.yaml`.

A harness in a layout of your own, such as `.ai/` or `~/.ai`, can be described in `.daedalyze/config.yaml`: see
[Custom harness](custom-harness.md) and the [example configs](custom-harness-examples.md) for nine layouts. In the web UI and the IDEs
**New** → **Custom harness** writes that entry for you.

## What the adapters read today

|               | Claude Code                                                                                     | Codex                                                                                                   | Copilot CLI                                                                                                                                                                              | Cursor (Grok Build)                                                                                                                              | OpenCode                                                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Instructions  | `CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/**/*.md` (`paths` frontmatter)                   | `AGENTS.override.md`, `AGENTS.md` or a name of `project_doc_fallback_filenames`, one per directory      | `AGENTS.md`, `CLAUDE.md`, `.claude/CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`; `.github/instructions/**/*.instructions.md`, `.claude/rules/**/*.md` (`applyTo`, `paths`) | `.cursor/rules/**/*.mdc`, `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `.cursorrules`                                                            | `AGENTS.md`, or `CLAUDE.md`; what `instructions` of `opencode.json(c)` names                                                                    |
| Rules         | requirement-like top-level list items (see "Rule selection" in the spec)                        | same                                                                                                    | same                                                                                                                                                                                     | same                                                                                                                                             | same                                                                                                                                            |
| Agents        | `.claude/agents/**/*.md`                                                                        | `.codex/agents/**/*.toml`, `[agents.<name>]` in `.codex/config.toml`                                    | `.github/agents/**/*.md`, `.claude/agents/**/*.md`                                                                                                                                       | `.cursor/agents`, `.claude/agents`, `.grok/agents` (`**/*.md`)                                                                                   | `**/*.md` below `agent/`, `agents/` of `.opencode`, `mode/*.md`, `modes/*.md`; `agent`, `agents`, `mode` of the config                          |
| Skills        | `.claude/skills/*/SKILL.md`                                                                     | `SKILL.md` below `.agents/skills` and `.codex/skills`, six directories deep                             | `SKILL.md` below `.github/skills`, `.agents/skills`, `.claude/skills`                                                                                                                    | `SKILL.md` below `skills/` of `.cursor`, `.claude`, `.codex`, `.grok`, `.agents`                                                                 | `SKILL.md` below `skill/`, `skills/` of `.opencode`, `skills/` of `.claude` and `.agents`; what `skills` of the config names                    |
| Commands      | `.claude/commands/**/*.md`                                                                      | not read                                                                                                | `.claude/commands/*.md`                                                                                                                                                                  | `.cursor/commands/*.md`, `.claude/commands/*.md`                                                                                                 | `**/*.md` below `command/`, `commands/` of `.opencode`; `command`, `commands` of the config                                                     |
| Hooks         | `.claude/settings.json`, `.claude/settings.local.json` of the launch directory                  | `.codex/hooks.json`, `[hooks]` in `.codex/config.toml`                                                  | `.github/hooks/**/*.json`, `hooks` of `.github/copilot/settings*.json` and `.claude/settings*.json`, all at the root                                                                     | `.cursor/hooks.json`, `hooks` of `.claude/settings*.json`                                                                                        | those of plugins, found in the text of their code                                                                                               |
| MCP servers   | `.mcp.json` of the launch directory; with `--user`, `~/.claude.json` (redacted)                 | `[mcp_servers]` in `.codex/config.toml`                                                                 | `.mcp.json`, or `.github/mcp.json` where there is none                                                                                                                                   | `.cursor/mcp.json`                                                                                                                               | `mcp` of the config                                                                                                                             |
| Plugins       | `enabledPlugins`; with `--user`, contents of enabled installed plugins                          | with `--user`, `[plugins]` in `config.toml` and contents of installed plugins                           | `enabledPlugins` of all settings; contents from `~/.copilot/installed-plugins` with `--user`, and of a marketplace in a directory of the repository always                               | with `--user`, `~/.cursor/plugins/local/*` and the enabled plugins of Claude Code                                                                | `.ts`, `.js` right in `plugin/`, `plugins/` of `.opencode`; `plugin`, `plugins` of the config                                                   |
| User layer    | `~/.claude`: CLAUDE.md, rules, skills, agents, commands, settings                               | `~/.codex`: AGENTS.md, skills, agents, hooks, MCP servers (redacted); `~/.agents/skills`                | `~/.copilot`: `copilot-instructions.md`, `instructions/`, `skills/`, `agents/`, `hooks/`, `settings.json`, `mcp-config.json` (redacted); `~/.agents/skills`                              | `~/.cursor`: skills, agents, commands, `hooks.json`, `mcp.json` (redacted); the same of `~/.claude`, `~/.codex`, `~/.grok`, `~/.agents` as above | `~/.config/opencode`: the same as `.opencode`, `AGENTS.md`; `~/.claude/CLAUDE.md`, `~/.claude/skills`, `~/.agents/skills`; MCP servers redacted |
| Managed layer | with `--user`: CLAUDE.md, skills, agents, `managed-settings.json` and `.d/`, `managed-mcp.json` | with `--user`: `/etc/codex` (config, hooks, agents, skills), `managed_config.toml`, `requirements.toml` | with `--user`: `managed-settings.json` and `policy.d/*.json` of the system directory                                                                                                     | with `--user`: `hooks.json` of the system directory                                                                                              | with `--user`: the config and the contents of the system directory                                                                              |
| Session logs  | `~/.claude/projects/<repo>/`, with subagent logs                                                | `~/.codex/sessions/`, matched by working directory, with subagent logs                                  | `~/.copilot/session-state/<id>/events.jsonl`, matched by working directory, subagents in the same file                                                                                   | not read                                                                                                                                         | tables of the sessions in `~/.local/share/opencode/opencode.db`, matched by working directory                                                   |
| Running now   | `~/.claude/sessions/<pid>.json`                                                                 | held locks in `~/.codex/thread-writer-locks/`                                                           | `~/.copilot/session-state/<id>/inuse.<pid>.lock` with a living process                                                                                                                   | not read                                                                                                                                         | the same database: written to in the last 2 minutes, or in the middle of work in the last 30                                                    |

`--launch` decides what loads at start and what on demand. Claude Code loads the configuration of
the launch directory and its ancestors at start, and `CLAUDE.md`, rules and skills of
subdirectories once a file there is touched (`load: "conditional"`). Codex loads nothing below the
launch directory. When nothing is found from the launch directory, `scan`, `lint`, `budget` and the start screen name the directories that have a
harness (`sources/nested-harness`).

Plugins that a repository offers to others in `.claude-plugin/marketplace.json` or `.cursor-plugin/marketplace.json` are not analysed: the repository
does not load them itself. `lint` and the start screen say how many there are (`sources/unread-plugins`).

With `--user`, an enabled plugin is opened from its installed copy under `~/.claude/plugins/`:
skills, agents, commands, hooks and MCP servers, named `<plugin>:<name>` (MCP servers
`plugin_<plugin>_<server>`, as in session logs), in the `plugin` layer. Codex plugins are
opened the same way from `~/.codex/plugins/cache/`.

When layers define a component of the same name, the one the vendor would use gets an `overrides`
edge to the next one, and the losing ones are marked as not loaded.

Claude Code also loads the files that `CLAUDE.md` imports with `@path`, and reads `AGENTS.md` where there
is no `CLAUDE.md`. Links to skills and rules are followed inside the repository; links and imports that
are not read are reported by `dz lint`.

`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `COPILOT_HOME`, `OPENCODE_CONFIG_DIR` and, for OpenCode, `XDG_CONFIG_HOME` move the directory of the vendor; the first
takes `~/.claude.json` along. An adapter names its variable, or a list of them with the strongest first, in `homeVariable`, the core puts the place into `RepoRef.movedHome`, and the helpers for the home
(`readHomeText`, `walkHome`, `homeSpot`) find the files there. In the IR they keep their usual path, `~/.codex/config.toml`, so the
result and the closed files are the same. `--home` stands for another machine: then the variables do not count. A vendor that also reads
the directory of another one, as Cursor does, is taken to find it in the new place; whether it does was not checked. The variables are read from the
environment of Daedalyze, so one that a vendor gets in another way (`env` in the settings of Claude Code) is not seen.

Known gaps: managed settings of Claude Code that are not files (the claude.ai console, a macOS
profile, the Windows registry); requirements of Codex that are not
files (the cloud, a macOS profile), managed settings of Copilot that are not files (the Windows registry, a macOS
profile, those of the server); further directories of Copilot from `COPILOT_CUSTOM_INSTRUCTIONS_DIRS` and
`COPILOT_SKILLS_DIRS`. Nodes defined in TOML
point at the whole file (`ext.rangePrecision: "file"`).

Codex runs a hook of the user, a project or a plugin only after a review with `/hooks`, and keeps a hash of the hook in
`[hooks.state]` of the user's `config.toml`. `ext.approval` of a hook tells how that stands: `given`, `missing`, `changed` since the review, or
`unknown`. It is `unknown` without `--user`, and for a reviewed hook of a plugin, since Codex also compares the files of the plugin. Hooks of the organization
need no review. The hash is compared with what Codex 0.166 and 0.180 compute (`test/reality/hook-hashes.json`).

Codex reads `.codex/` of every directory from the root to the launch directory. Hooks of all of them run. An MCP
server defined in several is merged key by key: the node at the closest file has the values in force and lists the
files in `ext.mergedFrom`. Of agents with one name the closest wins. A `hooks.json` that Codex drops as a whole (not
plain JSON, or a key besides `hooks` and `description`) is reported by `dz lint`. With
`--user`, `~/.codex/` comes before them, the system directory before that, and `managed_config.toml` after all; what
`requirements.toml` forbids is kept as not loaded (`managed-mcp`, `managed-hooks-only`), and the trust set in the configs outside the project counts: what
Codex leaves out of a project that is not trusted is kept as not loaded (`untrusted`). A project without an entry is
taken as trusted, since Codex asks at the first start.

The Codex column is compared with a real Codex, its prompt and the hooks and MCP servers it reports: `packages/adapter-codex/test/reality` holds example
repositories and what Codex 0.166 and 0.180 made of them. Record a new version with
`scripts/codex-context.ts`, best in a container (see its head); it calls no model.

Copilot CLI reads the files of other tools as well as its own, so nearly every repository has something for it. The
adapter therefore counts it as a tool of the repository only when a file is written for it: `.github/copilot-instructions.md`,
`.github/mcp.json`, something in `.github/instructions`, `agents`, `skills` or `hooks`, or `.github/copilot/settings.json`.
Otherwise it stands apart: `dz scan` names it, `dz budget --vendor copilot-cli` counts its context, and findings,
Structure and `dz optimize` leave it out. A custom source with `usedBy: [copilot-cli]` brings it in too.

The Copilot column is compared with the real CLI 1.0.129 (`packages/adapter-copilot-cli/test/reality`, recorded by
`scripts/copilot-context.ts` in a container without a network; a stand-in answers for the model). Where the documentation is
silent or contradicts itself, the recording decides:

- A file that CLAUDE.md imports with `@AGENTS.md` is in the context twice, since Copilot also loads AGENTS.md by itself. Of
  files with the same text one loads. Imports with an absolute path or `~/` are not followed.
- Patterns of `applyTo` and `paths` start from the root of the repository, also in nested directories.
- For skills the place counts before the directory: one in `.github/skills` of the root beats one of the same name in
  `.claude/skills` of the launch directory. Skills and agents below the launch directory are never found.
- A skill whose header YAML refuses, such as a description with an unquoted colon, does not load; `dz lint` reports it.
- What a hook prints reaches the model only as JSON with `additionalContext`.
- By strength, skills come from the repository, the `skillDirectories` it sets, `~/.copilot/skills`, `~/.agents/skills`,
  plugins, the `skillDirectories` of the user, and then the commands. Of agents those of the user are the strongest, of MCP
  servers those of plugins, then the repository, then the user. A server that is switched off keeps its name: a weaker one
  of the same name does not start either.
- An agent of a plugin is always `<plugin>:<file>`. A skill gets the plugin in front of its name only when two plugins have
  one of the same name.
- `disableAllHooks` works in the settings of the repository, there also for hooks of the user and of plugins. In
  `~/.copilot/settings.json` it is documented, but `copilot -p` 1.0.129 runs the hooks all the same.
- `strictPluginOnlyCustomization` with `mcp` leaves no server at all, not even those of plugins, and an unknown word in its
  list counts as all categories.

`~/.copilot/config.json` holds the account next to the list of installed plugins, so it is not opened, and neither are
`providers.json`, `permissions-config.json`, the stores of MCP keys, logs and sessions. Two things follow. A plugin installed
without a marketplace counts as on, also after `copilot plugin disable` (`ext.enabledOrigin: "unknown"`). Of two plugins with
an MCP server of one name the one listed last in `enabledPlugins` counts, where Copilot takes the one installed last.

Editing writes to the files Copilot reads, also to those it shares with other tools: a skill removed from
`.claude/skills` is gone for Claude Code too. New skills, agents and instructions go into `.github/`. Copilot has no
commands of its own, so none are created. Patterns are written as `applyTo`, or as `paths` where the file has that.

The log of a session is no documented file format; the import is checked with logs that 1.0.129 wrote (`fixtures/traces/copilot-cli`):

- Hooks are logged by event. One entry says that the hooks of `preToolUse` were due for a call of `bash`, not which hooks
  those were, and it is there even when no `matcher` fits. Coverage takes it for a run of every hook that is switched on and
  whose event and matcher fit. Which of several blocked a call is not known, so such a block counts for none of them.
- `PreToolUse` and `PermissionRequest` in the spelling of Claude Code may name tools as Claude Code does (`Edit` for `edit`).
  In other events only the names of Copilot match, so a `PostToolUse` hook for `Edit` never runs, and coverage shows that.
- `/release` in `copilot -p` is plain text: no skill is loaded, and none is logged.
- An agent chosen with `--agent` for the whole session is not counted as used.
- When Copilot stands apart, its sessions are listed, and what they use of the files of other tools is not reported as
  missing. Coverage has no lines for it.

Not covered: servers and hooks in the header of an agent, instructions switched off with `/instructions`, and whether the
folder is trusted, without which servers and hooks do not start.

A running session of Copilot CLI that crashed is gone from Live at once. Only where no lock file was ever seen does the log
decide, so a session that was killed there may be listed for up to two minutes. A dialog of an MCP server is not logged:
such a session reads as busy.

Cursor is called Grok Build since 2026-11-30. The adapter is for the editor; `grok`, its terminal program, has rules of its own
and is not covered. Like Copilot CLI, Cursor counts as a tool of the repository only when a file is written for it (something in
`.cursor/rules`, `skills`, `agents` or `commands`, `.cursor/hooks.json`, `.cursor/mcp.json`, `.cursorrules`). Otherwise it stands apart, and
`dz budget --vendor cursor` shows what it would load.

The Cursor column comes from the documentation of December 2026 and, where that is silent, from the code of `cursor-agent` 2026.12.23.
**Nothing in it was compared with a running Cursor**, since that needs an account.

- A rule (`ext.applies`) loads at start with `alwaysApply: true`, with a matching file with `globs`, and when the model asks for it with a
  `description` alone, which is listed at start. Without any of them only a mention brings it in. A pattern such as `*.ts` matches files of
  the root only; `**/*.ts` matches all. A `.md` file there and a rule without a header do not load, and `dz lint` says so.
- The header of a rule is read line by line where YAML refuses it: `globs: **/*.ts` without quotes is common and works in Cursor.
- Of files with the same text (`AGENTS.md` next to a `CLAUDE.md`) one loads. Only the first 100 KB of each load. `@file` stays as it is written:
  nothing is imported.
- Rules, `AGENTS.md` and skills of a directory below the launch directory count for the files in it.
- A skill is called by its directory. The same path below two of the folders is one skill, in the order of the table; otherwise skills with one
  name stand next to each other. Agents and MCP servers of the project win over those of the user.
- All hooks run. Those of Claude Code for `Notification` and `PermissionRequest` have no counterpart in Cursor and never run.

Where the editor and `cursor-agent` differ, the editor counts: `cursor-agent` does not read `~/.cursor/agents`. Which of two commands with one name
wins is taken from `cursor-agent` (the user's, then `.cursor/`), since the documentation does not say.

Not in files, so not known, which `dz scan`, `dz budget` and the Context screen say (`notInFiles` of the adapter): rules set in the app, rules, hooks and
servers of a team, plugins from a marketplace, and what is switched off in the app. The setting "Include Third-Party Plugins, Skills, and
Other Configs" is taken as on, which is the default; without it nothing from `.claude/`, `.codex/` and `.grok/` loads.

Editing follows the documentation as well; **no running Cursor has read the result**.

- New rules, skills, subagents and commands go into `.cursor/`, a file for one directory is its `AGENTS.md`. Skills, subagents, commands, hooks and
  servers are put into the launch directory. What Cursor shares with other tools is changed where it stands, for them as well.
- A rule with paths gets `globs` and `alwaysApply: false`, one with a description alone `alwaysApply: false`, any other `alwaysApply: true`. Without
  its paths a rule loads always. Only the lines of the changed keys are written, `globs` without quotes, as the documentation shows it.
- Cursor has no list of tools for a subagent, only `readonly`. The list `Read, Grep` stands for it, and every other one is refused.
- A hook goes into `.cursor/hooks.json` under Cursor's name of the event (`preToolUse`), and is refused at events Cursor does not have. A matcher is written
  as given: Cursor calls its shell `Shell`, not `Bash`, and the preview says when a matcher fits no tool. Hooks at events that others do not have,
  such as `beforeShellExecution`, are not carried over to them.
- Variables of an MCP server are written as `${env:NAME}` and carried over to others as `${NAME}`. A server with `${workspaceFolder}` or another
  variable of the editor is not carried over.

Permissions: `terminalAllowlist` and `mcpAllowlist` of `.cursor/permissions.json` and the `type` of `.cursor/sandbox.json` count for the policy and for
`dz snapshot`, with `--user` also those of `~/.cursor`. Whether they take effect is up to the Run Mode, which is set in the app or by the team, and there
is no list of what is forbidden, so the files never prove that something is not allowed. The sentences in `autoRun` are not judged.
`.cursor/cli.json` belongs to `cursor-agent` alone and is no longer documented, so it is not read.

Known gaps: `.cursorignore`, since the documentation does not say whether it hides rules and skills too; `.grok/rules` and `.grok/AGENTS.md`, which the code can read
behind a switch and the documentation does not name; whether patterns of a nested rule start at its directory (taken as yes); which rules
reach a subagent (shown as assumed). Its sessions are not read: see
[the specification](SPEC.md#cursor-sessions-and-runs-research).

OpenCode is in use in two versions, `opencode-ai` 1 and `@opencode/cli` 2. They read the same files and load them in different ways, and nothing in
a repository says which one it is used with. The newer one is taken unless `.daedalyze/config.yaml` says otherwise:

```yaml
versions:
  opencode: 1 # or 2, the default
```

OpenCode counts as a tool of the repository when it has an `opencode.json(c)` or agents, commands, skills, plugins or tools in `.opencode/`. A
repository with only `AGENTS.md`, `CLAUDE.md`, `.claude/skills` or `.agents/skills` stands apart, as with Copilot CLI and Cursor. It is counted in

- with `--user`, when the person has set OpenCode up in `~/.config/opencode` or `~/.opencode`: that loads in every repository,
- when `.daedalyze/config.yaml` says `usedBy: [opencode]`, which works for each of these tools.

In both cases it only borrows the files, so drift and scenario runs leave it out unless asked. A tool with sessions of the repository in its logs that is
not counted in is named by `dz scan` and the UI, with the number of sessions. The logs decide nothing else: they are of one machine.

The OpenCode column is compared with 1.19.6 and 2.6.7 (`packages/adapter-opencode/test/reality`, recorded by `scripts/opencode-context.ts`; a stand-in
answers for the model, and nothing of the account or the home of the person is used). What differs between the two:

|                            | Version 1                                                                         | Version 2                                                     |
| -------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `CLAUDE.md`                | only where there is no `AGENTS.md` on the way up to the root                      | in every directory that has no `AGENTS.md`                    |
| Above the repository       | nothing                                                                           | up to the home, with `--user`                                 |
| `.opencode` of directories | the one of the root is the strongest                                              | the one of the launch directory is the strongest              |
| The name of a skill        | `name` of its header; without one it does not load                                | its directory                                                 |
| Two skills with one name   | any of them, another one with every start (`ext.winner: "random"`)                | the last place wins                                           |
| An agent without a `mode`  | the model may start it                                                            | only a person may choose it; `dz lint` says so                |
| Subagents                  | hear of other agents only when a permission rule speaks of `task`; one level deep | hear of the other agents; two levels deep                     |
| An MCP server in two files | merged key by key                                                                 | the strongest file gives all of it                            |
| MCP servers in the context | all definitions of their tools                                                    | the name of the server only, unless it says `codemode: false` |
| A value of the wrong type  | OpenCode does not start                                                           | the component is left out                                     |
| Plugins                    | functions that return hooks                                                       | `setup` with `ctx`; also directories                          |

The same in both:

- Relative paths in `instructions` and `skills` start in the launch directory, not in the directory of the config. An address is not opened.
- `@file` in instructions stays as it is written. `.claude/agents`, `.claude/commands` and `.mcp.json` are not read.
- All definitions of an agent go together, field by field (`ext.mergedFrom`). A text that comes from `{file:./x.md}` is counted.
- The model hears of no command; commands are the user's alone.
- Skills and subagents that the permissions deny to an agent are not in its context.
- Hooks are code of a plugin, which is never run. They are looked up in its text by the names OpenCode knows (`ext.eventsFrom: "text"`), so a plugin that
  builds them in another way shows as one hook without a known event.

Not in files, so not known, which the same places say as for Cursor: settings an organization keeps with the OpenCode account, instructions and skills
given by an address, and what plugins add from code or a package.

Known gaps: the settings of a project that version 2 keeps in `~/.config/opencode/project/`; in version 1 `OPENCODE_CONFIG_DIR` adds a directory, and here
it takes the place of the usual one; `OPENCODE_CONFIG` and `OPENCODE_CONFIG_CONTENT`; managed settings in a macOS profile; the code of
plugins from npm.

Its sessions, of both versions:

- All are in one SQLite file, `opencode.db` in `~/.local/share/opencode`; `XDG_DATA_HOME` and `OPENCODE_DB` count. It also holds tokens, so only the
  tables of the sessions are read, by the names of their columns. It is opened read-only and leaves no files next to it.
- A session of version 1 that version 2 has taken over counts once, for the version that wrote to it last.
- The log of a call to an MCP server has only the name of the tool, `<server>_<tool>`. The server is told by the names in the config of today.
- Not logged: which hooks ran, that a session waits for a permission, and commands, which look like a prompt.
- Nothing says that a session is open. One that was written to in the last 2 minutes is listed as running, and one in the middle of its work for 30.

Its scenario runs use version 2, whichever the user has; [Testing](TESTING.md) has the keys and the names of tools. Rules in the header of an agent are
stronger than the tool lists of a scenario.

What is written for OpenCode, tried with both versions:

- Skills go to `.opencode/skills/<name>/SKILL.md`, agents and commands to `.opencode/agents` and `.opencode/commands`, an MCP server into the config that
  is there, or a new `opencode.json`. What a config defines is changed in place, with its comments and trailing commas.
- A new agent gets `mode: subagent`, without which version 2 would not offer it to the model.
- The tools of an agent are a list of permission rules, `"*": deny` and then `allow` for each one, which both versions read. An agent with
  other rules of its own is not changed: that would drop what somebody decided.
- A model is named with its provider, `anthropic/claude-opus-5-6`.
- Refused, with the reason: hooks, which are code of a plugin; path patterns for an instruction; a local layer, which OpenCode does not have; a text
  that is in the file `{file:…}` names.

Codex itself does not tell some things, so no adapter can show them: when a running session waits for a permission or an
answer, when hooks run, and which directory an open session belongs to before its first prompt. Coverage lists hooks of
Codex as not observable. On macOS nothing tells whether a lock is held: a session that crashed may be listed for up to 30
minutes, and one without news for longer disappears until it goes on.

## Writing an adapter

1. Create `packages/adapter-<vendor>` that depends on `@daedalyze/adapter-kit` and
   `@daedalyze/ir`.
2. Export a `HarnessAdapter`. `detect` and `parse` must only read files: no hooks, plugins or MCP
   servers are ever started. `traceSources`/`importTrace` add session logs, `liveSessions`/`followTrace`
   running sessions, and `traceGaps` says what the vendor does not log. A vendor that logs the event of its hooks
   and not each hook sets `builtins.hookRuns`; `headless` lets the
   runner start the vendor CLI in its sandbox.
3. Add the vendor's files to `fixtures/basic/repo` (or add a new fixture).
4. Add a test that calls `conformanceSuite(adapter, { fixture })` (and `traceConformanceSuite` for
   logs), run `pnpm test:update` once and review the generated golden output by hand.

Rules the suite enforces: the IR satisfies the schema, node ids are unique and start with
`<vendor>:<kind>:`, every node points at an existing file and a line range inside it, edges only
join existing nodes, parsing is deterministic, and the result equals the golden IR.

Dependency rules:

- `ir` depends on nothing but Zod; `adapter-kit` depends on `ir`; adapters on `ir` and
  `adapter-kit` only.
- `engine`, `store` and `runner` depend on `ir` and `adapter-kit`, never on a concrete adapter.
- `server` and `cli` wire concrete adapters to the rest.
