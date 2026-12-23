# Changelog

One version covers the npm packages `@daedalyze/*`, the IDE shells and the GitHub Action. The shells keep
their own notes: [VS Code](shells/vscode/CHANGELOG.md), [JetBrains](shells/jetbrains/CHANGELOG.md).

## Unreleased

- `dz` without arguments in a terminal shows a start screen: the harness at a glance, what matters now and the next command. In a pipe it prints the help, as before.
- `scan`, `lint`, `budget`, `drift` and `coverage` have colours, tables and bars in a terminal. Output to a file or a pipe, and JSON, are the same as before; `NO_COLOR` switches the colours off.
- "What matters now" at the top of the Context screen: up to five statements about the whole harness, the most important first, each with one button to the place to act.
- Fixed: findings dismissed in the Fix queue came back after the next import of sessions.
- New option `dz lint --fix`: shows the fixes that leave nothing to decide as one change and writes it once
  you confirm, or with `--confirm <id>` in a script.
- Web UI: **Fix** in the Fix queue and on the page of a component (key `F`). It shows the change of the
  files and what follows from it, and writes it once you confirm. For components never used in 20 or
  more sessions, rules written twice, missing descriptions and misspelt references of custom sources; other
  findings keep their recommendation.
- A plugin for JetBrains IDEs, 2025.3.1 and later: the UI in a tool window, findings in the editor.
  It is on the JetBrains Marketplace. Its `.zip` and the `.vsix` are attached to the GitHub release.
- The VS Code extension is on Open VSX, for Cursor, Windsurf and VSCodium; releases publish it there.
- New command `dz live`: lists the Claude Code sessions running in the repository and follows one,
  with tools, skills, agents, hooks and tokens as they are logged. Nothing is stored.
- Web UI: a new **Live** screen (Alt+8). It lists the sessions running in the repository, follows
  one or waits for the next, and shows it on the graph of its harness: calls fly to their tool,
  skill, MCP server or subagent and back, nodes grow with the tokens they added, failures, denials
  and compactions have effects of their own. Next to it: what the context is made of, a feed with
  the tokens of every call, and the components by tokens.
- Live gives every group of subagents a node and a colour of its own, with the name of each run
  around it; the phases of a workflow are groups.
- Live can show the command, search pattern or URL of each call: **Show commands**, off by default.
  Known kinds of secrets and home paths are cut out, and the text is never stored.
- Sessions can be replayed on the Live graph: **Replay** on the page of a session, or one of the recent
  sessions on the Live screen. Pause, drag to any moment, step between prompts, failures and
  compactions, and choose the speed. A running session can be paused, wound back and brought to the
  present again.
- Live gives hints: files read again without a change, calls that keep failing or being denied, hooks
  that block, results that fill the context. Each one leads to its moment in the session.
- Live and `dz live` show how much room the context has before a compaction, learned from earlier
  compactions of the same model in the imported sessions.
- Live and `dz live` tell when a Claude Code session is stopped until you give a permission or answer
  a question.
- Live can notify you while you look elsewhere: a session waits for you, needs a permission or an
  answer, ended in the middle of its work, or, if it is open on the screen, keeps failing.
  **Notify me**, off by default; in the browser and in VS Code.
- Fixed: agents started by a Claude Code workflow were missing from imported sessions, with all their
  calls and tokens. Sessions already imported are read again on the next import.
- Server: new methods `live/list`, `live/events` and `live/limits`.
- Custom sources: `root` and `index.file` may no longer lead outside the repository. Links inside it are
  followed. A skill in `<name>/SKILL.md` without a `name` is called after its directory, which changes its
  id. Edge lists accept relative paths and objects.
- Custom sources read YAML, JSON and TOML, several components from one file (`entries`), nested fields, hooks
  and MCP servers. See `docs/custom-harness.md`.
- Claude Code: files imported with `@path` count towards the context, and links to skills and rules are
  followed. Budgets of repositories that use them grow. Codex: links to skill folders are followed.
- Claude Code: `AGENTS.md` is read when there is no `CLAUDE.md`, as the CLI does since 2.1.277. Repositories
  with `AGENTS.md` only now show a Claude Code context; `dz drift` and `dz run` do not add the vendor.
- New lint rules `sources/*`: globs that match nothing, metadata that is not valid YAML, links that are not
  followed, and directories such as `.ai/` that no source describes.
- New command `dz edit`: changes the text, description, model, tools or paths of a component, removes it, or
  creates new ones from a patch file, for Claude Code and Codex. It shows the diff and what changes in
  findings and tokens, and writes only the change you confirm. Comments and formatting stay.
- The local server has the methods `edit/preview` and `edit/apply`.
- Fixed: in the copy of the repository made for a run, absolute links led to the original files. They lead
  into the copy now. Repositories with junctions can be copied on Windows.
- Fixed: ablation of a skill whose directory is a link removes the link, not the files it leads to.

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
