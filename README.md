<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-header-dark.svg">
    <img src="docs/assets/readme-header-light.svg" alt="Daedalyze · Harness DevTools" width="640">
  </picture>
</p>

<p align="center">
  Design · Analyze · Evolve · Debug · Adapt · Launch your agent harnesses — across any vendor.
</p>

_Named after Daedalus, the mythical master craftsman who built the Labyrinth._

Daedalyze is open-source tooling to see, measure, test and edit an agentic harness: the
instructions, rules, skills, agents, hooks and MCP servers that a coding agent loads. One headless
engine, thin IDE shells, one adapter per vendor (Claude Code and Codex today). The command is
`daedalyze`, with the short alias `dz`; packages are named `@daedalyze/*`.

It answers three questions about a harness:

- **What is in it, and what does it cost?** An inventory by vendor, layer and load mode; the
  context every agent loads at session start, in tokens; lint findings; the component graph; the
  differences between the vendors configured in one repository.
- **What do sessions actually use?** Past session logs are imported (sizes and digests only, never
  prompt text) and bound to the config: which components were used, which never, which are
  unknown.
- **Does it behave as intended?** Scenarios with deterministic graders run the real vendor CLI on
  a copy of the repository in a Docker sandbox, or grade a past session without running anything.

## Install

Requires Node 22.13 or later. Docker is needed only for `daedalyze run`.

```sh
npm install -g @daedalyze/cli   # commands: daedalyze, or dz for short
dz scan                         # what the harness of the current repository contains
dz ui                           # the web UI in your browser, on 127.0.0.1
```

Or without installing: `npx @daedalyze/cli scan`. The GitHub Action that reports lint findings
and the budget change of a pull request is described in [`action/README.md`](action/README.md).
The VS Code extension is `daedalyze.daedalyze-vscode` on the VS Code Marketplace, from 0.1.1 on. For
Cursor, Windsurf and VSCodium take its `.vsix` from the
[GitHub releases](https://github.com/naruhin/daedalyze/releases). The
[JetBrains plugin](shells/jetbrains/README.md) is in review at the JetBrains Marketplace; until then
it is built from the sources.

## Status

0.1.x is a public preview. The CLI output with `--format json` is versioned by
`formatVersion`; the library APIs of `@daedalyze/*` may change between minor versions before
1.0. Changes are listed in [`CHANGELOG.md`](CHANGELOG.md).

| Phase                    | State                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------ |
| 0. Foundation            | Done: IR, adapter contract, Claude Code and Codex adapters, `scan`, `lint`, `budget` |
| 1. Observability         | Done: trace import, store, coverage, drift, server, web UI, GitHub Action, VS Code   |
| 2. Testing               | All steps built; real runs on Claude Code; Codex runs pending                        |
| 3. Editing and library   | Not started                                                                          |
| 4. Builder and JetBrains | JetBrains plugin built, in review at the Marketplace; no builder yet                 |

Progress, open checks and decisions are logged in [`docs/PROGRESS.md`](docs/PROGRESS.md); the
specification is [`docs/SPEC.md`](docs/SPEC.md). To build from the sources or
contribute, see [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Commands

```sh
# See and measure
dz scan   [path]             # inventory by vendor, kind and load mode, with token estimates
dz lint   [path]             # static findings; --format text|json|sarif, --fail-on error|warn|info|never
dz budget [path]             # context at session start for the main agent and every agent
dz budget [path] --base main # change against a git ref, per vendor, agent and component
dz drift  [path]             # components that differ between the vendors; --all, --fail-on
dz graph  [path]             # --format json|dot|mermaid, --rules to include rule nodes

# Past sessions
dz trace import [path]       # import Claude Code and Codex session logs of the repository
dz trace list [path]         # imported sessions, newest first
dz trace show <id> [path]    # timeline of one session
dz coverage [path]           # which components the sessions used; unknown components

# Running sessions (Claude Code)
dz live [path] --list        # sessions running now in the repository
dz live [path]               # follow one: tools, skills, agents, hooks and tokens as they come
dz live [path] --new         # wait for the next session; --session <id> picks a running one

# Test
dz dataset validate [path]           # check scenario files against the format and the harness
dz dataset grade <scenario> --session <id> [--turn N]   # grade a past session, no agent run
dz dataset import <file.jsonl|csv>   # add scenarios from a file
dz dataset mine [path]               # propose scenarios from prompts of past sessions
dz dataset generate [path]           # a model writes positive and negative cases per component
dz dataset accept <proposals.yaml>   # move accepted proposals into the dataset
dz rules [path]                      # status of each rule over stored runs
dz rules suggest [path]              # a model proposes a check per rule without one
dz rules accept <proposals.yaml>     # move accepted checks into .daedalyze/rules
dz run [path] --dry-run              # plan, cost estimate and sandbox check; runs nothing
dz run [path] --runs 1 --max-cost 1  # run scenarios in Docker and grade them
dz run [path] --ablate <component>   # also run them without a skill, rule, agent, hook...
dz coverage [path] --source runs     # scenario × component over stored runs; vendor scores
dz runs [path]                       # stored batches of runs
dz runs compare [path]               # did a repeat run give the same scores? --tolerance 0.25

# Serve and report
dz serve [path]              # local server: HTTP and WebSocket on 127.0.0.1, or --stdio
dz ui [path]                 # the same server, opens the web UI
dz report [path] --base main # lint, budget change and drift for a pull request; markdown|json, --sarif
```

Common options: `--launch <dir>` (the directory the vendor CLI starts in), `--user` (also read the
user layer and the managed layer of this machine), `--home <dir>` (another home directory for the
user layer; leaves the managed layer out), `--format json` (versioned by `formatVersion`). Exit codes:
0 ok, 1 findings or failing scenarios, 2 a partial run (a cost limit or Ctrl+C stopped it),
3 configuration or usage error.

The web UI (`dz ui`, the VS Code extension and the JetBrains plugin) has these screens: **Context** (what each agent
carries at session start and what of it is used), **Structure** (the whole harness as a
graph folded into groups: vendor, kind, folders; open a group to see what is inside. It draws
what each agent loads, may invoke and may delegate to, plugins and file references: orange links
were used in the sessions, blue ones are set by the config, dashed grey ones are only possible),
**Usage map** (agents, components in the same groups, sessions; wires and rows coloured from blue to red by the
tokens they put into contexts or by uses, so the hot spots of the harness stand out; dashed wires
are dead weight), **Sessions** and one session, **Vendors**,
**Tests**, **Rules** and **Live** (a session running now on the graph of its harness: every call as
it is logged, nodes that grow with the tokens they add, failures and denials, a feed and what the
context is made of; it only reads the log and stores nothing; an ended session can be replayed with
pause, rewind and speed).

## Testing a harness

Scenarios live in `.daedalyze/scenarios/<dataset>/*.yaml` of the analysed repository. Field and
grader names follow the native evals of Claude Code plugins, so cases convert both ways; unlike
those, the whole project harness is under test, not one plugin.

```yaml
prompt: Review the changes in src/billing and say whether they can be merged.
fixture: fixtures/billing-change # laid over the copy of the repository
vendors: [claude-code, codex] # default: every vendor of the repository
runs: 3
max_turns: 20
timeout_seconds: 300
max_cost_usd: 1.00
allowed_tools: [Read, Grep, Glob, "Bash(npm test *)"]
expect:
  - agent_spawned: code-reviewer
  - skill_invoked: security-checklist
  - tool_order: { before: "Bash(npm test *)", after: Edit }
  - not: { skill_invoked: release-notes }
```

Deterministic graders: `tool_used`, `tool_order`, `skill_invoked`, `agent_spawned`, `hook_fired`,
`instruction_loaded`, `regex`, `file_exists`, `budget`, `not`. Each gives pass, fail or unknown;
unknown means the evidence is missing (an imported log has no tool inputs or reply text) and is
left out of the score. The run score is the weighted share of graders passed; a scenario passes
when its mean score reaches `--threshold` (default 1). `regex` and `judge` look at a `target`:
`last_message` (default), `trace`, `files` (paths of created files, no contents), a file
(`{ source: file, path }`) or `changed_files` (the contents of every file the run created or
changed). A run the vendor CLI stopped at its cost limit gets no score and marks the batch partial.

Rule checks live in `.daedalyze/rules/<name>.yaml`: `rule` (a fragment of the rule's text, or its
id), optional `vendors` and `applies` (the check counts only in runs where this passes) and
`check` (any grader). Every run records, for each rule of its vendor, whether it was in the
context and how its checks fared; `daedalyze rules` turns that into a status per rule: holds,
violated, not loaded, unchecked, not applied or untested. A scenario can name a check with
`rule: <name>`.

`run --ablate <component>` runs every planned scenario a second time in a copy of the repository
without that component (a node id, a name, or a fragment of a rule's text), and reports the mean
score with and without it. A rule whose checks also pass without it is reported as redundant.
Each component doubles the cost of the runs, so pick them one at a time.

`coverage --source runs` reads the newest batch of baseline runs per scenario and vendor. A
component is expected when a grader names it (`skill_invoked`, `agent_spawned`, `hook_fired`,
`instruction_loaded`, `tool_used` of an MCP server's tool); the report says, for each, whether it
fired in those runs, lists the components no scenario expects (a gap in the dataset, not in the
harness) and compares the vendors' scores. The **Tests** and **Rules** screens of the UI show the
same data with the commands to copy; runs start from the CLI.

```yaml
# .daedalyze/rules/tests-before-commit.yaml
rule: run npm test before every commit
applies: { tool_used: "Bash(git commit *)" }
check: { tool_order: { before: "Bash(npm test *)", after: "Bash(git commit *)" } }
```

`judge` (`llm`) asks a pinned model (`claude-opus-5-5`) whether the reply, a file or the list of
created files meets a PASS/FAIL criterion: two votes, a third when they disagree, the majority
decides. Texts over 8000 characters are not judged. The judge runs the `claude` CLI on your
machine with your own login, in an empty directory with tools off; its cost counts toward the
limits. `--no-judge` leaves these graders unknown.

`rules suggest` asks the same model for a check per rule without one: it sends the text of the rules
and writes proposals for `rules accept`. `dataset generate` asks it, one call per skill, agent or rule of the project layer,
for cases that should and should not use it. It sends names and descriptions of skills and
agents, the text of the rules asked for and up to 200 file paths (no contents; `--no-paths`),
shows that before it starts, and writes proposals for `dataset accept`.

`daedalyze run`:

- Copies the working tree (with uncommitted changes, without `.git` and `node_modules`) for every
  run; the original is never touched.
- Shows the plan and a cost estimate from past runs, and starts only after `y` or `--yes`.
  `--max-cost` (per batch) and `max_cost_usd` (per scenario) stop new runs once reached.
- Starts the vendor CLI in Docker. Each run gets an empty home directory, an internal network
  whose only way out is a proxy that allows HTTPS to the vendor API, and its credentials through
  the environment, never on a command line.
- Replaces every MCP server of the harness with a mock of the same name, or switches it off when
  there is no mock. Mocks are `.daedalyze/mocks/<server>.yaml` (tools and canned responses, picked
  by a regex over the call's arguments) or a scenario's `mocks`; the plan lists both groups.
- Keeps `.daedalyze/` out of the working copy, so the agent cannot read scenarios or mock answers.
- Credentials come from the environment: `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` for
  Claude Code, `CODEX_API_KEY` or `OPENAI_API_KEY` for Codex. Codex enforces no turn limit and no
  tool lists and reports no cost; the plan says so.
- Stores events (sizes and digests), verdicts, cost and time in `runs.sqlite`; never the reply,
  the transcript or tool inputs.

## Privacy and safety

- Adapters only read files. Hooks and plugins of the analysed repository run only inside the
  Docker sandbox of `daedalyze run`, which is what that command tests. Its MCP servers never run:
  mocks replace them.
- Trace import keeps sizes, digests, names and paths, never the text of prompts or tool results.
  `~/.claude.json` is read only for MCP server entries, with values redacted.
- `dataset mine` reads prompt text from the vendor logs, redacts keys, tokens, credentials and
  e-mail addresses, and writes proposals to `.daedalyze/proposals/` with a `.gitignore` next to
  them. Nothing enters a dataset until you accept it.
- No telemetry. Network use is opt-in: `--tokens api` (sends the counted files to the Anthropic
  count-tokens endpoint), the agent runs and judge votes of `daedalyze run`,
  `dataset generate` and `rules suggest`. Each says what it sends and asks first.
- The local server listens on loopback only and requires a one-time session token.

Token counts are local by default (`o200k_base`, an approximation that runs low for Claude).
Caches live in the user cache directory (`$XDG_CACHE_HOME`, `%LOCALAPPDATA%` or `~/.cache`, then
`daedalyze/`): `tokens.json` and `store.sqlite` (imported sessions, can be deleted). Run results
cost money and cannot be rebuilt, so `runs.sqlite` lives in the user data directory
(`$XDG_DATA_HOME`, `%APPDATA%`, `~/Library/Application Support` or `~/.local/share`, then
`daedalyze/`); an older one in the cache directory moves there on first use. `--store` and
`--run-store` override the files.

## Packages

| Package                          | What it is                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `@daedalyze/ir`                  | Zod schemas of the Harness IR and of trace events, exported as JSON Schema                     |
| `@daedalyze/adapter-kit`         | The `HarnessAdapter` contract, parsing helpers, default context resolution, conformance suites |
| `@daedalyze/adapter-claude-code` | Config, context, session logs and the headless CLI of Claude Code                              |
| `@daedalyze/adapter-codex`       | Config, context, rollouts and the headless CLI of Codex                                        |
| `@daedalyze/adapter-custom`      | IR from a neutral layout (e.g. `.ai/`) described in `.daedalyze/config.yaml`                   |
| `@daedalyze/engine`              | Token counting, context budget, lint rules, SARIF, graph export, binding of logs to the config |
| `@daedalyze/store`               | Imported sessions and run results in SQLite (`node:sqlite`)                                    |
| `@daedalyze/runner`              | Scenario format, datasets, graders, mining, the runner and its Docker sandbox                  |
| `@daedalyze/server`              | JSON-RPC over stdio, HTTP and WebSocket for the UI and the IDE shells                          |
| `@daedalyze/cli`                 | The `daedalyze` command                                                                        |
| `@daedalyze/ui`                  | The web UI: one React bundle for the browser, VS Code and JetBrains IDEs                       |
| `daedalyze-vscode`               | The VS Code extension (`shells/vscode`)                                                        |
| `daedalyze-jetbrains`            | The JetBrains plugin (`shells/jetbrains`, Kotlin)                                              |
| `@daedalyze/action`              | The GitHub Action (`action/`): lint, budget change and drift of a pull request                 |

Fixtures, each with `repo/` and golden output in `expected/`:

- `basic`: a small repository configured for both vendors.
- `workspace`: several projects with their own `.claude/` and a fake home directory (`home/`)
  for the user layer, including decoy files the adapters must never read.
- `custom-spec`: a synthetic `.ai/` layout read by the `custom` adapter.
- `traces/claude-code`, `traces/codex`: synthetic session logs of each vendor (current and old
  formats) and the golden events.

## What the adapters read today

|               | Claude Code                                                                                     | Codex                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Instructions  | `CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/**/*.md` (`paths` frontmatter)                   | `AGENTS.md`, `AGENTS.override.md`, one per directory                          |
| Rules         | requirement-like top-level list items (see "Rule selection" in the spec)                        | same                                                                          |
| Agents        | `.claude/agents/**/*.md`                                                                        | `.codex/agents/*.toml`                                                        |
| Skills        | `.claude/skills/*/SKILL.md`                                                                     | `.agents/skills/*/SKILL.md`                                                   |
| Commands      | `.claude/commands/**/*.md`                                                                      | not read                                                                      |
| Hooks         | `.claude/settings.json`, `.claude/settings.local.json` of the launch directory                  | `.codex/hooks.json`, `[hooks]` in `.codex/config.toml`                        |
| MCP servers   | `.mcp.json` of the launch directory; with `--user`, `~/.claude.json` (redacted)                 | `[mcp_servers]` in `.codex/config.toml`                                       |
| Plugins       | `enabledPlugins`; with `--user`, contents of enabled installed plugins                          | with `--user`, `[plugins]` in `config.toml` and contents of installed plugins |
| User layer    | `~/.claude`: CLAUDE.md, rules, skills, agents, commands, settings                               | `~/.codex/config.toml`: plugins only                                          |
| Managed layer | with `--user`: CLAUDE.md, skills, agents, `managed-settings.json` and `.d/`, `managed-mcp.json` | not read                                                                      |
| Session logs  | `~/.claude/projects/<repo>/`, with subagent logs                                                | `~/.codex/sessions/`, matched by working directory                            |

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

In the browser a click on a file copies its path. To open files instead, choose an editor under
Settings → Open files in (VS Code, Cursor, Windsurf, Zed, a JetBrains IDE).

Known gaps: managed settings of Claude Code that are not files (the claude.ai console, a macOS
profile, the Windows registry) and `CLAUDE_CONFIG_DIR`; the rest of the Codex user layer, admin
skills, managed requirements and `.codex/` of intermediate directories. Nodes defined in TOML
point at the whole file (`ext.rangePrecision: "file"`).

## Writing an adapter

1. Create `packages/adapter-<vendor>` that depends on `@daedalyze/adapter-kit` and
   `@daedalyze/ir`.
2. Export a `HarnessAdapter`. `detect` and `parse` must only read files: no hooks, plugins or MCP
   servers are ever started. `traceSources`/`importTrace` add session logs; `headless` lets the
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

## Development

From the sources, with pnpm 10 or later:

```sh
pnpm install
pnpm dz <command>   # the CLI from the TypeScript sources, e.g. pnpm dz scan path/to/repo
pnpm check          # typecheck + lint + tests; run before every change is finished
pnpm test           # tests only
pnpm test:update    # rewrite golden output after an intended change, then review the diff
pnpm schema         # regenerate packages/ir/schema/*.json after an IR change
pnpm format         # Biome formatting and safe fixes
pnpm build          # web UI, VS Code extension, GitHub Action bundle
pnpm build:packages # compile the published packages into dist/ (after pnpm build)
pnpm release:version X.Y.Z   # one version in every package, the IDE shells and the action
pnpm tsx scripts/scan.ts <repo> [--launch <dir>] [--user]   # debug dump of the merged IR
pnpm tsx scripts/log-shape.ts <session id | file.jsonl>     # structure of a session log, no content
```

How to contribute: [`CONTRIBUTING.md`](CONTRIBUTING.md). Agent instructions for this
repository are in [`AGENTS.md`](AGENTS.md). Releasing is described
in [`docs/RELEASE.md`](docs/RELEASE.md); the GitHub Action in [`action/`](action/README.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
