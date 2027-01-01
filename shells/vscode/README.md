# Daedalyze for VS Code

See what your coding agents load, what they actually use, and what is broken in their setup.

Daedalyze analyses the agent harness of the open folder — `CLAUDE.md`, `AGENTS.md`, `.claude/`,
`.codex/`, `.github/`, `.cursor/`, `.opencode/`, `.mcp.json`: instructions, rules, skills, agents, hooks and MCP servers of
**Claude Code**, **Codex**, **GitHub Copilot CLI**, **Cursor** and **OpenCode** — and connects it with the session logs on
your machine. Sessions of Cursor are not read.

## What you get

- **Context of every agent.** **Daedalyze: Open** shows what each agent loads at session start,
  how many tokens each item costs, and whether past sessions ever used it. Items loaded every
  time but never used are your _dead weight_.
- **What matters now.** Up to five statements about the whole harness, each with one button to the place to
  act.
- **Fix queue.** Findings ranked by the tokens they cost. **Fix…** shows the change of the files and writes it
  once you confirm; a finding without a fix can be copied as a task for your coding agent. Keys: `J`/`K` move, `F` opens the fix, `O` opens the file, `C` or `Enter` opens the
  component, `D` hides a finding, `U` brings it back.
- **Component pages.** Where a component loads, the sessions that used it, its findings and a
  link to the exact line.
- **Sessions.** Imported sessions with their outcome and context growth; a session page with a
  context chart synced to the lanes of agents and tools.
- **Structure.** The whole harness as a graph: what each agent loads, may invoke and may delegate
  to, and which of those links the sessions used. Drag a tile onto the graph to
  create something there, or a node onto the bin to delete it; **Hand work to…** builds a
  chain of agents. Big groups open as a list, and a filter finds a component by name or path.
- **Usage map.** Agents, components and sessions, coloured by the tokens they cost.
- **Trends.** Past sessions week by week, and before and after a commit that changed the harness.
- **Live.** A session of Claude Code, Codex, Copilot CLI or OpenCode that runs now, on the graph of its harness: calls, failures and
  denials as they happen, and the tokens each of them added. It only watches. **Notify me** tells when a
  session waits for you, ended, may be stuck or is close to a compaction; you choose which. Past sessions can be replayed on the same graph.
  **Map** shows all running sessions of the repository at once: who works, and who waits for you.
- **New component.** **New** at the top creates a skill, an agent, a command, an instruction, a hook or an MCP server for the vendors of the
  repository, and shows the files before anything is written. **Workflow** in
  the same form makes several agents that share a task.
- **Vendors.** What differs between the vendors, such as Claude Code and Codex, in the same repository. A component one of them
  lacks can be copied to it; what is lost on the way is named first.
- **Tests.** Scenarios, tasks with the result you expect, run with the real agent in a Docker sandbox. The runs, the estimate and the cost limit
  come first, and **Stop** ends them. This calls a model with the key in the environment of the editor and costs money.
- **Components view** in the activity bar: components by vendor and kind with token counts
  (`≈` marks a local estimate). Click to open the file.
- **Problems panel.** Lint, budget, log and drift findings next to your other diagnostics.
- **Command palette** inside the panel: `Ctrl+K` jumps to any screen, component or session.

Run **Daedalyze: Import Sessions** to bring in your local sessions of Claude Code, Codex, Copilot CLI and OpenCode;
without them you see the configuration, with them also what was used. **Daedalyze: Turn On Import of New
Sessions on Opening** does it by itself from then on, in the background, whenever you open this folder. The
choice is yours alone: it is not a setting that a repository could bring along.

**Daedalyze: Getting Started** opens a short walkthrough. `?` in the panel opens a glossary and the keys.

## Privacy

- Everything runs locally, in a Node.js process the extension starts. No telemetry. Only scenarios started on the **Tests** screen call a model.
- Files of the harness change only through **Fix**, **New component**, **Hand work to**, **Copy to** and **Delete**, exactly as you saw and confirmed. The hooks and plugins
  of the repository run only inside the Docker sandbox of the scenarios you start; its MCP servers never run.
- Session logs are reduced to sizes, digests, tool and skill names and file paths. The text of
  your prompts and of tool results is not stored.
- Your personal files (`~/.claude`, `~/.codex`, `~/.copilot`, `~/.cursor`, `~/.config/opencode`, `~/.agents`) are read only when you turn on
  `daedalyze.userLayer`. Files with credentials are never opened.

## Requirements

VS Code 1.96 or later, or an editor built on it (Cursor, Windsurf, VSCodium).

Node.js 22.15 or newer on the `PATH`, or set `daedalyze.nodePath`.

## Settings

| Setting               | Default | Meaning                                                                                                                |
| --------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| `daedalyze.theme`     | `ide`   | Panel colours: `ide` (follow the editor), `light`, `dark`, `daedalyze`                                                 |
| `daedalyze.userLayer` | `false` | Also count your personal files (`~/.claude`, `~/.codex`, `~/.copilot`, `~/.cursor`, `~/.config/opencode`, `~/.agents`) |
| `daedalyze.problems`  | `true`  | Show findings in the Problems panel                                                                                    |
| `daedalyze.nodePath`  | `""`    | Node.js executable; empty uses `node` on the `PATH`                                                                    |

Repository settings — budgets, lint rules, vendor drift exceptions — live in
`.daedalyze/config.yaml`. If it is broken, the analysis stops with the error (see the
**Daedalyze** output channel); saving the fixed file restarts it.

## Also available

- The `daedalyze` command line (`npm install -g @daedalyze/cli`): the same analysis in a terminal,
  `daedalyze ui` opens this interface in a browser.
- A GitHub Action that comments the context-budget change and the new findings on every pull
  request.

## Building from source

`pnpm --filter daedalyze-vscode build` builds the UI bundle, `dist/extension.cjs` and
`dist/daedalyze.mjs`, and copies the UI to `media/ui/` (`node scripts/build.mjs --skip-ui` reuses
an existing UI build). `pnpm --filter daedalyze-vscode package` produces a `.vsix`.
The pictures of the walkthrough in `media/walkthrough/` are SVGs in the colours of the editor theme. The icons in
`media/` come from the brand files in `docs/assets/` of the repository.
