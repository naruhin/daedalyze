# Adapters

Which files are read for each vendor, and how to write a new adapter. A layout of your own needs no new
adapter: see [Custom harness](custom-harness.md).

## What the adapters read today

|               | Claude Code                                                                                     | Codex                                                                                                   | Copilot CLI                                                                                                                                                                              | Cursor (Grok Build)                                                                                                                              |
| ------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Instructions  | `CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/**/*.md` (`paths` frontmatter)                   | `AGENTS.override.md`, `AGENTS.md` or a name of `project_doc_fallback_filenames`, one per directory      | `AGENTS.md`, `CLAUDE.md`, `.claude/CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`; `.github/instructions/**/*.instructions.md`, `.claude/rules/**/*.md` (`applyTo`, `paths`) | `.cursor/rules/**/*.mdc`, `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `.cursorrules`                                                            |
| Rules         | requirement-like top-level list items (see "Rule selection" in the spec)                        | same                                                                                                    | same                                                                                                                                                                                     | same                                                                                                                                             |
| Agents        | `.claude/agents/**/*.md`                                                                        | `.codex/agents/**/*.toml`, `[agents.<name>]` in `.codex/config.toml`                                    | `.github/agents/**/*.md`, `.claude/agents/**/*.md`                                                                                                                                       | `.cursor/agents`, `.claude/agents`, `.grok/agents` (`**/*.md`)                                                                                   |
| Skills        | `.claude/skills/*/SKILL.md`                                                                     | `SKILL.md` below `.agents/skills` and `.codex/skills`, six directories deep                             | `SKILL.md` below `.github/skills`, `.agents/skills`, `.claude/skills`                                                                                                                    | `SKILL.md` below `skills/` of `.cursor`, `.claude`, `.codex`, `.grok`, `.agents`                                                                 |
| Commands      | `.claude/commands/**/*.md`                                                                      | not read                                                                                                | `.claude/commands/*.md`                                                                                                                                                                  | `.cursor/commands/*.md`, `.claude/commands/*.md`                                                                                                 |
| Hooks         | `.claude/settings.json`, `.claude/settings.local.json` of the launch directory                  | `.codex/hooks.json`, `[hooks]` in `.codex/config.toml`                                                  | `.github/hooks/**/*.json`, `hooks` of `.github/copilot/settings*.json` and `.claude/settings*.json`, all at the root                                                                     | `.cursor/hooks.json`, `hooks` of `.claude/settings*.json`                                                                                        |
| MCP servers   | `.mcp.json` of the launch directory; with `--user`, `~/.claude.json` (redacted)                 | `[mcp_servers]` in `.codex/config.toml`                                                                 | `.mcp.json`, or `.github/mcp.json` where there is none                                                                                                                                   | `.cursor/mcp.json`                                                                                                                               |
| Plugins       | `enabledPlugins`; with `--user`, contents of enabled installed plugins                          | with `--user`, `[plugins]` in `config.toml` and contents of installed plugins                           | `enabledPlugins` of all settings; contents from `~/.copilot/installed-plugins` with `--user`, and of a marketplace in a directory of the repository always                               | with `--user`, `~/.cursor/plugins/local/*` and the enabled plugins of Claude Code                                                                |
| User layer    | `~/.claude`: CLAUDE.md, rules, skills, agents, commands, settings                               | `~/.codex`: AGENTS.md, skills, agents, hooks, MCP servers (redacted); `~/.agents/skills`                | `~/.copilot`: `copilot-instructions.md`, `instructions/`, `skills/`, `agents/`, `hooks/`, `settings.json`, `mcp-config.json` (redacted); `~/.agents/skills`                              | `~/.cursor`: skills, agents, commands, `hooks.json`, `mcp.json` (redacted); the same of `~/.claude`, `~/.codex`, `~/.grok`, `~/.agents` as above |
| Managed layer | with `--user`: CLAUDE.md, skills, agents, `managed-settings.json` and `.d/`, `managed-mcp.json` | with `--user`: `/etc/codex` (config, hooks, agents, skills), `managed_config.toml`, `requirements.toml` | with `--user`: `managed-settings.json` and `policy.d/*.json` of the system directory                                                                                                     | with `--user`: `hooks.json` of the system directory                                                                                              |
| Session logs  | `~/.claude/projects/<repo>/`, with subagent logs                                                | `~/.codex/sessions/`, matched by working directory, with subagent logs                                  | `~/.copilot/session-state/<id>/events.jsonl`, matched by working directory, subagents in the same file                                                                                   | not read                                                                                                                                         |
| Running now   | `~/.claude/sessions/<pid>.json`                                                                 | held locks in `~/.codex/thread-writer-locks/`                                                           | `~/.copilot/session-state/<id>/inuse.<pid>.lock` with a living process                                                                                                                   | not read                                                                                                                                         |

`--launch` decides what loads at start and what on demand. Claude Code loads the configuration of
the launch directory and its ancestors at start, and `CLAUDE.md`, rules and skills of
subdirectories once a file there is touched (`load: "conditional"`). Codex loads nothing below the
launch directory.

With `--user`, an enabled plugin is opened from its installed copy under `~/.claude/plugins/`:
skills, agents, commands, hooks and MCP servers, named `<plugin>:<name>` (MCP servers
`plugin_<plugin>_<server>`, as in session logs), in the `plugin` layer. Codex plugins are
opened the same way from `~/.codex/plugins/cache/`.

When layers define a component of the same name, the one the vendor would use gets an `overrides`
edge to the next one, and the losing ones are marked as not loaded.

Claude Code also loads the files that `CLAUDE.md` imports with `@path`, and reads `AGENTS.md` where there
is no `CLAUDE.md`. Links to skills and rules are followed inside the repository; links and imports that
are not read are reported by `dz lint`.

`CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `COPILOT_HOME` move the directory of the vendor; the first takes `~/.claude.json` along.
An adapter names its variable in `homeVariable`, the core puts the place into `RepoRef.movedHome`, and the helpers for the home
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

Known gaps: `.cursorignore`; permissions (`.cursor/cli.json`, `permissions.json`, `sandbox.json`); `.grok/rules` and `.grok/AGENTS.md`, which the code can read
behind a switch and the documentation does not name; whether patterns of a nested rule start at its directory (taken as yes); which rules
reach a subagent (shown as assumed). Components cannot be edited or created for Cursor, and its sessions are not read: see
[the specification](SPEC.md#cursor-sessions-and-runs-research).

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
