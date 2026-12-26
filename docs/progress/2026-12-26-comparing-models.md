# Comparing models (I14)

- `dz run --model <id> --model <id>`: every scenario on every model, measured by the first one. `packages/runner/src/models.ts`,
  `packages/cli/src/compare-models.ts`. The model is a part of the plan, of the run record and of the store (version 5).
- Decided: the comparison uses the means and the test of ablation, with the first model as the side "with", instead of a second set of rules
  for what is more than chance.
- Decided: runs that end in an error count for nothing, so a misspelt model does not look like a bad one. They are shown apart.
- Decided: `--base` and `--ablate` take one model. Two comparisons in one batch multiply the cost and give a table nobody can read.
- `runs compare` has the model in its key. Runs stored before have none, so a scenario that names its model has no repeat from before
  this version.
- Checked: with the fake vendor (the second model breaks a rule and a scenario; the report names both). Not checked: two real models, which
  costs money and needs a yes.
