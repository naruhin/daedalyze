<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-header-dark.svg">
    <img src="docs/assets/readme-header-light.svg" alt="Daedalyze · Harness DevTools" width="640">
  </picture>
</p>

<p align="center">
  Design · Analyze · Evolve · Debug · Adapt · Launch your agent harnesses — across any vendor.
</p>

<p align="center">
  <b>See what your coding agents load, what they actually use, and whether it works.</b><br>
  DevTools for the harness of Claude Code, Codex and GitHub Copilot CLI: instructions, rules, skills, agents, hooks and MCP servers.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@daedalyze/cli"><img src="https://img.shields.io/npm/v/@daedalyze/cli?label=npm&color=d7263d" alt="npm version"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=daedalyze.daedalyze-vscode"><img src="https://img.shields.io/badge/VS_Code-Marketplace-d7263d" alt="VS Code Marketplace"></a>
  <a href="https://open-vsx.org/extension/daedalyze/daedalyze-vscode"><img src="https://img.shields.io/badge/Open_VSX-Registry-d7263d" alt="Open VSX"></a>
  <a href="https://plugins.jetbrains.com/plugin/37673-daedalyze"><img src="https://img.shields.io/badge/JetBrains-Marketplace-d7263d" alt="JetBrains Marketplace"></a>
  <a href="https://github.com/naruhin/daedalyze/actions/workflows/ci.yml"><img src="https://github.com/naruhin/daedalyze/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/naruhin/daedalyze" alt="License: Apache-2.0"></a>
</p>

<p align="center">
  <a href="https://naruhin.github.io/daedalyze/"><b>Try it in the browser</b></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-you-get">What you get</a> ·
  <a href="#where-it-runs">Where it runs</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <a href="https://naruhin.github.io/daedalyze/?route=live&amp;vendor=claude-code&amp;session=demo"><img src="docs/assets/screens/live.gif" alt="The Live screen in the look Blocks: the main agent, its tools, skills and a subagent are machines on a map, cargo rides between them while a call runs, next to a feed with the tokens of each call" width="900"></a>
</p>

<p align="center"><sub>The Live screen on a demo session: click to play with it. All screenshots show demo data.</sub></p>

## Quick start

Requires Node.js 22.15 or later. In the repository you want to look at:

```sh
npx @daedalyze/cli                # the harness at a glance and what matters now; nothing is installed
```

To keep it:

```sh
npm install -g @daedalyze/cli     # commands: daedalyze, or dz for short
dz                                # the harness at a glance, what matters now, the next command
dz trace import                   # bring in your past Claude Code, Codex and Copilot CLI sessions
dz ui                             # open the web UI in the browser
dz                                # the start screen again, now with what was used
```

Without imported sessions you see the configuration; with them, also what was used. `dz doctor` tells what is
missing on your machine and what to do about it.

> [!NOTE]
> This page describes the `main` branch. The released 0.1.3 does not have these parts yet: Copilot CLI, Live for Codex,
> the looks of Live, `dz optimize` and `dz doctor`. The [changelog](CHANGELOG.md) lists everything that is waiting for
> the next release; to try it now, run it [from the sources](#development).

## What you get

### Know what every session costs before the first prompt

**Context** shows what each agent loads at session start, in tokens, and marks the _dead weight_:
items loaded every time that no session ever used. **What matters now** names the few things to look at
first, and the fix queue ranks the rest.

<img src="docs/assets/screens/context.png" alt="The Context screen: what matters now, a bar of the items the main agent loads with a skill marked as dead weight, budget limits and the fix queue" width="900">

In the terminal: `dz budget`, `dz lint`, `dz coverage`. The screens refresh by themselves when a file of the harness
changes, and say by how many tokens.

### Fix what you find

- **Fix** next to a finding, or `dz lint --fix`, shows the change of the files and writes it once you confirm.
- `dz optimize` makes a plan of what to remove so that sessions start with fewer tokens, with the saving, the evidence
  and the risk of each step. `--apply` writes it once you confirm, `--verify` runs your scenarios with and without it.
- `dz edit` changes, creates or removes a single component.
- `dz lint` also looks for [security risks](docs/CLI.md#security-rules): secrets in the config, hooks that run a
  downloaded script, MCP servers without a pinned version, settings that let the agent run any command.

### See how the harness is wired

**Structure** draws the whole harness as a graph: what each agent loads, may invoke and may
delegate to, and which of those links your sessions used.

<img src="docs/assets/screens/structure.png" alt="The Structure screen: agents, skills, hooks, instructions and MCP servers of Claude Code and Codex as a graph" width="900">

### Watch a session, or replay it

**Live** follows a running session of Claude Code, Codex or Copilot CLI on the graph of its harness: every call, failure and
denial, and the tokens each one added. Past sessions can be replayed with pause, rewind and speed.
It only reads the log and stores nothing.

- **Signals**: a session that waits for you, a call that runs far longer than usual, calls that keep failing.
  **Notify me** tells you in the browser and in VS Code.
- **Hints**: files read again, results that fill the context, hooks that block most of their runs. They are on the page
  of a past session too.
- **As much as you want to see**: everything, what is in use, what is used a lot, or only the few components that do
  most of the work.
- **14 looks**, from a plain graph to a metro, a reef and a concert that you can hear.

In the terminal: `dz live`.

#### Make your own look

A look is one file that draws the graph on a canvas, and one entry in a list. In a clone of this repository, tell Claude
Code what the world looks like:

```
/look-create a night city: components are houses, a call is a tram between them
```

The skill draws the look, shows you pictures and changes it until you like it. [Adding a look to Live](docs/LOOKS.md) has
the same steps for doing it by hand, with a template to copy and the rules. Looks are part of the code, not a setting:
to share yours, open a pull request.

<details>
<summary><b>More screens</b>: usage map, one session, vendors side by side</summary>
<br>

**Usage map**: agents, components and sessions, coloured by the tokens they cost.

<img src="docs/assets/screens/usage-map.png" alt="The Usage map: wires from agents to components to sessions, coloured from blue to red by tokens" width="900">

**Session**: key moments, context growth and a lane for every agent. Sessions get names made of their files, tools and
times, and can be renamed and pinned.

<img src="docs/assets/screens/session.png" alt="The page of one session: a summary, key moments and a timeline of the context" width="900">

**Vendors**: what is the same, what has diverged and what is missing between the vendors of a repository, here Claude Code
and Codex.
In the terminal: `dz drift`.

<img src="docs/assets/screens/vendors.png" alt="The Vendors screen: components of Claude Code and Codex side by side" width="900">

</details>

### Test that it behaves as intended

Describe a task and what should happen. `dz run` gives it to the real vendor CLI in a Docker sandbox,
on a copy of your repository, and grades the result.

```yaml
# .daedalyze/scenarios/review/billing.yaml
prompt: Review the changes in src/billing and say whether they can be merged.
runs: 3
max_cost_usd: 1.00
expect:
  - agent_spawned: code-reviewer
  - skill_invoked: security-checklist
  - not: { skill_invoked: release-notes }
```

```sh
dz run --dry-run                     # the plan and a cost estimate; runs nothing
dz run --max-cost 1                  # run and grade, after you confirm
dz run --ablate security-checklist   # does this skill change anything?
```

> [!IMPORTANT]
> `dz run` needs Docker and calls a model with your key, so it costs money. It shows the plan first and
> waits for your confirmation. `dz doctor` tells you beforehand what is missing.

You can also check each rule of your instructions, grade past sessions without running anything, and
build scenarios from your own prompts: see [Testing a harness](docs/TESTING.md).

## Where it runs

| Where            | How to get it                                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| Terminal, web UI | `npm install -g @daedalyze/cli`                                                                                |
| VS Code          | [Daedalyze on the Marketplace](https://marketplace.visualstudio.com/items?itemName=daedalyze.daedalyze-vscode) |
| Cursor, Windsurf | [Daedalyze on Open VSX](https://open-vsx.org/extension/daedalyze/daedalyze-vscode); the same for VSCodium      |
| JetBrains IDEs   | [Daedalyze on the JetBrains Marketplace](https://plugins.jetbrains.com/plugin/37673-daedalyze), 2025.3.1+      |
| Pull requests    | the [GitHub Action](action/README.md): new findings, budget change and drift in one comment                    |

The action takes one step in a workflow; its [README](action/README.md) has the full file with
permissions:

```yaml
- uses: actions/checkout@v7
- uses: naruhin/daedalyze/action@v0
```

### Supported agents

|                                            | Claude Code | Codex                              | Copilot CLI                        |
| ------------------------------------------ | ----------- | ---------------------------------- | ---------------------------------- |
| Instructions, rules, skills, agents, hooks | ✅          | ✅                                 | ✅                                 |
| MCP servers and plugins                    | ✅          | ✅                                 | ✅                                 |
| Your personal files, with `--user`         | ✅          | ✅                                 | ✅                                 |
| Files an organization sets, with `--user`  | ✅          | ✅                                 | ✅                                 |
| Import of past sessions                    | ✅          | ✅, without hook runs              | ✅                                 |
| Watching a running session                 | ✅          | ✅, without waits and hook runs    | ✅                                 |
| Changing the harness                       | ✅          | ✅                                 | ✅                                 |
| Scenario runs in Docker                    | ✅          | built, not tried with a real model | built, not tried with a real model |

Copilot CLI also reads the files of other tools, so it counts as a tool of the repository only when a file is
written for it, such as `.github/copilot-instructions.md`. Otherwise `dz budget --vendor copilot-cli` shows what it
would load.

A harness in a layout of your own, such as `.ai/` or `~/.ai`, can be described in `.daedalyze/config.yaml`: see
[Custom harness](docs/custom-harness.md) and the [example configs](docs/custom-harness-examples.md) for eight layouts.
The exact files and the known gaps are in [Adapters](docs/ADAPTERS.md).

## How it works

```mermaid
flowchart LR
  config["Harness files<br/>CLAUDE.md, AGENTS.md,<br/>.claude, .codex, .github, .mcp.json"] --> adapters
  logs["Session logs"] --> adapters
  adapters["Adapters<br/>one per vendor"] --> model["One common model"]
  model --> engine["Engine<br/>tokens, lint, coverage, drift"]
  engine --> cli["CLI"]
  engine --> ui["Web UI and IDEs"]
  engine --> action["GitHub Action"]
```

Adapters read files and run nothing. Everything after them is the same for every vendor, so the tools of one repository can
be compared.

## Privacy

- **Local, no telemetry.** The few commands that use the network are opt-in and say what they send.
- **Nothing is written unasked.** Only `dz edit`, `dz lint --fix`, `dz optimize --apply` and **Fix** in the web UI change
  the harness, and only as you confirmed.
- **Nothing is executed.** Hooks and plugins of the analysed repository run only inside the Docker sandbox of
  `dz run` and `dz optimize --verify`; its MCP servers never run.
- **Your personal files only when you ask.** `~/.claude`, `~/.codex`, `~/.copilot` and `~/.agents` count with `--user` or the
  setting of the UI. Files with credentials are never opened.
- **No prompt text from imported sessions.** Import keeps sizes, digests, names and paths.

Token counts are a local estimate that runs low for Claude. `--tokens api` gives exact numbers and
sends the counted files to Anthropic. Details: [Privacy and safety](docs/PRIVACY.md).

## Status

0.1.x is a public preview: the library APIs of `@daedalyze/*` may change between minor versions
before 1.0.

- [x] Inventory, budget, lint and drift
- [x] Past sessions, coverage, web UI, VS Code extension, GitHub Action
- [x] Scenarios and rule checks on Claude Code
- [x] JetBrains plugin, Open VSX
- [x] Live: running sessions of Claude Code, Codex and Copilot CLI, replay of past ones
- [x] Changing the harness: fixes of findings, `dz edit`, `dz optimize`
- [x] GitHub Copilot CLI, custom harnesses in any layout
- [ ] Scenario runs verified on Codex and Copilot CLI
- [ ] Cursor
- [ ] Component library
- [ ] Harness builder

Changes are in the [changelog](CHANGELOG.md), proposed features in the [backlog](docs/BACKLOG.md).

## Documentation

| Document                                                    | What it holds                                                     |
| ----------------------------------------------------------- | ----------------------------------------------------------------- |
| [Commands and screens](docs/CLI.md)                         | Every command, common options, exit codes, the screens of the UI  |
| [Testing a harness](docs/TESTING.md)                        | Scenarios, graders, rule checks, ablation, the sandbox            |
| [Adapters](docs/ADAPTERS.md)                                | Which files are read for each vendor, and how to write an adapter |
| [Custom harness](docs/custom-harness.md)                    | How to describe a layout of your own in the config                |
| [Custom harness: examples](docs/custom-harness-examples.md) | Ready configs for eight layouts                                   |
| [Looks of Live](docs/LOOKS.md)                              | How to add a look to the Live screen                              |
| [Privacy and safety](docs/PRIVACY.md)                       | What is read, stored and sent, and where the data lives           |
| [Specification](docs/SPEC.md)                               | The design: model, adapter contract, roadmap                      |

## Development

```sh
pnpm install
pnpm dz <command>   # the CLI from the TypeScript sources, e.g. pnpm dz scan path/to/repo
pnpm build          # web UI, VS Code extension, GitHub Action bundle
pnpm check          # typecheck, lint and tests
```

Needs pnpm 10 or later. `pnpm dz ui` needs one `pnpm build` before it. Issues and pull requests are
welcome: start with [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as described in
[SECURITY.md](SECURITY.md).

<details>
<summary><b>Packages of the monorepo</b></summary>
<br>

| Package                          | What it is                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `@daedalyze/ir`                  | Zod schemas of the Harness IR and of trace events, exported as JSON Schema                     |
| `@daedalyze/adapter-kit`         | The `HarnessAdapter` contract, parsing helpers, default context resolution, conformance suites |
| `@daedalyze/adapter-claude-code` | Config, context, session logs and the headless CLI of Claude Code                              |
| `@daedalyze/adapter-codex`       | Config, context, rollouts and the headless CLI of Codex                                        |
| `@daedalyze/adapter-copilot-cli` | Config, context, session logs and the headless CLI of GitHub Copilot CLI                       |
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

</details>

## License

[Apache-2.0](LICENSE). Named after Daedalus, the craftsman of Greek myth who built the Labyrinth.
