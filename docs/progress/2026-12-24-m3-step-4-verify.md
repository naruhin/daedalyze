# M3, step 4: `dz optimize --verify`

- `runScenarios` in `packages/cli/src/dataset-run.ts` is the body of `dz run`, now shared: plan, cost, question, runs in
  copies, stored batch. `--verify` adds the harness with the plan applied as an arm for each vendor it changes.
- `Ablation.ir` in `packages/runner`: such an arm is bound and graded against the harness after the change.
- A lower mean score is a regression, exit code 1; scores missing on one side give 2; `--apply` writes only after a check
  without either.
- Checked with a scripted driver in place of the vendor CLI: no harm, a regression, no score on one side, a section
  moved to a skill that the copy then has. The plan and cost estimate also with the real sandbox check, no runs.
- Not checked: runs with a real vendor CLI in Docker, since they cost money.
- Decision: any lower score counts by default; `--tolerance` relaxes it.
- Left: M3 is done. A screen for the plan in the UI is not part of it.
