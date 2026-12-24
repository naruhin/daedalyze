# CI checks the supported Node versions; the minimum is 22.15

- `ci.yml`: `pnpm check` also runs on Linux with Node 22.15.0, 24 and 26; the packed packages are installed and
  run on 22.15.0 as well.
- The first local run on 22.13, the declared minimum, found that 0.1.2 does not start there:
  `createZstdDecompress` of `node:zlib` (compressed Codex rollouts) exists only since 22.15; 22.14 lacks it too.
  The minimum is now 22.15 in `engines`, both shells, `action.yml` and the docs. Reading `.zst` only where Node
  can was the alternative; it would keep two minor versions at the price of sessions silently missing.
- Every job has `timeout-minutes`. On `main` the macOS job of 78d0f3f was held for 47 minutes by a machine
  GitHub had lost contact with; run again, it passed.
- Dependabot updates the npm dependencies monthly: minor and patch versions in one pull request, major ones
  apart, none younger than 7 days. `@types/node` stays on the major version of the minimum, `@types/vscode` is
  moved by hand.
- Checked: the tests and the packed packages on 22.15.0, 24.24.0 and 26.15.1 on Windows.
- Left: Node 23.0–23.7 has no zstd either but passes the version checks; the line is out of support.
