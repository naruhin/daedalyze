# The pull request report says what a change does; the README shows the CLI

- `server/src/changes.ts`: components added, removed and edited between two versions, by id, text and fields. Before, an edit
  of a skill or a command body gave "No change in what any agent loads". Files behind a link are left out when they
  seem new, since the base has no links.
- `cli/src/report-markdown.ts`: the comment, apart from the data in `report.ts`. New findings with recommendations, the
  same advice once; exceeded budgets with agent, numbers and whether they were exceeded before; the rest is folded.
  Names from the repository are escaped, and an `@scope/package` does not notify anybody.
- `dz report --json <file>`. The action ends with `dist/result.mjs`: annotations when code scanning did not take the
  findings, the reason of a failure in the log. A failed analysis replaces the comment.
- Looked at and left as it is: the base of the comparison. In 12 of 12 runs of this repository the base commit of the event
  was the parent of the merge commit.
- `scripts/terminal-shots.ts` draws the output of the commands on a made-up repository as SVG for the README.
- README: the proof that a component helps comes first, then the terminal, the pull request, the browser; Live below.
  The example for `--ablate` had graders for calls only, which prove nothing.
- Backlog: M7 (`dz prove`), M8 (result card), I14 (comparing models), I15 (scenarios in CI), the new order.
- Left: the comment on a real pull request, light and dark.
- Found on the way, not fixed: `dz drift` pairs `AGENTS.md` with a file of `.claude/rules` when that comes before `CLAUDE.md`.
