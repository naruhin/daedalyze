# I9, step 1: `dz doctor`

- `packages/cli/src/doctor.ts`: the checks, as text, in the terminal layout and as JSON. SPEC, "Doctor", has the table.
- `packages/store`: `inspectStore`, `storeLocations` and `TraceStore.openReadOnly` look at the stores without a
  migration, a move or a new file. `traceState` in `packages/server` counts the logs an import would read.
- `bin.ts` checks the Node.js version before it loads the rest: an older one failed on a missing export of `node:zlib`,
  before any command could say why.
- `HeadlessCli.credentialsHelp` in the adapter contract: how to get credentials is a fact of the vendor.
- Checked: a test for the failure and the advice of each check; one compares every file before and after, and fails when
  the stores are opened the usual way. Run on a real machine with Docker, the stores were unchanged. The Node.js guard
  was tried with a faked version, not with an old Node.js.
- Decisions: the CLIs that answer model calls are checked whatever the vendor of the harness is, since the judge asks
  Claude Code by default. The Codex CLI on the host is not checked: nothing starts it. An `adapter` in `sources` that does
  not exist is a problem here; other commands still pass over it.
- Left: `dz run` pointing to `dz doctor`, and the user documentation.
