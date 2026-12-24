# I4, step 1: hints out of the UI, thresholds in the config

- The model of a session (`LiveModel`), the rules and the words of the hints moved from `packages/ui` to
  `packages/server`, with entries of their own: `@daedalyze/server/live-model` and `@daedalyze/server/words`. What only
  the Live screen asks (who is active, room before a compaction, nodes to draw) stayed in the UI.
- `hints` in `.daedalyze/config.yaml`: a threshold for each hint, or `off`. The Live screen gets them with
  `structure/get`, so a change of the config counts the session open there again. `dz doctor` checks them.
- Checked: the tests of the Live screen pass as they were; new ones for the thresholds, `off` and the path of an error.
- Decisions: the whole model moved, not the rules alone, since they need its sizes and targets of calls. The lowest
  count is 2: once is not again.
- Left: `dz live`, `dz trace show`, the session page.
