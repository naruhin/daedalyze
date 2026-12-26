# I15: scenarios before and after a change, on a label

- `dz run --base <ref>` (`packages/cli/src/compare-base.ts`): every scenario on the present version and on the one of the ref, as an arm
  `base:<vendor>` with a root of its own (`Ablation.root`). New option `--model` for all runs. It needs `--max-cost` and a model
  id with a version; with `--yes` it refuses vendors that report no cost.
- `packages/cli/src/base-copy.ts`: the working copy with every change since the ref undone. Files are compared by git hashes; no checkout, no
  filters, no hooks.
- `dz report --scenarios <file>` shows the scores. The Action has `run-label`, `dataset`, `vendor`, `model`, `max-cost`, `runs` and `judge`, and
  its comment keeps the scores of an earlier run after a push.
- Decision: the whole change is undone, not only the harness files, since the task says "the version before". A copy of the present
  tree with the change undone, not the tree of the ref: that one leaves out links and large files, and the scores would
  differ by that.
- Decision: a lower score does not fail the check, runs that could not start do.
- Decision: error texts of runs stay in the log; the comment has only their number.
- Checked: tests with a driver that calls no model; the shell steps of the action by hand, once refused for want of a limit and
  once with a made-up result. Links and the executable bit are tested on Linux and macOS only.
- Left: a real run in a test repository, with a key: a pull request that breaks a skill, and one from a fork.
