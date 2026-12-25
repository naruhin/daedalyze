# Contributing

Issues and pull requests are welcome. For a larger change (a new vendor adapter, a change of the
IR or of the adapter contract) open an issue first, so the design can be agreed before the code.

## Setup

Node 22.15 or later and pnpm 10 or later. Docker only for `dz run` and its tests of the sandbox.

```sh
pnpm install
pnpm dz scan fixtures/basic/repo   # the CLI from the TypeScript sources
pnpm check                         # typecheck, lint and tests
```

The packages are listed in the [Development](README.md#development) section of the README. The
specification is [`docs/SPEC.md`](docs/SPEC.md), the state of the work
[`docs/PROGRESS.md`](docs/PROGRESS.md), the implementation log
[`docs/progress/`](docs/progress/README.md). To add a vendor, read [`docs/ADAPTERS.md`](docs/ADAPTERS.md);
to add a look to the Live screen, [`docs/LOOKS.md`](docs/LOOKS.md).

Other commands:

```sh
pnpm test           # tests only
pnpm test:update    # rewrite golden output after an intended change, then review the diff
pnpm schema         # regenerate packages/ir/schema/*.json after an IR change
pnpm format         # Biome formatting and safe fixes
pnpm build          # web UI, VS Code extension, GitHub Action bundle
pnpm build:packages # compile the published packages into dist/ (after pnpm build)
pnpm release:version X.Y.Z   # one version in every package, the IDE shells and the action
pnpm tsx scripts/scan.ts <repo> [--launch <dir>] [--user]   # debug dump of the merged IR
pnpm tsx scripts/log-shape.ts <session id | file.jsonl>     # structure of a session log, no content
pnpm --filter @daedalyze/ui shot context map --size 1280,800   # screenshots of the demo UI
```

The images in `docs/assets/screens/` are shots of the demo UI, which holds made-up data only. The `cli-*.svg` there are
drawn from the real output of the commands on a made-up repository: after a change of a terminal screen run
`pnpm tsx scripts/terminal-shots.ts`. Never use screenshots of a real repository there.

## Fixtures

Each has `repo/` and golden output in `expected/`:

- `basic`: a small repository configured for both vendors.
- `workspace`: several projects with their own `.claude/` and a fake home directory (`home/`)
  for the user layer, including decoy files the adapters must never read.
- `managed`: the managed layer of Claude Code on top of the other layers.
- `codex-plugins`: plugins of Codex installed in a fake home directory.
- `custom-spec`, `custom-layouts`, `custom-data`: layouts read by the `custom` adapter.
- `traces/claude-code`, `traces/codex`: synthetic session logs of each vendor (current and old
  formats) and the golden events.

## Before a pull request

- `pnpm check` passes. CI runs it on Linux, Windows and macOS, and on
  Linux also with the oldest supported Node.js and the later LTS versions.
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
