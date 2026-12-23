# Changelog

One version covers the npm packages `@daedalyze/*`, the IDE shells and the GitHub Action. The shells keep
their own notes: [VS Code](shells/vscode/CHANGELOG.md), [JetBrains](shells/jetbrains/CHANGELOG.md).

## Unreleased

- A plugin for JetBrains IDEs, 2025.3.1 and later: the UI in a tool window, findings in the editor.
  Its `.zip` and the `.vsix` are attached to the GitHub release.
- Releases can publish the VS Code extension to Open VSX, for Cursor, Windsurf and VSCodium.

## 0.1.1 (2026-12-23)

- The VS Code extension is published on the VS Code Marketplace.
- Web UI: a new **Structure** screen, the whole harness as a graph folded into groups by vendor,
  kind and folder. Links used in the sessions, set by the config and only possible differ in colour
  and dash. The server has a new method for it, `structure/get`.
- Web UI: the **Usage map** groups components the same way and colours rows and wires by tokens
  or by uses.
- A calmer look: rows instead of cards, new light and dark palettes. The theme `redline` is now
  `daedalyze`; the old name still works.
- Fixed: two processes opening a new store at the same time (two editor windows, or the CLI next
  to one) no longer fail with `database is locked`.
- New logo and icons.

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
