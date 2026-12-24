# Who uses a custom harness (I10, budget and coverage)

- `usedBy` of a custom source (optional): the adapters whose agents work with it. A name that is unknown or has no files
  here is a note of `sources/nothing-matched` with the line of the config.
- `packages/server/src/custom-budget.ts`, `customReach`: what an agent of a vendor gets to in custom sources. The engine
  has only the generic part, `BudgetReport.linked`: counted, but not in `total` and not checked against thresholds.
- A file printed in full by a `SessionStart` hook is a line of the main agent. This raises the total of repositories that
  do so, and rightly: the text was in the context before too.
- `dz budget` says why there is nothing to show when only a custom source is there, and refuses `--vendor <source>` with
  the reason.
- Coverage judges every `instructed` component by the sessions of its users. Not judged as unused: what a hook prints,
  and what a vendor has as a copy or imports.
- The Context screen has a shelf "Read when a link is followed".
- Left: `~/.ai`, an example config per layout.
