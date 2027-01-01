<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-header-dark.svg">
    <img src="docs/assets/readme-header-light.svg" alt="Daedalyze · Harness DevTools" width="640">
  </picture>
</p>

<p align="center">
  Design · Analyze · Evolve · Debug · Adapt · Launch your agent harnesses — across vendors.
</p>

<p align="center">
  <b>Does this skill change anything? Prove it.</b><br>
  See what your coding agents load, what they actually use, and whether it makes them better.<br>
  DevTools for the harness of Claude Code, Codex, GitHub Copilot CLI, Cursor and OpenCode: instructions, rules, skills, agents, hooks and MCP servers.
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
  <a href="https://naruhin.github.io/daedalyze/demo/"><b>Try it in the browser</b></a> ·
  <a href="https://naruhin.github.io/daedalyze/">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#prove-that-a-component-helps">Prove it</a> ·
  <a href="#what-real-runs-showed">Real results</a> ·
  <a href="#in-your-terminal">In your terminal</a> ·
  <a href="#in-every-pull-request">In pull requests</a> ·
  <a href="#where-it-runs">Where it runs</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <img src="docs/assets/screens/cli-start.svg" alt="The command dz: components and tokens at start of Claude Code and Codex, then what matters now: a hook that runs a downloaded script, four components never used in 24 sessions" width="876">
</p>

<p align="center"><sub><code>npx @daedalyze/cli</code> in a repository. The pictures show a made-up one; only the card of <code>dz prove</code> is from a real run.</sub></p>

## Quick start

Requires Node.js 22.15 or later. In the repository you want to look at:

```sh
npx @daedalyze/cli                # the harness at a glance and what matters now; nothing is installed
```

To keep it:

```sh
npm install -g @daedalyze/cli     # commands: daedalyze, or dz for short
dz                                # the harness at a glance, what matters now, the next command
dz trace import                   # bring in your past Claude Code, Codex, Copilot CLI and OpenCode sessions
dz ui                             # open the web UI in the browser
dz                                # the start screen again, now with what was used
```

Without imported sessions you see the configuration; with them, also what was used. `dz doctor` tells what is
missing on your machine and what to do about it, and with `--against` [how it differs](docs/CLI.md#compare-two-machines) from the machine of a colleague.

## Prove that a component helps

Skills, agents and rules pile up, and nobody dares to delete one. Take it away and see whether the work gets worse:

```sh
dz prove security-checklist --dry-run    # the tasks, the plan and the cost; runs nothing
dz prove security-checklist              # six tasks, five times with the skill and five times without it
```

The tasks are your own scenarios for the skill. If there are too few, a model writes them once you agree. The real vendor
CLI does each task in a Docker sandbox, on a copy of your repository, and your own tests or a second model grade the result. The answer is
one of: helps, helps in one case, harms, no difference, not used, not enough data. `--card result.svg` draws it for your
README, `--format markdown` writes it for a pull request.

<img src="docs/assets/screens/prove-card.svg" alt="The card of dz prove for the skill test-driven-development: helps, mean score 1.00 with it and 0.25 without it, 40 runs, $6.80" width="640">

**The card is only as good as the question.** Here a model was the judge. It asked for working code with a test, and the skill makes the agent
write one: `helps`. On 2026-12-28 hidden tests checked the code itself, on the same four tasks: 18 of 20 runs were right with the skill, 20 of 20
without it, `no difference`. Four small tasks show only a large difference ([log](docs/progress/2026-12-28-script-measurement.md),
[tests and runs](https://github.com/naruhin/skill-call-test/tree/main/hidden-tests)). Where you can,
let [your tests decide](docs/TESTING.md#check-the-result-with-code).

> [!IMPORTANT]
> `dz run` and `dz prove` need Docker and call a model with your API key or, for Claude Code, the token of your
> subscription, so they cost money or use up its limits. They show the plan first and wait for your confirmation. `dz doctor` tells you beforehand what is missing. With a real model they are checked on
> Claude Code only; for Codex, Copilot CLI and OpenCode they are built, but not tried with one.

### Before you merge a change

`dz prove` asks whether a component is worth keeping. When you have changed one, ask whether the change made the work better or
worse: the same scenarios run on your version and on the one in `main`.

```sh
dz run --base main --model claude-sonnet-5-6 --max-cost 5 --dry-run    # the plan and the cost; runs nothing
dz run --base main --model claude-sonnet-5-6 --max-cost 5
```

A real run: a pull request made a skill for release notes 89 tokens shorter and lost the rules of the format with it.

| Scenario    | On `main` | With the change |
| ----------- | --------: | --------------: |
| First       |      1.00 |            0.25 |
| Second      |      1.00 |            0.33 |
| Third       |      0.95 |            0.25 |
| The control |      1.00 |            1.00 |

40 runs, $0.79, p < 0.001. The files alone said only that the skill is shorter. It is one example, not a benchmark: a test repository, one
model (`claude-sonnet-5-6`), and we took the rules out on purpose. The [GitHub Action](action/README.md#scenarios-on-a-label) does the same for a pull
request with a label.

### What real runs showed

We took six public skills, put each into a copy of [http-server](https://github.com/http-party/http-server) and gave Claude Code
ordinary tasks, such as "add a `--nosniff` option". None of the tasks names the skill. Two skills got the full test:

| Skill                                                                                                                     | Called when it should be | Score with it | Without it | Answer            |
| ------------------------------------------------------------------------------------------------------------------------- | -----------------------: | ------------: | ---------: | ----------------- |
| [`test-driven-development`](https://github.com/obra/superpowers), with the text its plugin adds at the start of a session |                 15 of 15 |          1.00 |       0.25 | helps             |
| [`documentation-and-adrs`](https://github.com/addyosmani/agent-skills), with a description we rewrote                     |                 20 of 20 |          0.87 |       0.67 | helps in one case |

Before that, each skill ran once per task as it is. That is too little for an answer, but it shows whether the skill is called:

| Skill, on its own                                                                 | Called when it should be | The same tasks without the skill |
| --------------------------------------------------------------------------------- | -----------------------: | -------------------------------- |
| `test-driven-development`                                                         |                   0 of 4 | no tests written, as with it     |
| [`security-and-hardening`](https://github.com/addyosmani/agent-skills)            |                   0 of 4 | 2 of 4 passed                    |
| [`observability-and-instrumentation`](https://github.com/addyosmani/agent-skills) |                   1 of 4 | 1 of 4 passed                    |
| `documentation-and-adrs`, its own description                                     |                   1 of 4 | 2 of 4 passed                    |
| [`humanizer`](https://github.com/blader/humanizer)                                |                   2 of 4 | all passed                       |
| [`writing-plans`](https://github.com/obra/superpowers)                            |                   3 of 4 | all passed                       |

- **A skill that is not called cannot help.** Four of the six were called in at most one task of four. On its own, `test-driven-development` was never
  called; with the start text of its plugin it always was, and all 15 features came with a test, against none of 15 without the
  skill.
- **The description decides.** `documentation-and-adrs` was called in 0 of 15 runs with its own description and in 15 of 15 with
  another one, with the same text of the skill. What works also depends on the model, so we
  [proposed](https://github.com/addyosmani/agent-skills/pull/934) a milder change to its author, with the numbers.
- **What you count decides.** `test-driven-development` helps here because the judge asked for a test. When hidden tests checked the code instead,
  there was [no difference](docs/progress/2026-12-28-script-measurement.md).
- **Some things the model does anyway.** The plans and the rewritten texts passed without the skill too.
- **Help has a price.** A feature with a test cost $0.18 instead of $0.12.

What this does not show: it is one repository and one model, the tasks were mostly written by a model and graded by a model, and
the second "helps" rests on one task of six, which we wrote ourselves. Your code and your skills will give other answers, which is the
point of running it yourself. Every run, its cost and what went wrong is in the log:
[the first skill](docs/progress/2026-12-25-first-real-skill.md), [its description](docs/progress/2026-12-25-skill-description.md),
[five more](docs/progress/2026-12-26-five-skills.md).

<sub>Claude Code 2.1.288 with claude-sonnet-5-5, graded by claude-opus-5-5, on 2026-12-25. The two full tests took 100 runs and $14.80.</sub>

### Sixteen popular skills

On 2026-12-28 we asked the same of sixteen popular skills, picked by their installs on [skills.sh](https://skills.sh), with a newer model and
three projects: does Claude Code call the skill by itself? Each got four ordinary requests that fit it and two that do not,
three times each. No request names the skill.

| Skill                                                                     | From                                                                                  | Called when it should be |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -----------------------: |
| `web-design-guidelines`                                                   | [Vercel](https://github.com/vercel-labs/agent-skills)                                 |                 12 of 12 |
| `supabase-postgres-best-practices`                                        | [Supabase](https://github.com/supabase/agent-skills)                                  |                 12 of 12 |
| `brainstorming`, `systematic-debugging`, `verification-before-completion` | [superpowers](https://github.com/obra/superpowers), with the start text of the plugin |            12 of 12 each |
| `caveman-commit`                                                          | [caveman](https://github.com/juliusbrussee/caveman)                                   |                 11 of 12 |
| `domain-modeling`                                                         | [Matt Pocock](https://github.com/mattpocock/skills)                                   |                 10 of 12 |
| `code-simplification`                                                     | [Addy Osmani](https://github.com/addyosmani/agent-skills)                             |                 10 of 12 |
| `emil-design-eng`                                                         | [Emil Kowalski](https://github.com/emilkowalski/skills)                               |                 10 of 12 |
| `tdd`                                                                     | Matt Pocock                                                                           |                  9 of 12 |
| `code-review-and-quality`                                                 | Addy Osmani                                                                           |                  9 of 12 |
| `frontend-design`                                                         | [Anthropic](https://github.com/anthropics/skills)                                     |                  6 of 12 |
| `codebase-design`                                                         | Matt Pocock                                                                           |                  5 of 12 |
| `vercel-react-best-practices`                                             | Vercel                                                                                |                  2 of 12 |
| `diagnosing-bugs`                                                         | Matt Pocock                                                                           |                  0 of 12 |
| `security-audit`                                                          | [Cloudflare](https://github.com/cloudflare/security-audit-skill)                      |                  0 of 12 |

- **Most are called, and none was called in vain:** 132 of 192 runs that should call the skill did, and 0 of 96 others.
- **`tdd` was called when asked for test-first work:** in 9 of 9 runs of the three requests that say so, and in 0 of 3 of the one that only asks for tests.
- **A skill can depend on its plugin.** `systematic-debugging` was called in 12 of 12 runs with the text that its plugin adds at the start of a
  session, and in 0 of 12 without it, on the same tasks. `brainstorming` was called in 12 of 12 either way.

Three that are called got the full test, on the four requests that fit them, 40 runs each:

| Skill                              | Score with it | Without it | Answer            |
| ---------------------------------- | ------------: | ---------: | ----------------- |
| `emil-design-eng`                  |          0.95 |       0.30 | helps             |
| `web-design-guidelines`            |          0.80 |       0.55 | helps in one case |
| `supabase-postgres-best-practices` |          1.00 |       0.95 | no difference     |

- **`emil-design-eng`** has the model respect `prefers-reduced-motion` and name what it animates, which it otherwise forgets.
- **`web-design-guidelines`** won by its format: a file and a line for each finding. Whether it finds more, the test does not show.
- **`supabase-postgres-best-practices`** teaches what the model already did on these tasks: indexes, row level security, `SKIP LOCKED`.

This is not a ranking. It is one model, one project for each skill and twelve runs, and the tasks and what counts as good were written by a model
that had read the skill. The [log](docs/progress/2026-12-28-sixteen-skills.md) has the details, and
[skill-call-test](https://github.com/naruhin/skill-call-test) has the tasks, the scripts and every run, to check or to repeat.

<sub>Claude Code 2.1.358 with claude-sonnet-5-6, graded by claude-opus-5-5. All 434 runs cost about $44.</sub>

### With tasks of your own

A scenario is a task and what a good result is:

```yaml
# .daedalyze/scenarios/slug.yaml
prompt: Add src/slug.js. It exports slug(title), which turns a title into a part of a URL.
runs: 5
max_cost_usd: 1.00
solution: .daedalyze/solutions/slug # shows that the test can pass; the agent never sees it
expect:
  - script: { run: node --test checks/slug.test.js, files: .daedalyze/checks/slug } # a hidden test
  - judge: The reply says what happens to characters that are not Latin letters. # the opinion of a model
  - skill_invoked: test-driven-development
```

```sh
dz dataset check                                    # tries the commands without an agent; costs nothing
dz run --dry-run --ablate test-driven-development   # the plan and a cost estimate; runs nothing
dz run --ablate test-driven-development             # your scenarios with the skill and without it
dz run --model <old> --model <new>                  # does the harness still work with a new model?
```

- **Grade the result, not only the call.** Without a skill its call is always missing, so `skill_invoked` alone makes
  every skill look useful.
- **Let code decide where it can.** A `script` runs your tests, compiler or linter on the result, in a container without network and keys. A project
  with dependencies needs [an image of its own](docs/TESTING.md#dependencies) for that.
- **Few runs are noise.** A small difference after three runs says little; raise `--runs` before you delete something.
- `dz optimize --verify` does the same for a whole plan of removals.

### Which of your rules hold

`dz rules` gives every rule of your instructions a status over the stored runs: holds, violated, not loaded, or never put
to the test. `dz rules suggest` has a model propose a check for each rule without one. You can also grade past sessions
without running anything, and build scenarios from your own prompts: see [Testing a harness](docs/TESTING.md).

## In your terminal

Nothing here calls a model, and by default nothing leaves your machine.

### Start a harness, or add to it

`dz init` makes the first files for the tools you name; `dz init --blueprint chain` adds agents that plan, build and review a
change, with scenarios to test them. `dz new` creates one skill, agent, command, instruction, hook or MCP server for every tool of the
repository. Both show the files first and write them once you confirm:

```sh
dz init --vendor claude-code --blueprint chain
dz new skill release-notes -d "Use when writing the notes of a release"
```

In the web UI and the IDEs the same is behind **New**.

### What a session costs before the first prompt

`dz budget` lists what each agent loads at session start. `--base main` shows what a branch changes.

<img src="docs/assets/screens/cli-budget.svg" alt="dz budget: 774 tokens at session start of the main agent, by component, with the instructions as the largest part" width="876">

The size of the tools of an MCP server is in no file, only the running server knows it. `dz budget --measure-mcp` shows what it would
start, and once you agree asks the servers and [remembers the answer](docs/CLI.md#budget).

### How fast it counts

Every number above rests on counting tokens, so that has to be quick. Up to 0.6.2 `dz` counted with
[js-tiktoken](https://github.com/dqbd/tiktoken). The next release has a counter of its own, in TypeScript: the same numbers, about 35 times sooner. A
long line of `─`, or Chinese text without punctuation, no longer holds it up for seconds.

<img src="docs/assets/screens/token-bench.svg" alt="Counting 214,198 tokens takes js-tiktoken 2.2 s, the counter in TypeScript 65 ms and the same algorithm in Blood 43 ms. For a word of 20,000 letters it is 17 s, 3.7 ms and 1.5 ms" width="880">

- **Most of the gain is the algorithm.** js-tiktoken looks through all pairs of a word again after each merge; a heap knows the next one.
- **The same in [Blood](https://github.com/anomalyco/blood)**, a new language, compiled to 10 KB of WebAssembly, merges 2.4 times as fast again. It is an
  experiment and off by default: [`DAEDALYZE_TOKENS=blood`](docs/CLI.md#experimental-the-token-counter-in-blood) switches it on.
- **The numbers are the same.** All three agree on over 500,000 random texts, and the tests compare them on every change.

<details>
<summary>The numbers as a table, and how they were measured</summary>
<br>

| Counter               | The docs, 0.96 MB | With loading, once | A line of 2,000 `─` | A word of 20,000 letters |
| --------------------- | ----------------: | -----------------: | ------------------: | -----------------------: |
| js-tiktoken 1.0.21    |             2.2 s |              2.6 s |               2.1 s |                     17 s |
| TypeScript            |             65 ms |             141 ms |             0.84 ms |                   3.7 ms |
| Blood 0.0.30, in Wasm |             43 ms |             122 ms |             0.33 ms |                   1.5 ms |

One desktop computer with Windows and Node.js 22.21, on 2027-01-02. The text is the Markdown in `docs/` of version 0.6.2. TypeScript and Blood are medians of five processes;
js-tiktoken ran in one, and the long words only once. A whole command does more than count, so it gains less.
`pnpm bench:tokens` in this repository measures it on your machine and draws the picture again.

</details>

### What was never used

`dz trace import` reads the logs of your past sessions, `dz coverage` says which components they used, and `dz optimize`
turns that into a plan, with the saving, the evidence and the risk of each step. `--apply` writes it once you confirm. The web UI and the IDEs can
import new sessions by themselves when they open a repository, if you switch that on.

`dz trends` shows [how your sessions change](docs/CLI.md#trends) from week to week, and before and after a commit that changed the harness.

`dz overview ~/work/*/` puts [several repositories](docs/CLI.md#several-repositories) in one table, and names skills, agents and servers whose copies differ between them.

Your colleagues may need what you never use. `dz usage export` and `dz usage merge` add up the counts of [the whole team](docs/CLI.md#usage-of-a-team),
and `--usage` judges by them.

`dz trace export` writes a session as [OpenTelemetry traces](docs/CLI.md#a-session-in-other-tools), so that you can open it in other tools.

<img src="docs/assets/screens/cli-optimize.svg" alt="dz optimize: three skills and an agent that none of 24 sessions used, and the tokens that removing each of them saves" width="876">

### What is wrong or risky

`dz lint` finds broken references, duplicated rules and [security risks](docs/CLI.md#security-rules): hooks that run a
downloaded script, secrets in the config, MCP servers without a pinned version. Every finding says what to do, and
`dz lint --fix` makes the changes that need no decision. A [policy of your team](docs/CLI.md#policy-of-a-team) adds which MCP
servers and permissions are fine, and one repository can hold it for many.

<img src="docs/assets/screens/cli-lint.svg" alt="dz lint: an error for a hook that runs a downloaded script, warnings for unrestricted shell access and an unpinned MCP server, each with its file and a recommendation" width="876">

### Where your tools live by different rules

`dz drift` compares the harnesses of one repository: what is the same, what has diverged, and what one tool lacks.
`dz transfer <component> --to codex` carries over what is missing, hooks and MCP servers too, and says first what gets lost on the way.

<img src="docs/assets/screens/cli-drift.svg" alt="dz drift: seven components are the same in Claude Code and Codex, three have diverged, nine are in one of them only" width="876">

<details>
<summary><b>Usage by component</b>: <code>dz coverage</code></summary>
<br>

<img src="docs/assets/screens/cli-coverage.svg" alt="dz coverage: sessions, uses and the last use of every component" width="876">

</details>

All of these have `--format json`. Every command is in [Commands and screens](docs/CLI.md).

## In every pull request

The [GitHub Action](action/README.md) says in one comment what a change does to the harness. It calls no model and takes
seconds. An example:

> **Daedalyze: sessions start with 34 more tokens in Claude Code**
>
> | Agent                              | Before | After |         Change | Mostly from                |
> | ---------------------------------- | -----: | ----: | -------------: | -------------------------- |
> | Claude Code, main agent            |    195 |   229 | **+34** (+17%) | skill `deploy` +22, 2 more |
> | Claude Code, agent `code-reviewer` |    208 |   242 | **+34** (+16%) | skill `deploy` +22, 2 more |
>
> - ⚠️ **MCP server browser starts @​acme/browser-mcp without an exact version**<br>→ Name the version you have checked; otherwise a new release runs on your machine unseen.

With a label of your choice it can also run your scenarios before and after the change; this calls a model and is off by default. It takes one step in a workflow; its [README](action/README.md) has the full file with permissions:

```yaml
- uses: actions/checkout@v7
- uses: naruhin/daedalyze/action@v0
```

## In the browser and your IDE

`dz ui` opens the same data as screens; VS Code and JetBrains IDEs have them in a panel.

**Context** shows what each agent loads and marks the _dead weight_: items loaded every time that no session ever used.
**Fix…** next to a finding shows the change of the files and writes it once you confirm. The screens refresh by themselves
when a file of the harness changes.
**Tests** runs your scenarios, with the plan and a cost limit before the start, and **Trends** shows your sessions week by week.

<img src="docs/assets/screens/context.png" alt="The Context screen: what matters now, a bar of the items the main agent loads with a skill marked as dead weight, budget limits and the fix queue" width="900">

<details>
<summary><b>More screens</b>: structure, usage map, one session, vendors side by side</summary>
<br>

**Structure** draws the whole harness as a graph: what each agent loads, may invoke and may
delegate to, and which of those links your sessions used. Drag a skill, an agent or a hook onto it to create one there, draw an
arrow to an agent to hand work on, or drop a node on the bin to delete it. You see the files before anything is written.
With hundreds of files a big group opens as a list, in its place, and a filter finds a component by name or path.

<img src="docs/assets/screens/structure.png" alt="The Structure screen: agents, skills, hooks, instructions and MCP servers of Claude Code and Codex as a graph" width="900">

**Usage map**: agents, components and sessions, coloured by the tokens they cost.

<img src="docs/assets/screens/usage-map.png" alt="The Usage map: wires from agents to components to sessions, coloured from blue to red by tokens" width="900">

**Session**: key moments, context growth and a lane for every agent. Sessions get names made of their files, tools and
times, and can be renamed and pinned.

<img src="docs/assets/screens/session.png" alt="The page of one session: a summary, key moments and a timeline of the context" width="900">

**Vendors**: what is the same, what has diverged and what is missing between the vendors of a repository, here Claude Code
and Codex.
A click carries a component over. In the terminal: `dz drift` and `dz transfer`.

<img src="docs/assets/screens/vendors.png" alt="The Vendors screen: components of Claude Code and Codex side by side" width="900">

</details>

### Watch a session, or replay it

**Live** follows a running session of Claude Code, Codex, Copilot CLI or OpenCode on the graph of its harness: every call,
failure and denial, and the tokens each one added. Past sessions can be replayed with pause, rewind and speed.
It only reads the log and stores nothing.

- **Signals**: a session that waits for you, a call that runs far longer than usual, calls that keep failing, a context
  close to a compaction. **Notify me** tells you while you look elsewhere, with a switch for each event, in the browser, in
  VS Code and in JetBrains IDEs.
- **Hints**: files read again, results that fill the context, hooks that block most of their runs. They are on the page
  of a past session too.
- **As much as you want to see**: everything, what is in use, what is used a lot, or only the few components that do
  most of the work.
- **A map of running sessions**, each with the tools, skills and subagents it has called. You see at a glance who works,
  who waits for your answer and who was left an hour ago.
- **17 looks**, and [a way to make your own](docs/LOOKS.md): `/look-create` in a clone of this repository.

<a href="https://naruhin.github.io/daedalyze/demo/?route=live&amp;vendor=claude-code&amp;session=demo"><img src="docs/assets/screens/live.gif" alt="The Live screen: the main agent, its tools, skills and a subagent on a map, next to a feed with the tokens of each call" width="700"></a>

In the terminal: `dz live`. Or start the session with it:

```sh
dz launch claude-code --live      # checks the harness, starts Claude Code here and opens Live next to it
```

`dz launch` stops when `lint` finds an error or a token budget is crossed, before the session has begun. It is your own CLI,
with your login: `claude`, `codex`, `copilot` or `opencode`. It lists the hooks and MCP servers that will run and asks before the first start, and
again when one of them is new or has changed.

## Where it runs

| Where            | How to get it                                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| Terminal, web UI | `npm install -g @daedalyze/cli`                                                                                |
| VS Code          | [Daedalyze on the Marketplace](https://marketplace.visualstudio.com/items?itemName=daedalyze.daedalyze-vscode) |
| Cursor, Windsurf | [Daedalyze on Open VSX](https://open-vsx.org/extension/daedalyze/daedalyze-vscode); the same for VSCodium      |
| JetBrains IDEs   | [Daedalyze on the JetBrains Marketplace](https://plugins.jetbrains.com/plugin/37673-daedalyze), 2025.3.1+      |
| Pull requests    | the [GitHub Action](action/README.md): new findings, budget change and drift in one comment                    |

### Supported agents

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
[Custom harness](docs/custom-harness.md) and the [example configs](docs/custom-harness-examples.md) for nine layouts. In the web UI and the IDEs
**New** → **Custom harness** writes that entry for you.
The exact files and the known gaps are in [Adapters](docs/ADAPTERS.md).

## How it works

```mermaid
flowchart LR
  config["Harness files<br/>CLAUDE.md, AGENTS.md,<br/>.claude, .codex, .github, .cursor, .opencode, .mcp.json"] --> adapters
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
- **Nothing is written unasked.** Only `dz init`, `dz new`, `dz describe`, `dz handoff`, `dz transfer`, `dz edit`, `dz lint --fix`, `dz optimize --apply`, and **Fix**, **New component**, **Configure custom harness**,
  **Hand work to**, **Copy to** and **Delete** in the web UI change the harness, and only as you confirmed. Token limits, a directory of your own and
  the layout of the graph go to `.daedalyze/`, when you save them.
- **Nothing is executed by looking.** Hooks and plugins of the analysed repository run only inside the Docker sandbox of
  `dz run`, `dz prove`, `dz optimize --verify` and the Tests screen, where mocks stand in for its MCP servers. Two commands do run things on your
  machine, and both show what and ask first: `dz launch` starts the CLI of the vendor, `dz budget --measure-mcp` starts the MCP servers.
- **Your personal files only when you ask.** `~/.claude`, `~/.codex`, `~/.copilot`, `~/.cursor`, `~/.config/opencode` and `~/.agents` count with `--user` or the
  setting of the UI. Files with credentials are never opened.
- **No prompt text from imported sessions.** Import keeps sizes, digests, names and paths.

Token counts are a local estimate that runs low for Claude. `--tokens api` gives exact numbers and
sends the counted files to Anthropic. Details: [Privacy and safety](docs/PRIVACY.md).

## Status

0.5.x is a public preview: the library APIs of `@daedalyze/*` may change between minor versions
before 1.0.

- [x] Inventory, budget, lint and drift
- [x] Past sessions, coverage, web UI, VS Code extension, GitHub Action
- [x] Scenarios and rule checks on Claude Code
- [x] JetBrains plugin, Open VSX
- [x] Live: running sessions of Claude Code, Codex, Copilot CLI and OpenCode, replay of past ones
- [x] Changing the harness: fixes of findings, `dz new`, `dz handoff`, `dz edit`, `dz optimize`
- [x] Carrying a component over to another vendor: `dz transfer`
- [x] Starting a harness, also from a blueprint of agents: `dz init`
- [x] Starting a session on a checked harness: `dz launch`
- [x] GitHub Copilot CLI, custom harnesses in any layout
- [x] Cursor: what it loads, and changing it
- [x] OpenCode 1 and 2: what it loads, changing it, past and running sessions
- [x] One command that proves a component: `dz prove`
- [x] Comparing models on one harness, and a harness before and after a change: `dz run`
- [x] Trends, several repositories in one table, usage and policy of a team
- [ ] Scenario runs verified on Codex, Copilot CLI and OpenCode

Changes are in the [changelog](CHANGELOG.md), proposed features in the [backlog](docs/BACKLOG.md).

## Documentation

| Document                                                    | What it holds                                                     |
| ----------------------------------------------------------- | ----------------------------------------------------------------- |
| [Commands and screens](docs/CLI.md)                         | Every command, common options, exit codes, the screens of the UI  |
| [Testing a harness](docs/TESTING.md)                        | Scenarios, graders, tests as graders, ablation, the sandbox       |
| [Adapters](docs/ADAPTERS.md)                                | Which files are read for each vendor, and how to write an adapter |
| [Custom harness](docs/custom-harness.md)                    | How to describe a layout of your own in the config                |
| [Custom harness: examples](docs/custom-harness-examples.md) | Ready configs for nine layouts                                    |
| [Looks of Live](docs/LOOKS.md)                              | How to add a look to the Live screen                              |
| [Privacy and safety](docs/PRIVACY.md)                       | What is read, stored and sent, and where the data lives           |
| [Specification](docs/SPEC.md)                               | The design: model, adapter contract, roadmap                      |

## Development

```sh
pnpm install
pnpm dz <command>   # the CLI from the TypeScript sources, e.g. pnpm dz scan path/to/repo
pnpm build          # web UI, VS Code extension, GitHub Action bundle
pnpm site           # the page of the project with the demo, into .build/site; --serve shows it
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
| `@daedalyze/adapter-cursor`      | Config and context of Cursor (Grok Build)                                                      |
| `@daedalyze/adapter-opencode`    | Config, context and sessions of OpenCode 1 and 2, and the headless CLI of version 2            |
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
