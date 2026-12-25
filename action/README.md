# Daedalyze GitHub Action

Checks the agent harness of a pull request (instructions, rules, skills, agents, hooks and MCP
servers of Claude Code, Codex and GitHub Copilot CLI) without calling a model. In seconds it:

- lints the harness and uploads the findings to **code scanning** as SARIF;
- posts **one pull request comment**, updated on every push, with:
  - how many tokens each agent loads at session start, before and after the change, and which
    components caused the difference;
  - the findings the pull request adds and the ones it fixes;
  - the components that now differ between vendors;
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

## Inputs

| Input        | Default               | Meaning                                                                |
| ------------ | --------------------- | ---------------------------------------------------------------------- |
| `path`       | `.`                   | Directory of the repository to analyse                                 |
| `base`       | base of the PR        | Git ref or commit to compare with; on other events nothing is compared |
| `fail-on`    | `error`               | Lowest finding level that fails: `error`, `warn`, `info`, `never`      |
| `fail-scope` | `new`                 | `new`: only findings the PR adds fail; `all`: every finding does       |
| `comment`    | `true`                | Post and update the pull request comment                               |
| `sarif`      | `true`                | Upload findings to code scanning                                       |
| `token`      | `${{ github.token }}` | Token for the comment                                                  |

Outputs: `exit-code` (0 passed, 1 findings or budget, 3 configuration error) and `report` (path
of the Markdown report). The report is also written to the job summary.

Budgets come from `budgets` in `.daedalyze/config.yaml`; a crossed `fail` threshold fails the
check.

## Notes

- Pull requests from forks get a read-only token: the comment is skipped with a warning and the
  report stays in the job summary.
- Code scanning needs GitHub Advanced Security on private repositories; without it the upload is
  skipped and the check still runs.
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

## Development

`pnpm --filter @daedalyze/action build` bundles the CLI into `dist/daedalyze.mjs` and the comment
script into `dist/comment.mjs`. A GitHub Action runs from the repository as it is, so a release
commits `action/dist/`.
