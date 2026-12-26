# Daedalyze GitHub Action

Checks the agent harness of a pull request (instructions, rules, skills, agents, hooks and MCP
servers of Claude Code, Codex and GitHub Copilot CLI) without calling a model. On a label it can also run your
[scenarios](#scenarios-on-a-label) before and after the change. In seconds it:

- lints the harness and uploads the findings to **code scanning** as SARIF;
- posts **one pull request comment**, updated on every push, with:
  - how many tokens each agent loads at session start, before and after the change, and which
    components caused the difference;
  - the components that were added, removed or edited, also when that costs nothing at session start;
  - the findings the pull request adds, with what to do about them, and the ones it fixes;
  - which agent is over its context budget, and by how much;
  - the components that differ between vendors;
- fails the check on **new** findings at the chosen level, or on a crossed context budget.

```yaml
# .github/workflows/harness.yml
name: Harness
on: pull_request

jobs:
  daedalyze:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write # the comment
      security-events: write # code scanning
    steps:
      - uses: actions/checkout@v7
      - uses: naruhin/daedalyze/action@v0
```

A shallow checkout is enough: the action fetches the base commit of the pull request itself.

## What the comment looks like

### Daedalyze: sessions start with 34 more tokens in Claude Code

> [!CAUTION]
> **The check failed:** 1 context budget exceeded.
>
> - 4 new findings: 1 warning, 3 notes.
> - Context budget: Claude Code, main agent starts with 229 tokens, 29 over the limit of 200.
> - Context budget: Codex, main agent starts with 176 tokens, 76 over the warning threshold of 100.

#### Context at session start, in tokens

| Agent                              | Before | After |         Change | Mostly from                |
| ---------------------------------- | -----: | ----: | -------------: | -------------------------- |
| Claude Code, main agent            |    195 |   229 | **+34** (+17%) | skill `deploy` +22, 2 more |
| Claude Code, agent `code-reviewer` |    208 |   242 | **+34** (+16%) | skill `deploy` +22, 2 more |

<details><summary>Every component behind the change</summary>

**Claude Code, main agent**

- `+22` skill `deploy` (added)
- `+12` instruction `CLAUDE.md`
- `?` MCP `browser` (added)

**Claude Code, agent `code-reviewer`**

- `+22` skill `deploy` (added)
- `+12` instruction `CLAUDE.md`
- `?` MCP `browser` (added)

</details>

#### Components this change touches

|           | Component               | Tool        | What |          Tokens | Loaded         |
| --------- | ----------------------- | ----------- | ---- | --------------: | -------------- |
| 🟡 edited | command `release-notes` | Claude Code | text |   18 → 48 (+30) | when used      |
| 🟡 edited | instruction `CLAUDE.md` | Claude Code | text | 152 → 164 (+12) | at every start |
| 🟢 added  | skill `deploy`          | Claude Code | –    |              +6 | when used      |
| 🟢 added  | MCP `browser`           | Claude Code | –    |         unknown | at every start |

#### New findings

- ⚠️ **MCP server browser starts @​acme/browser-mcp without an exact version**<br>→ Name the version you have checked (name@​1.2.3, for Python name==1.2.3); otherwise a new release runs on your machine unseen.<br><sub>`.mcp.json:10` · `security/unpinned-mcp-package`</sub>
- ℹ️ **3 times `drift/missing`**<br>→ Port it to the other vendor, pair it under drift.match, or list it under drift.single.
  - rule Always write tests before the code and run them all. of claude-code has no counterpart in codex · `CLAUDE.md:28`
  - skill deploy of claude-code has no counterpart in codex · `.claude/skills/deploy/SKILL.md:1`
  - mcpServer browser of claude-code has no counterpart in codex · `.mcp.json:10`

<details><summary>1 finding from before this change: 1 note</summary>

|     | Finding                                            | Where                 | Rule                   |
| --- | -------------------------------------------------- | --------------------- | ---------------------- |
| ℹ️  | src/api/AGENTS.md is not loaded (below-launch-dir) | `src/api/AGENTS.md:1` | `context/never-loaded` |

</details>

<details><summary>Claude Code and Codex side by side: 2 differ, 6 in one tool only, 8 the same</summary>

- agent code-reviewer (claude-code) and agent reviewer (codex) differ (similarity 0.92) · `.claude/agents/code-reviewer.md:1`
- instruction CLAUDE.md (claude-code) and instruction AGENTS.md (codex) differ (similarity 0.92) · `CLAUDE.md:1`

`dz drift` lists every component.

</details>

<sub>Compared with `e0384d2553` · token counts are a local estimate · no model was called · on your machine: `npx @daedalyze/cli report --base e0384d2553`</sub>

## Inputs

| Input        | Default               | Meaning                                                                                                                                                                        |
| ------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `path`       | `.`                   | Directory of the repository to analyse                                                                                                                                         |
| `base`       | base of the PR        | Git ref or commit to compare with; on other events nothing is compared                                                                                                         |
| `fail-on`    | `error`               | Lowest finding level that fails: `error`, `warn`, `info`, `never`                                                                                                              |
| `fail-scope` | `new`                 | `new`: only findings the PR adds fail; `all`: every finding does                                                                                                               |
| `comment`    | `true`                | Post and update the pull request comment                                                                                                                                       |
| `sarif`      | `true`                | Upload findings to code scanning                                                                                                                                               |
| `usage`      | none                  | Counts of use of your team, a file of [`dz usage merge`](../docs/CLI.md#usage-of-a-team) relative to `path`: the comment says how often a removed or edited component was used |
| `token`      | `${{ github.token }}` | Token for the comment                                                                                                                                                          |

A [policy of your team](../docs/CLI.md#policy-of-a-team) needs no input. A pull request is judged by the rules, exceptions and policy of its base, and
the comment lists what it changes of them.

The inputs for scenarios are [below](#scenarios-on-a-label).

Outputs: `exit-code` (0 passed, 1 findings or budget, 3 configuration error) and `report` (path
of the Markdown report). The report is also written to the job summary.

Budgets come from `budgets` in `.daedalyze/config.yaml`; a crossed `fail` threshold fails the
check.

## Scenarios on a label

The check above reads files. Whether the agent still does its job only shows when it runs. Set a label on a pull
request, and the action runs your [scenarios](../docs/TESTING.md) on the version before the change and on the one after
it, and puts both scores into the comment:

| Scenario          | Before | After |          |
| ----------------- | -----: | ----: | -------- |
| `deploy-checks`   |   1.00 |  0.33 | 🔻 lower |
| `review-security` |   1.00 |  1.00 | same     |

Met in fewer runs than before:

- `deploy-checks`: `skill_invoked deploy`, 3 of 3 → 1 of 3

Over all scenarios:

- too little to tell a difference from chance: 2 of 3 scenarios, 3 of 5 runs of each.

This calls a model and costs money, so it is off until you name a label:

```yaml
# .github/workflows/harness.yml
name: Harness
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled]

# One at a time: a push must not cut off runs that are being paid for.
concurrency:
  group: harness-${{ github.event.pull_request.number }}
  cancel-in-progress: false

jobs:
  daedalyze:
    runs-on: ubuntu-latest # has Docker, which the runs need
    timeout-minutes: 60
    permissions:
      contents: read
      pull-requests: write
      security-events: write
    steps:
      - uses: actions/checkout@v7
      - uses: naruhin/daedalyze/action@v0
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
        with:
          run-label: run-scenarios
          vendor: claude-code
          model: claude-sonnet-5-6 # the full id of one version
          max-cost: 5 # US dollars, for all runs of one label
```

| Input       | Default | Meaning                                                                              |
| ----------- | ------- | ------------------------------------------------------------------------------------ |
| `run-label` | none    | The label that starts the runs; empty, nothing ever runs                             |
| `max-cost`  | none    | Limit in US dollars; without it nothing starts                                       |
| `model`     | none    | Full id of the model; needed unless every scenario names one                         |
| `vendor`    | all     | Vendor to run on; needed with `model` when the scenarios are for several             |
| `dataset`   | all     | Dataset to run                                                                       |
| `runs`      | none    | Runs of each scenario on each version, instead of the number it names                |
| `judge`     | `false` | `true`: a model judges the answers; the workflow must install the `claude` CLI first |

- **A push starts nothing.** The comment keeps the earlier scores, and a warning at the top if some were lower, and says that a later push is not in them. To run
  again, remove the label and set it again.
- **Never for forks.** The runs start only on the event `pull_request`, for a branch of your own repository. Do not use
  `pull_request_target` with a key: it would hand your secrets to a run on foreign code.
- The agent runs in a Docker sandbox that reaches only the API of the vendor. The hooks of the pull request run there too, next
  to the key, so set the label only after a look at the change. Anyone who may set labels can start runs.
- The limit works for Claude Code. Codex and Copilot CLI report no cost, so the action does not start them.
- Lower scores are a warning and do not fail the check: a few runs can differ by chance, and the comment says
  whether they do. Scenarios that were asked for and could not start do fail it, with the reason in the comment.
- The first run builds the sandbox image, which takes a few minutes each time on a new runner.

## Notes

- Pull requests from forks get a read-only token: the comment is skipped with a warning and the
  report stays in the job summary.
- Code scanning needs GitHub Advanced Security on private repositories; without it the upload is
  skipped, the check still runs, and annotations mark the lines of new findings in the files.
- When the harness cannot be analysed, for example because of a wrong config, the comment says so with the message.
- Token counts are a local estimate (`o200k_base`), the same on both sides, so the change is
  reliable even where the absolute number runs low for Claude.
- The action reads files only. It never runs hooks or MCP servers of the repository, and reads
  the base commit with `git cat-file` (no checkout, no repository hooks or filters).
- Session logs live on developer machines, so usage-based checks (`daedalyze coverage`, dead
  weight) are not part of the action.

## Outside GitHub

The action is a thin wrapper over one CLI command; any CI can run it:

```sh
daedalyze report . --base origin/main --sarif daedalyze.sarif > report.md
```

With scenarios it is two:

```sh
daedalyze run . --base origin/main --yes --max-cost 5 --model <id> --no-judge --format json > scenarios.json
daedalyze report . --base origin/main --scenarios scenarios.json > report.md
```

The first one ends with 1 when a scenario is below the threshold and with 2 when the limit cut the runs short; both have
scores to show.

## Development

`pnpm --filter @daedalyze/action build` bundles the CLI into `dist/daedalyze.mjs` and the scripts
for the comment and the result into `dist/comment.mjs` and `dist/result.mjs`. A GitHub Action runs from the repository as it is, so a release
commits `action/dist/`.
