# Daedalyze for JetBrains IDEs

See what your coding agents load, what they actually use, and what is broken in their setup.

The plugin shows the Daedalyze UI in a tool window and the findings as an inspection in the editor.
It analyses the open project (`CLAUDE.md`, `AGENTS.md`, `.claude/`, `.codex/`, `.github/`, `.cursor/`, `.opencode/`, `.mcp.json`) and the
session logs of Claude Code, Codex, GitHub Copilot CLI and OpenCode on your machine. Sessions of Cursor are not read.

## Requirements

- An IntelliJ-based IDE, 2025.3.1 or later, with the embedded browser (JCEF), which JetBrains ships
  by default.
- Node.js 22.15 or newer on the `PATH`. Without it the plugin offers to download a pinned copy from
  nodejs.org, checks its SHA-256 and keeps it in the system directory of the IDE.

## Use

- **Tools → Daedalyze → Open Daedalyze**, or the Daedalyze icon on the right.
- **Import Sessions** brings in local sessions of Claude Code, Codex, Copilot CLI and OpenCode: with them you also see what
  was used. With **Import New Sessions on Opening** in the same menu the plugin does it by itself from then on, in
  the background, whenever this project opens. It is off until you turn it on, and the choice is not shared with
  the project.
- **New** at the top creates a skill, an agent, a command, an instruction, a hook, an MCP server or a workflow of several agents, and shows the files before writing them.
- **Fix…** in the Fix queue (key `F`) shows the change of the files and writes it once you confirm.
- **Structure** draws the whole harness as a graph: what each agent loads, may invoke and may delegate to. Big groups open as a list, and a filter finds a component by name or path.
- **Live** follows a running session of Claude Code, Codex, Copilot CLI or OpenCode on the graph of its harness, and replays past ones. **Map** shows all running sessions of the repository at once. **Notify me** tells when a session waits for you, ended, may be stuck or is close to a compaction.
- **Tests** runs your scenarios with the real agent in a Docker sandbox. The runs, the estimate and the cost limit come first. This calls a model with the key in the
  environment of the IDE and costs money.
- **Trends** shows past sessions week by week, and before and after a commit that changed the harness.
- `Ctrl+K` (`⌘K`) in the tool window opens its command palette, `?` a glossary and the keys.
- **Settings → Tools → Daedalyze**: theme, your personal files (`~/.claude`, `~/.codex`, `~/.copilot`, `~/.cursor`, `~/.config/opencode`), path of Node.js.
- **Settings → Editor → Inspections → Daedalyze** turns the findings in the editor off.

Changes of harness files are picked up when the IDE sees them: at once for its own edits, on
returning to the IDE window for edits made elsewhere. **Reload Harness** reads them again right away.

## Privacy

Everything runs locally, in a Node.js process the plugin starts; there is no telemetry. Only scenarios started on the **Tests** screen call a model. Files of
the harness change only through **Fix**, **New component**, **Hand work to**, **Copy to** and **Delete**, exactly as you saw and confirmed. The hooks and plugins of the
project run only inside the Docker sandbox of the scenarios you start; its MCP servers never run. Of session logs it stores
sizes, digests, names and paths, not the text of prompts or results. The only download is Node.js,
after you agree to it.

## Building from source

JDK 21. The server and the UI are the bundles of the VS Code extension:

```sh
pnpm --filter daedalyze-vscode build   # dist/daedalyze.mjs and media/ui of shells/vscode
cd shells/jetbrains
./gradlew test buildPlugin             # build/distributions/daedalyze-jetbrains-X.Y.Z.zip
./gradlew runIde -PideProject=<directory>   # an IDE with the plugin; the page is on localhost:9229
./gradlew verifyPlugin -PverifyAlso=2026.3.2   # binary compatibility
```

The first build downloads IntelliJ IDEA (about 1.5 GB). Install the `.zip` with
**Settings → Plugins → ⚙ → Install Plugin from Disk**.

| File                 | What it holds                                                               |
| -------------------- | --------------------------------------------------------------------------- |
| `RpcConnection.kt`   | JSON-RPC over the stdio of `daedalyze serve --stdio`                        |
| `ServerClient.kt`    | The server process: lazy start, restart with backoff, launch failures       |
| `NodeRuntime.kt`     | Finding Node.js, the pinned download                                        |
| `HarnessFiles.kt`    | Which files belong to the harness, which reported files may be opened       |
| `HarnessService.kt`  | The project service: state, notifications, reload, import                   |
| `HarnessPanel.kt`    | The JCEF panel: messages of `packages/ui/src/transport.ts`, files of the UI |
| `Page.kt`            | The page: content security policy, the bridge script                        |
| `IdeColors.kt`       | IDE colours under the `--vscode-*` names the UI reads                       |
| `Ide.kt`             | Tool window, inspection, actions, start-up                                  |
