# M5, step 1: names of sessions from facts

- `packages/server/src/session-name.ts`: `summary.name` and `summary.activeMs` in `sessions/list`. Nothing shows
  them yet. The rules are in SPEC, "Local server protocol".
- `VendorBuiltins.toolUse`: the adapters say which tools edit files and which run commands, older names included.
- Checked: tests for edits, reads, no paths, one prompt, denied edits, paths outside the repository and of Windows;
  the names of 22 real sessions of two vendors.
- Deviation from the backlog: the most used skill is in the name only when no file is known, to keep names short.
- Limit: files changed by a shell command are not in the logs, so such sessions are named by their commands.
- Left: own names and pins (step 2), the UI (step 3), `dz trace list` (step 4).
