# Usage counted for the whole team (I16)

- `dz usage export` and `dz usage merge`; `--usage <file>` in `coverage`, `optimize` and `report`; the input `usage` of the Action.
  `packages/engine/src/usage.ts` has the format and the pure functions, `packages/cli/src/usage.ts` the commands.
- Principle 2 of `SPEC.md` is amended, as the user decided on 2026-12-26: counts may leave the machine in a file one writes and passes on.
- `CoverageRow` has a new field `searched`: the sessions whose logs would have shown a use. The findings "never used" come from it, for sessions
  and for usage files alike.
- Decided: a merged file is refused as an input of `merge`. It has no ids, so a person could count twice without anybody noticing.
- Decided: vendors the repository is not set up for are left out of an export; they would only say which tools a person uses.
- Checked: tests with two exports where only one uses a skill, a repeated export, foreign and newer files, a report on a git change; the export of
  this repository's own 32 sessions.
- Left: exports of several real people, and the Action input in a real pull request.
