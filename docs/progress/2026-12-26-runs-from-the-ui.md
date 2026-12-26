# Test runs from the UI (I8)

- The Tests screen starts chosen scenarios: a dialog with the plan, the estimate and the limit, then progress by scenario, **Stop** and the results.
  `RunDialog.tsx`, `RunPanel.tsx` and `runState.ts` in `packages/ui/src/screens/tests/`.
- Server methods `runs/plan`, `runs/start`, `runs/state`, `runs/cancel` in `packages/server/src/scenario-runs.ts`. The code that runs a batch
  moved there from the CLI, so that `dz run` and the UI share it.
- Decided: the server owns the batch and the page polls; one batch per repository by a lock file the system frees (`packages/store/src/lock.ts`);
  a cost limit is always required; models, ablation, `--base` and parallel runs stay in the terminal.
- Found and fixed on the way: a stop while the sandbox was starting let the agent run on; a run that was cut off counted as a failure
  with the score 0; a batch that did not get to a scenario hid its older result.
- Checked: tests with the fake vendor (cancel, cost limit, lost connection, reload, second window, missing key, server closed), and the
  whole flow in headless Chrome (also 420 px wide) and Opera GX against the real server with a fake vendor.
- Left: a paid run with a real vendor from the UI, and a look at it in VS Code and JetBrains.
