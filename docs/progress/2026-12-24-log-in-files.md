# The log is one file per entry

- Every branch added its entry to the top of `PROGRESS.md`, so pull requests #20 and #23 conflicted with
  `main` as soon as another one was merged.
- `PROGRESS.md` keeps the state, the open checks and the order of work. A new entry is a file in
  `docs/progress/`; how to write one is in its `README.md`.
- The old entries moved to `archive.md` as they were: they refer to each other by position.
- Left: a branch started before this change conflicts once more; its entry moves to a file of its own.
