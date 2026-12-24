# M5, step 2: own names and pins of sessions

- `packages/store/src/labels.ts`: `LabelStore`, the file `labels.sqlite` in the user data directory, by vendor and
  session id. Reading never creates the file.
- `sessions/label` sets a name, a pin or both, also for a running session that is not imported yet. `label` is in
  `sessions/list`, `sessions/get`, `live/list` and `live/events`; `sessions/get` also has `summary` now.
- `workspace/changed` has a new reason, `label`, so other tabs of the same server refresh. Analyses stay cached.
- Checked: tests for deleting the cache and importing again, two processes, paging with pins, a blank name, a damaged
  file, a file of a newer version.
- Decision: pinned sessions come first only with `pinnedFirst`. Other screens take the first item as the newest.
- Decision: labels that cannot be read do not hide the sessions; the reason is told when a label is changed.
- Left: the UI, with search by own name (step 3), `dz trace list` (step 4).
