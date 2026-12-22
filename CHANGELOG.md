# Changelog

One version covers the npm packages `@daedalyze/*`, the VS Code extension and the GitHub Action.
The extension keeps its own notes in [`shells/vscode/CHANGELOG.md`](shells/vscode/CHANGELOG.md).

## 0.1.1-rc.0 (2026-12-22)

A pre-release that checks publishing from GitHub Actions (npm trusted publishing and
provenance). The packages are the same as 0.1.0. On npm under the tag `next`.

## 0.1.0 (2026-12-22)

First public preview.

### See and measure

- Adapters for Claude Code and Codex, and a `custom` adapter for a vendor-neutral layout
  described in `.daedalyze/config.yaml`. They only read files: hooks, plugins and MCP servers of
  the analysed repository never run.
- `scan`: inventory by vendor, layer and load mode, with token estimates. `--launch` sets the
  directory the vendor CLI starts in; `--user` adds the user layer, including the contents of
  enabled Claude Code plugins.
- `budget`: the context every agent loads at session start; `--base <ref>` shows the change
  against a git ref.
- `lint` with text, JSON and SARIF output; `drift` between vendors; `graph` as JSON, DOT or
  Mermaid.

### Past sessions

- `trace import` of Claude Code and Codex session logs: sizes, digests, names and paths, never
  prompt text. `trace list`, `trace show`, `coverage` of used, unused and unknown components.

### Testing a harness

- Scenarios in `.daedalyze/scenarios/` with deterministic graders and a model `judge`;
  `dataset validate`, `grade`, `import`, `mine`, `generate`, `accept`.
- `run`: the real vendor CLI in a Docker sandbox on a copy of the repository, with mocked MCP
  servers, a cost estimate, `--max-cost` and confirmation before anything is spent.
  `--ablate` compares runs without a component. `runs compare` checks repeat runs.
- Rule checks in `.daedalyze/rules/` and a status per rule (`rules`, `rules suggest`).

### Interfaces

- `serve` (JSON-RPC over stdio, HTTP and WebSocket on loopback) and `ui`, the web UI in the
  browser.
- `report` for pull requests and the GitHub Action `naruhin/daedalyze/action@v0`: lint findings,
  budget change and drift, as a comment and in code scanning.
