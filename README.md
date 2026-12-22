# DAEDALyze

**Design · Analyze · Evolve · Debug · Adapt · Launch your agent harnesses — across any vendor.**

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

## Status

| Phase                    | State                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------ |
| 0. Foundation            | Done except publishing: IR, adapter contract, Claude Code and Codex adapters, `scan`, `lint`, `budget` |
| 1. Observability         | Done except publishing: trace import, store, coverage, drift, server, web UI, VS Code, CI              |
| 2. Testing               | All steps built; real runs on Claude Code; Codex runs and the repeat-run criterion pending             |
| 3. Editing and library   | Not started                                                                                            |
| 4. Builder and JetBrains | Not started                                                                                            |

Nothing is published to npm or to the extension marketplaces yet; run everything from the
sources. Progress, open checks and decisions are logged in [`docs/PROGRESS.md`](docs/PROGRESS.md);
the specification is [`docs/SPEC.md`](docs/SPEC.md) (in Russian).

## Quick start

Requires Node 22.13 or later and pnpm 10 or later. Docker is needed only for `daedalyze run`.

```sh
pnpm install
pnpm check                      # typecheck + lint + tests
pnpm dz scan  path/to/repo      # what the harness of a repository contains
pnpm build && pnpm dz ui path/to/repo   # the web UI in your browser, on 127.0.0.1
```

`pnpm dz <command>` runs the CLI from the TypeScript sources.

## Commands

```sh
# See and measure
pnpm dz scan   [path]             # inventory by vendor, kind and load mode, with token estimates
pnpm dz lint   [path]             # static findings; --format text|json|sarif, --fail-on error|warn|info|never
pnpm dz budget [path]             # context at session start for the main agent and every agent
pnpm dz budget [path] --base main # change against a git ref, per vendor, agent and component
pnpm dz drift  [path]             # components that differ between the vendors; --all, --fail-on
pnpm dz graph  [path]             # --format json|dot|mermaid, --rules to include rule nodes

# Past sessions
pnpm dz trace import [path]       # import Claude Code and Codex session logs of the repository
pnpm dz trace list [path]         # imported sessions, newest first
pnpm dz trace show <id> [path]    # timeline of one session
pnpm dz coverage [path]           # which components the sessions used; unknown components

# Test
pnpm dz dataset validate [path]           # check scenario files against the format and the harness
pnpm dz dataset grade <scenario> --session <id> [--turn N]   # grade a past session, no agent run
pnpm dz dataset import <file.jsonl|csv>   # add scenarios from a file
pnpm dz dataset mine [path]               # propose scenarios from prompts of past sessions
pnpm dz dataset generate [path]           # a model writes positive and negative cases per component
pnpm dz dataset accept <proposals.yaml>   # move accepted proposals into the dataset
pnpm dz rules [path]                      # status of each rule over stored runs
pnpm dz rules suggest [path]              # a model proposes a check per rule without one
pnpm dz rules accept <proposals.yaml>     # move accepted checks into .daedalyze/rules
pnpm dz run [path] --dry-run              # plan, cost estimate and sandbox check; runs nothing
pnpm dz run [path] --runs 1 --max-cost 1  # run scenarios in Docker and grade them
pnpm dz run [path] --ablate <component>   # also run them without a skill, rule, agent, hook...
pnpm dz coverage [path] --source runs     # scenario × component over stored runs; vendor scores
pnpm dz runs [path]                       # stored batches of runs
pnpm dz runs compare [path]               # did a repeat run give the same scores? --tolerance 0.25

# Serve and report
pnpm dz serve [path]              # local server: HTTP and WebSocket on 127.0.0.1, or --stdio
pnpm dz ui [path]                 # the same server, opens the web UI (after pnpm build)
pnpm dz report [path] --base main # lint, budget change and drift for a pull request; markdown|json, --sarif
```

Common options: `--launch <dir>` (the directory the vendor CLI starts in), `--user` with
`--home <dir>` (read the user layer), `--format json` (versioned by `formatVersion`). Exit codes:
0 ok, 1 findings or failing scenarios, 2 a partial run (a cost limit or Ctrl+C stopped it),
3 configuration or usage error.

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

`dataset generate` asks the same model, one call per skill, agent or rule of the project layer,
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
  count-tokens endpoint), the agent runs and judge votes of `daedalyze run`, and
  `dataset generate`. Each says what it sends and asks first.
- The local server listens on loopback only and requires a one-time session token.

Token counts are local by default (`o200k_base`, an approximation that runs low for Claude).
Caches and stores live in the user cache directory (`$XDG_CACHE_HOME`, `%LOCALAPPDATA%` or
`~/.cache`, then `daedalyze/`): `tokens.json`, `store.sqlite` (imported sessions, can be deleted)
and `runs.sqlite` (run results). `--store` and `--run-store` override the files.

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
| `@daedalyze/ui`                  | The web UI: one React bundle for the browser and VS Code                                       |
| `daedalyze-vscode`               | The VS Code extension (`shells/vscode`)                                                        |
| `@daedalyze/action`              | The GitHub Action (`action/`): lint, budget change and drift of a pull request                 |

Fixtures, each with `repo/` and golden output in `expected/`:

- `basic`: a small repository configured for both vendors.
- `workspace`: several projects with their own `.claude/` and a fake home directory (`home/`)
  for the user layer, including decoy files the adapters must never read.
- `custom-spec`: a synthetic `.ai/` layout read by the `custom` adapter.
- `traces/claude-code`, `traces/codex`: synthetic session logs of each vendor (current and old
  formats) and the golden events.

## What the adapters read today

|              | Claude Code                                                                     | Codex                                                  |
| ------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Instructions | `CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/**/*.md` (`paths` frontmatter)   | `AGENTS.md`, `AGENTS.override.md`, one per directory   |
| Rules        | requirement-like top-level list items (see "Rule selection" in the spec)        | same                                                   |
| Agents       | `.claude/agents/**/*.md`                                                        | `.codex/agents/*.toml`                                 |
| Skills       | `.claude/skills/*/SKILL.md`                                                     | `.agents/skills/*/SKILL.md`                            |
| Commands     | `.claude/commands/**/*.md`                                                      | not read                                               |
| Hooks        | `.claude/settings.json`, `.claude/settings.local.json` of the launch directory  | `.codex/hooks.json`, `[hooks]` in `.codex/config.toml` |
| MCP servers  | `.mcp.json` of the launch directory; with `--user`, `~/.claude.json` (redacted) | `[mcp_servers]` in `.codex/config.toml`                |
| Plugins      | listed from `enabledPlugins`, contents not read                                 | not read                                               |
| User layer   | `~/.claude`: CLAUDE.md, rules, skills, agents, commands, settings               | not read                                               |
| Session logs | `~/.claude/projects/<repo>/`, with subagent logs                                | `~/.codex/sessions/`, matched by working directory     |

`--launch` decides what loads at start and what on demand. Claude Code loads the configuration of
the launch directory and its ancestors at start, and `CLAUDE.md`, rules and skills of
subdirectories once a file there is touched (`load: "conditional"`). Codex loads nothing below the
launch directory.

Known gaps: the Claude Code managed layer, plugin contents and `CLAUDE_CONFIG_DIR`; the Codex user
layer, admin skills, plugins and `.codex/` of intermediate directories. Nodes defined in TOML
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

```sh
pnpm check          # typecheck + lint + tests; run before every change is finished
pnpm test           # tests only
pnpm test:update    # rewrite golden output after an intended change, then review the diff
pnpm schema         # regenerate packages/ir/schema/*.json after an IR change
pnpm format         # Biome formatting and safe fixes
pnpm build          # web UI, VS Code extension, GitHub Action bundle
pnpm build:packages # compile the published packages into dist/ (after pnpm build)
pnpm tsx scripts/scan.ts <repo> [--launch <dir>] [--user]   # debug dump of the merged IR
pnpm tsx scripts/log-shape.ts <session id | file.jsonl>     # structure of a session log, no content
```

Agent instructions for this repository are in [`AGENTS.md`](AGENTS.md). Releasing is described
in [`docs/RELEASE.md`](docs/RELEASE.md); the GitHub Action in [`action/`](action/README.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
