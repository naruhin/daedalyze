# Contributing

Issues and pull requests are welcome. For a larger change (a new vendor adapter, a change of the
IR or of the adapter contract) open an issue first, so the design can be agreed before the code.

## Setup

Node 22.13 or later and pnpm 10 or later. Docker only for `dz run` and its tests of the sandbox.

```sh
pnpm install
pnpm dz scan fixtures/basic/repo   # the CLI from the TypeScript sources
pnpm check                         # typecheck, lint and tests
```

The layout of the monorepo and the other commands are in the
[Development](README.md#development) section of the README. The specification is
[`docs/SPEC.md`](docs/SPEC.md) and the implementation log [`docs/PROGRESS.md`](docs/PROGRESS.md)
(both in Russian).

## Before a pull request

- `pnpm check` passes. CI runs it on Linux, Windows and macOS.
- A change of adapter output comes with `pnpm test:update`, and the diff of
  `fixtures/*/expected/*.json` reviewed by hand.
- A change of the shape of the IR bumps `IR_SCHEMA_VERSION` in `packages/ir` and regenerates the
  schemas with `pnpm schema`.
- A change of anything the GitHub Action bundles comes with the rebuilt `action/dist/`
  (`pnpm build`). CI fails when the committed bundle differs from the sources.

## Rules of the code

- Adapters only read files. They never execute hooks, plugins or MCP servers of a parsed
  repository.
- Semantics of one vendor stay in that vendor's adapter, not in `ir` or `adapter-kit`.
- Files under `fixtures/` are test data: their `CLAUDE.md`, `AGENTS.md`, skills and hooks are
  input for the adapters.
- Relative imports carry the `.ts` extension.
- Nothing is sent over the network without an explicit option; there is no telemetry.

## Releases

Maintainers release with a version tag; see [`docs/RELEASE.md`](docs/RELEASE.md).

By contributing you agree that your contribution is licensed under Apache-2.0.
