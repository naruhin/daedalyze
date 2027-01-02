# Daedalyze: implementation specification

2026-12-20

## Goal and audience

Daedalyze is an open-source tool that shows, measures, tests and edits a team's agentic harness: instructions, rules, skills, agents, hooks and MCP servers.

**Problem.** A harness consists of dozens of files. Nobody sees which of them actually reach the context, what fires and which rules the model follows.

**Audience.** Developers, AI engineers, architects and tech leads who maintain a harness for Claude Code, Codex, Copilot CLI, Cursor or OpenCode, or a harness of their own next to any of them.

**Difference from existing tools.** Linters see only the config, session viewers see only the traces. Daedalyze binds the two together and does it the same way for several vendors.

**Names.** Packages are published in the npm scope `@daedalyze/*`, the CLI command is `daedalyze` with the short alias `dz`, the repository config is `.daedalyze/config.yaml`, the VS Code extension is `daedalyze-vscode`. The former working name is Harness DevTools (`hdt`).

**Product form.** A headless engine (library, CLI, local server), thin shells for IDEs and adapters for vendors. The project is completely free, the license is Apache-2.0.

### Non-goals

- A no-code builder of production agents for business. n8n and Dify cover this niche.
- An agent runtime of our own. Scenarios are always executed by the vendor's harness.
- A registry of skills and MCP servers of our own. The tool connects to existing ones.
- SaaS, hosting, paid features, telemetry.

## Design principles

Eight rules that govern all the decisions below.

1. **Files are the source of truth.** The only things the tool stores about a harness are a cache and run results. Everything else lives in the repository.
2. **Local-first.** Configs, traces and keys never leave the machine. There is no telemetry. Two things may be passed on, in a file the user writes and hands over: counts of use ([Usage of a team](#usage-of-a-team)) and what a machine loads, without its texts and values ([Two machines](#two-machines)). The tool itself sends nothing.
3. **Entities in the core, semantics in the adapter.** The core does not know when a vendor loads an instruction or whose layer takes precedence. It asks the adapter.
4. **Honesty about the source.** Every fact is marked as `observed` (seen in a trace), `computed` (derived from the vendor's rules) or `unknown`.
5. **Headless first.** Every feature is available from the CLI and API first, then from the UI.
6. **Frequencies instead of pass/fail.** An agent is nondeterministic, so every scenario runs N times and the report shows rates.
7. **Cost is visible before launch.** An estimate is shown before a run, and a hard cap is mandatory.
8. **Read without executing, write with a minimal diff.** Parsing a config does not run hooks or plugins. An edit changes only the affected lines. There are two exceptions, each its own command that says first what will run and asks: `dz launch`, and `dz budget --measure-mcp` ([Size of MCP tools](#size-of-mcp-tools)).

## Architecture

One TypeScript engine serves the CLI, CI and all the IDE shells; vendor specifics are isolated in the adapters.

In short, from the files and logs to what you see:

```mermaid
flowchart LR
  config["Harness files<br/>CLAUDE.md, AGENTS.md,<br/>.claude, .codex, .github, .cursor, .opencode, .mcp.json"] --> adapters
  logs["Session logs"] --> adapters
  adapters["Adapters<br/>one per vendor"] --> model["One common model"]
  model --> engine["Engine<br/>tokens, lint, coverage, drift"]
  engine --> cli["CLI"]
  engine --> ui["Web UI and IDEs"]
  engine --> action["GitHub Action"]
```

Adapters read files and run nothing. Everything after them is the same for every vendor, so the tools of one repository can
be compared.

In full:

```mermaid
flowchart TD
    VS[VS Code extension] --> UI
    JB[JetBrains plugin] --> UI
    BR["Browser, daedalyze ui"] --> UI
    UI["Web UI: one React bundle"] -->|JSON-RPC or WebSocket| SRV["Local server: JSON-RPC, HTTP, WebSocket"]
    SRV --> ENG
    CLI[CLI and CI] -->|directly| ENG
    subgraph ENG["Engine: logic shared by all vendors"]
        IR[IR and event schema]
        AN[Analyzer, budget]
        ST[Trace store]
        RN[Runner, graders]
    end
    ENG -->|"parse, resolveContext, run, importTrace, write"| AD
    subgraph AD["Adapters: a separate package per vendor"]
        A1[Claude Code]
        A2[Codex]
        A3[Copilot CLI]
        A4[Cursor]
        A5[OpenCode]
        A6[Custom layouts]
    end
    AD --> F[Harness files in the repository]
    AD --> L[Session logs and the vendor's headless CLI]
```

The IDE shells reach the engine through the local server, the CLI calls it directly. The engine does not read vendor files itself: everything goes through five adapter methods.

| Component       | What it does                                                                                      | Form                                                               |
| --------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Engine          | IR, analyzer, budget calculation, trace store, scenario runner, graders, reports                  | npm library                                                        |
| Adapters        | Parsing of vendor configs, load semantics, headless launch, trace normalization, writing of edits | A separate npm package per vendor                                  |
| CLI `daedalyze` | All engine features in the terminal and CI                                                        | Binary and npm package                                             |
| Local server    | JSON-RPC over stdio for the IDE shells, HTTP and WebSocket on localhost for the browser           | The `daedalyze serve` mode                                         |
| Web UI          | Screens for the context, components, harness graph, sessions, tests, editor                       | One React bundle                                                   |
| Shells          | Embed the bundle and start the server                                                             | VS Code extension, JetBrains plugin, `daedalyze ui` in the browser |

### Data flows

1. **Statics.** Repository files → `adapter.parse` → IR → analyzer and budget → findings.
2. **Facts.** Logs of past sessions and new runs → `adapter.importTrace` / `adapter.run` → events of the common schema → store.
3. **Binding.** Events refer to IR nodes. The binding yields coverage, rule statuses and findings such as "always loaded, never used".
4. **Editing.** UI → IR patch → `adapter.write` → file diff → confirmation → write.

### Storage

- `.daedalyze/` in the repository, committed: config, scenarios, rule checks, graph layout, lock file of installed components.
- The user cache outside the repository (`$XDG_CACHE_HOME`, `%LOCALAPPDATA%`, `~/.cache`): SQLite with
  the traces and the token counting cache; it can be deleted and rebuilt.
- The user data directory (`$XDG_DATA_HOME`, `%APPDATA%`, `~/Library/Application Support`,
  `~/.local/share`): `runs.sqlite` with the run results. They cost money and cannot be restored,
  so they are not kept in the cache. A database in the cache directory (before 2026-12-22) is moved
  on first access; if the file is held by another process, the old path stays in use.
  `labels.sqlite` holds the own names and pins of sessions, by vendor and session id: they survive
  deleting the cache and importing again. `usage-ids.json` holds a random id for each repository whose counts were exported.

## Data model: Harness IR

The IR is a typed graph of harness components, the same for all vendors; whatever does not fit the common fields is kept in the node's extensions instead of being lost.

### Nodes

| Kind          | What it is                                          | Example sources                                                                      |
| ------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `Instruction` | Permanent or path-scoped guidance                   | CLAUDE.md, AGENTS.md, `.claude/rules/*.md`, `.github/instructions/*.instructions.md` |
| `Rule`        | One atomic requirement inside an instruction        | A list item or paragraph of an instruction                                           |
| `Skill`       | A package of instructions loaded by its description | `SKILL.md`                                                                           |
| `Agent`       | A subagent or custom agent                          | `.claude/agents/*.md`, `.codex/agents/*.toml`, `.github/agents/*.agent.md`           |
| `Command`     | A slash command or saved prompt                     | `.claude/commands/`, `.opencode/commands/`                                           |
| `Hook`        | A lifecycle event handler                           | `settings.json`, `hooks.json`, an OpenCode plugin                                    |
| `McpServer`   | A connected MCP server                              | `.mcp.json`, `config.toml`, `opencode.json`                                          |
| `Tool`        | A built-in or MCP tool                              | The vendor's tool list, `tools/list` of the server                                   |
| `Permission`  | An allow or deny rule                               | allow/deny in the settings                                                           |
| `Plugin`      | A bundle of components                              | The plugin manifest                                                                  |
| `Document`    | A knowledge, context or reference file              | `.ai/context/*.md`, `.ai/references/*.md`; the adapter sets the subkind in `docKind` |

### Edges

- `contains`: instruction → rule, plugin → component, server → tool.
- `canDelegate`: agent → agent. That a text asks for an agent is no edge of the IR: `structure/get` adds it as `asks` (see "Hand-offs").
- `canUse`: agent or skill → tool.
- `canInvoke`: agent → skill or command.
- `matches`: hook → event and tool.
- `scopedTo`: instruction → path glob.
- `overrides`: the node the vendor uses → the next of the same name it wins over. With three layers this is a chain. The order of the layers is the vendor's (for skills of Claude Code the user layer beats the project, for agents the other way round), so the adapters build these edges. A losing node gets `load: "never"`, `ext.notLoaded: "overridden"` and `ext.overriddenBy`.
- `references`: a node refers to the file of another node (a path or link in the text, a list in the frontmatter). For Claude Code also: agent → the skills it preloads, and agent, skill or command → the MCP servers named in its tools or `mcpServers`.

### Common node fields

```ts
interface IRNode {
  id: string; // stable: vendor + kind + layer + name
  kind: NodeKind;
  name: string;
  vendor: VendorId;
  layer: "managed" | "user" | "project" | "local" | "plugin";
  source: { file: string; range: [start: number, end: number] };
  tokens?: { count: number; method: "api" | "local" };
  load: "always" | "conditional" | "on-invoke" | "instructed" | "never";
  raw: unknown; // the vendor's original fields, unchanged
  ext?: Record<string, unknown>; // typed adapter extensions
}

interface AgentNode extends IRNode {
  description?: string;
  tools?: string[];
  model?: string;
  status?: "active" | "proposed" | "deprecated";
}

interface SkillNode extends IRNode {
  description?: string;
  triggers?: string[]; // phrases by which the model picks the skill
}

interface DocumentNode extends IRNode {
  docKind?: string; // context, reference, knowledge, etc.
}

interface HookNode extends IRNode {
  event: HookEvent; // normalized name
  rawEvent: string; // the vendor's name
  matcher?: string;
  handler:
    | { type: "command"; command: string }
    | { type: "code"; file: string } // OpenCode plugins
    | { type: "opaque" };
}
```

### Load modes

| `load`        | Who loads it                                                                                                                                                                                                                                                                                                                       |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `always`      | The harness at session start                                                                                                                                                                                                                                                                                                       |
| `conditional` | The harness when a condition is met, for example access to a file from `scope.paths`                                                                                                                                                                                                                                               |
| `on-invoke`   | The name and description are visible to the model for selection; the harness loads the body on invocation                                                                                                                                                                                                                          |
| `instructed`  | The harness never loads it. The content reaches the context only if the model follows an instruction to read the file. Unlike `on-invoke`, nothing is listed to the model, loading is an ordinary file read, and whether it happens depends on whether the model obeyed. The sources of the instruction are the `references` edges |
| `never`       | Does not reach the model's context (hooks, permissions)                                                                                                                                                                                                                                                                            |

By default `resolveContext` does not include `instructed` nodes in any phase. `instructedBy(ir, nodeId)` from `adapter-kit` answers who tells the model to read them. Whether they were read can be checked only from traces.

IR schema version: `0.2.0`.

### Rule selection

A rule candidate is a top-level list item with its continuation lines. Fenced code is skipped; numbered items in sections with a heading such as "Steps", "Шаги", "Verification", "Проверка" count as procedure steps and do not become rules. Every candidate gets `ext.ruleConfidence` (`high` or `low`) and `ext.ruleSignal`, the reason for the rating. The order of the checks:

1. The item consists only of a path, a link or code: `low` (`path`, `link`, `code`).
2. The item has the form of a definition, `**Label**: value`: `low` (`definition`), even if the value contains a marker.
3. The item contains a directive marker (`must`, `never`, `always`, `do not`, `don't`, `should`, `only`, `avoid`, `всегда`, `никогда`, `нельзя`, `запрещено`, `должен` and its forms, `нужно`, `обязательно`): `high` (`marker:<marker>`).
4. The item starts with a verb in the imperative (`Run ...`, `Keep ...`, `Используй ...`, `Пишите ...`) or with a negation `Не ...`, `No ...`: `high` (`imperative:<word>`). English verbs come from a dictionary; Russian ones are recognized by imperative endings and a short dictionary.
5. Otherwise: `low` (`no-marker`).

Item 4 refines the original plan: without it the `strict` mode discarded most of the real requirements, because they are written in the imperative without markers.

```yaml
# .daedalyze/config.yaml
rules:
  mode: strict # strict: only high goes into the IR; all: every candidate
  markers: [prefer, рекомендуется] # added to the built-in list
```

The config is read by `readConfig` from `adapter-kit`; an invalid config is a `ConfigError`, it is not silently ignored. The exact granularity of rules remains an open question; classification by a model will appear in the `--deep` set.

### IR requirements

- `source` is mandatory for every node: jumping to the file, lossless writes and IDE diagnostics depend on it.
- A `Rule` gets an identifier from a hash of its normalized text. If the text of a rule has changed, the checks attached to it are marked stale.
- The schema is described in Zod and published as a versioned JSON Schema. An incompatible change raises the major version and breaks the adapters' conformance tests explicitly.
- Several vendors in one repository give one IR with several subtrees. The drift report is built on this.

## Trace schema

All vendor logs and run events are brought to one event schema; coverage, context analysis and rule statuses are built on it.

| Event                             | Key fields                                                     |
| --------------------------------- | -------------------------------------------------------------- |
| `session.start`, `session.end`    | vendor, version, model, working directory, source (log or run) |
| `instruction.loaded`              | IR node, reason (start, lazy load by path), tokens             |
| `prompt.submitted`                | size in tokens, reference to the scenario                      |
| `model.call`                      | model, input, output and cached tokens, duration               |
| `tool.call`, `tool.result`        | tool, input digest, result size in tokens, status, duration    |
| `skill.invoked`                   | IR node, who invoked it                                        |
| `agent.spawned`, `agent.returned` | IR node, parent, tokens of the returned result                 |
| `hook.fired`                      | IR node, event, decision (allow, block, modify), duration      |
| `mcp.call`                        | server, tool, response size                                    |
| `context.compacted`               | tokens before and after                                        |
| `permission.requested`            | tool, decision                                                 |
| `error`                           | type, message                                                  |

### Common event fields

- `ts`, `sessionId`, `turn`, `agentPath` (the path from the root agent to the subagent).
- `vendor` and `origin`: `observed` or `computed`.
- `refs`: identifiers of the IR nodes the event relates to.

### Requirements

- Attribute names follow the OpenTelemetry GenAI semantic conventions where those exist. `dz trace export` writes a session as OTLP, so that it opens in other tools for traces (see "Export to OTLP").
- An event that could not be bound to an IR node is not discarded. It becomes a finding: a component that is not in the config was invoked, or the config changed after the session.
- Bodies of prompts and tool results are not stored by default, only sizes and digests. Full content is enabled by a flag and stays local.
- The store is SQLite. Raw vendor logs are not copied; a reference to the file and an offset are stored.

### Export to OTLP

`otlpTraces` in `packages/engine/src/otlp.ts` turns the events of a session into one `ExportTraceServiceRequest`; `dz trace export` writes it on one line, as the file receiver of the OpenTelemetry Collector reads it.

- **Names** are those of the GenAI semantic conventions, release 0.1.0 of their own repository (`GEN_AI_CONVENTIONS`, also in the scope of the file). They are still in development, so a newer release is taken on purpose, with a look at what was renamed. Own names start with `daedalyze.`.
- **Spans.** `invoke_agent` for the session and each subagent, `chat` for a model call, `execute_tool` for a tool call. A subagent is below the call that started it, else below the agent it belongs to. All other events are span events on the call they name, else on the agent.
- **Ids** are digests of the vendor, the session and what the span is about: the call id with its number, the number of the model call in its agent. The same log gives the same ids, also when the session has gone on.
- **Tokens.** The conventions count cached tokens in `gen_ai.usage.input_tokens`, the events keep them apart, so they are added up.
- **Nothing is made up.** Without a logged duration a model call has no length. `gen_ai.provider.name`, which the conventions require, is left out: no log says who served the model (Claude Code may use Bedrock).
- **Left out:** paths, the branch, commands of hooks, messages of errors.

### Fields added in IR 0.3.0

The event schema is versioned together with the IR (`IR_SCHEMA_VERSION`).

| Field                                            | Where                             | Why                                                                           |
| ------------------------------------------------ | --------------------------------- | ----------------------------------------------------------------------------- |
| `source {file, line}`                            | common                            | a reference to the log line instead of a copy                                 |
| `from: "log" \| "run"`                           | `session.start`                   | the former `source`; that name is taken by the log reference                  |
| `gitBranch`                                      | `session.start`                   | the branch the session ran on                                                 |
| `file`                                           | `instruction.loaded`              | path of the loaded file; the event is bound to a node by it                   |
| `bytes`                                          | `prompt.submitted`                | prompt size without the text                                                  |
| `cacheWriteTokens`                               | `model.call`                      | writes to the prompt cache, separate from reads (`cachedTokens`)              |
| `paths`, `inputDigest`                           | `tool.call`                       | files of the file tools; SHA-256 of the input instead of the input            |
| `resultBytes`                                    | `tool.result`                     | exact size of the result; the vendor does not report tokens per result        |
| `by`, `callId`                                   | `skill.invoked`                   | who invoked it (the model, or the user with a command), link to the tool call |
| `agentId`, `callId`, `totalTokens`, `durationMs` | `agent.spawned`, `agent.returned` | link from the subagent to the call and to its own events (`agentPath`)        |
| `hookName`, `command`, `exitCode`, `callId`      | `hook.fired`                      | binding to the hook node by event, matcher and command                        |
| `tokensAfter` optional, `trigger`                | `context.compacted`               | old Claude Code versions do not write the size after compaction               |

### Binding events to the IR

The engine does the binding (`bindEvents`), with no knowledge of the vendor.

- By name, only among nodes of the session's vendor: `skill.invoked` → skill or command; `agent.*` → agent; `mcp.call` → MCP server; `hook.fired` → a hook with the same raw event, a matching matcher and the same command. A vendor that logs only the event its hooks run at says so in `builtins.hookRuns`, with other names of events and tools that config files may use: the event then stands for every hook that fits, and one that fits none is no finding as long as the event has hooks at all. The name matches exactly or in qualified form (`owner:name`, `plugin:name`).
- By path, for any vendor: `instruction.loaded.file` and `tool.call.paths` → the node whose file equals the whole path relative to the repository root (or `~/`). This makes reads of `instructed` files of the `custom` adapter from a Claude Code session visible. Files that a shell command prints with a plain reader count too (`shellReadPaths` in `adapter-kit`), except for path-scoped instructions: Claude Code applies those when a file tool opens a file.
- An event with a name that is not in the config is a `trace/unknown-component` finding. The adapter lists the components the vendor ships itself in `builtins`; they give no finding. A name with `*` at the end sets a prefix: this is how Claude Code lists the connectors of a claude.ai account (`claude_ai_*`), which are not described in any config file. An entry `{name, since, until}` limits the name to vendor versions (`since` inclusive, `until` exclusive); the name is checked against the session's `vendorVersion`, and a session without a version matches any entry. The Claude Code lists were extracted from the bundles of npm releases 1.0.0 to 2.1.353 on a sample of versions; a range is extended to the neighboring checked releases, and a name behind a flag or a plan counts as built-in.

## Adapter contract

Support for a vendor is added as a separate package that implements one interface and declares which capabilities it has; the core does not change.

```ts
interface HarnessAdapter {
  id: VendorId; // "claude-code" | "codex" | "copilot-cli" | "cursor" | "opencode" | string
  upstream: string; // supported range of vendor versions
  capabilities: {
    instructionLoad: "observed" | "computed" | "unknown";
    hooks: "declarative" | "code" | "none";
    traceImport: boolean;
    headlessRun: boolean;
    mcpMock: boolean;
    write: boolean;
  };

  detect(repo: RepoRef, layers?: LayerSet): Promise<Detection | null>; // layers as in parse
  parse(repo: RepoRef, layers: LayerSet): Promise<HarnessIR>;
  diagnose?(repo: RepoRef): Promise<SourceDiagnostic[]>; // what was skipped or could not be read
  forbiddenGrants?(
    ir: HarnessIR,
    repo: RepoRef,
    layers: LayerSet,
    denied: string[],
  ): Promise<ForbiddenGrants>; // for the policy
  otherRuns?(ir: HarnessIR, repo: RepoRef): Promise<OtherRun[]>; // for the question of `dz launch`
  resolveContext(ir: HarnessIR, at: ContextPoint): LoadedItem[];
  builtins?: {
    agents?: BuiltinName[];
    skills?: BuiltinName[];
    mcpServers?: BuiltinName[];
    hookRuns?: HookRuns; // the log names the event of hooks, not each hook
  }; // components of the vendor itself; `*` at the end is a prefix; BuiltinName = string | {name, since?, until?}
  traceSources?(repo: RepoRef, options?: { from?: string }): Promise<TraceSource[]>;
  importTrace?(source: TraceSource): AsyncIterable<TraceEvent>;
  liveSessions?(repo: RepoRef): Promise<LiveSession[]>; // sessions that run now
  followTrace?(source: TraceSource, options?: { texts?: boolean; ended?: boolean }): TraceFollower; // events of a growing log; with `texts`, the text of a call next to its event
  traceVersion?: number; // raised when an import fix changes the events of unchanged logs
  run?(scenario: Scenario, sandbox: Sandbox, limits: RunLimits): AsyncIterable<TraceEvent>;
  cli?: { command: string }; // the CLI a person works in, for `dz launch`
  handsOn?(from: IRNode, to: AgentNode): HandsOn; // may it have an agent started, and what decides it
  instructionFile?(about: { dir: string; name: string; paths?: string[] }): string | Cannot; // for `dz transfer`
  ownParts?(node: IRNode, text: string): { fields: string[]; syntax: string[] }; // what only this vendor understands
  runs?: RunFacts; // rights of a hook or a server, and tool names for matchers, for the preview of a new one
  readTools?: string[]; // tools that cannot change files, for an agent of `dz init`; absent where one agent cannot be limited
  write?(ir: HarnessIR, patch: IRPatch, repo: RepoRef): Promise<WriteResult>; // file edits, or why the patch is refused
  entitySchemas?(): Record<NodeKind, JSONSchema>; // editor forms
}
```

### What each method does

- `detect` finds the vendor's files, from the root down to the launch directory, and the version of the installed CLI. `borrowed` says that the vendor only reads files written for another one. `apart`, next to it, says that such files are too common to show that the vendor is used: the host keeps its part out of the merged IR, the findings and the edits, and gives its budget on request. A vendor that a custom source, or the config itself at its top, names under `usedBy` is not kept apart. With the layer `user`, files in the home may show a vendor too; it is then `borrowed`.
- `parse` builds the IR from the files of all layers. Harness code is not executed.
- `diagnose` reports what left no node behind: a glob without files, metadata that cannot be parsed, a link that is not followed, a directory nothing describes. It is called also when `detect` finds nothing. `lint` turns each of these codes into a rule `sources/<code>`. The `custom` adapter reports all four, and a source in the home directory that is not read (`sources/home-not-read`); the host adds a harness that only another launch directory reaches (`sources/nested-harness`) the plugins a repository offers to others, by the file an adapter names in `marketplace` (`sources/unread-plugins`), and links that git checked out as text files, whose components it leaves out (`sources/links-as-text`); Claude Code and Codex report the links and imports that are not read. All three also report hooks of the repository whose script is not there (`security/missing-hook-script`): only the first command of a line counts, and only with a path that can be told without running anything. The adapter says what its variables mean and where a relative path starts. Claude Code and Codex report settings that leave the shell without limits (`security/unrestricted-shell`), also of the user and managed layers when those are read. A diagnostic may have a `level` of its own; the config still decides. Permission rules are not nodes of the IR: there may be hundreds, and their commands may hold tokens.
- `forbiddenGrants` takes the permissions a policy forbids, in the rule syntax of the vendor, and says which of them the agent has without being asked: by an allow rule, by the permission mode, or because the vendor never asks. A pattern that is no permission of this vendor comes back as `unread`. The text of a rule stays in the adapter, since it may hold a token; the engine gets a digest and the place. Absent where the permissions of a vendor are not read; the policy is then reported as not checked. Only Claude Code has it.
- `resolveContext` answers what reaches the context of a given agent at a given point: session start, work with a file by path, a skill invocation. All the semantics of loading and precedence live here.
- `traceSources` finds the vendor's sessions that ran in the repository or below it. It reads directory listings and the working directory recorded in the log, and does not open logs of other projects. With `from` it takes the sessions from the given file or directory as is.
- `importTrace` reads the logs of one session (`TraceSource`: the main file and the subagent logs) and yields events. Prompts, tool inputs and tool results are reduced to sizes and digests inside the method. Where many sessions share one file, `TraceSource.revision` names the state of the session, and the store compares it in place of size and mtime.
- `liveSessions` finds the sessions that run in the repository now. It reads the vendor's own list where there is one; it starts nothing and sends no signals to processes.
- `followTrace` reads a log while it is written. Every `poll()` yields new and changed events with a constant number `seq`: an event with a known `seq` replaces the earlier one (the decision of a hook comes after its start). The events are those of `importTrace`, reduced in the same way, but without `session.end`; the conformance suite checks this on a growing log. `reset` means that the log was rewritten and everything starts over. With `ended` the log is complete, and there is no need to wait for unfinished parts.
- `headless` describes the vendor's CLI for a run in the runner's sandbox: the npm package and version, authorization variables, the launch command (`invocation`), allowed hosts, files for an empty home directory and reading of the outcome (`collect`: status, cost, events from the session log, tool inputs, the last answer). The `supports` field says which limits the CLI enforces itself.
- `run` is a fallback for a vendor that launches itself, without the runner's sandbox.
- `write` turns an IR patch into minimal file edits that preserve formatting and comments. It does not write files itself. An edit is a replacement or an insertion of lines (`range`, `newText`), a new file (`create`) or a deletion of a file. The operations are `remove`, `setText`, `setField` and `create` (see "Editing"). What the adapter cannot express it refuses with a reason for each operation; one refused operation refuses the whole patch. Ablation uses `remove`. A `create` of a skill can name files of another skill to copy next to it (`copies`); a script stays executable.
- `notInFiles` is a sentence about what counts for the vendor but is in no file, such as rules set in its app. It is shown next to the numbers, which would look complete without it.
- `harnessFiles` names the places of harness files in a repository as globs, those read from the launch directory up to the root apart from those read in any directory. It tells which commits changed the harness, also where a file is gone by now ("Trends"). Files outside them that were parsed, such as an import, count as well.
- `instructionFile` says where the vendor keeps an instruction for a directory or for path patterns, or why it has no such place. `ownParts` names the metadata fields and the pieces of text that another vendor would not understand. Both serve `dz transfer`, so that no adapter has to know another vendor. `asRun` does the same for a hook or an MCP server: it gives it in the words of a `create` operation, with what does not fit into them.

### Base vendors

| Vendor                                                                                | Instructions                                                                                                 | Agents and skills                                                                                 | Hooks                                                   | Instruction loading                      | Headless                                                 |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------- |
| [Claude Code](https://code.claude.com/docs/en/hooks)                                  | CLAUDE.md, `.claude/rules/`                                                                                  | `.claude/agents/*.md`, `.claude/skills/`                                                          | declarative, `settings.json`                            | observed (the `InstructionsLoaded` hook) | `claude -p`                                              |
| [Codex](https://developers.openai.com/codex/config-advanced)                          | AGENTS.md                                                                                                    | `.codex/agents/*.toml`, `.agents/skills/`                                                         | declarative, `hooks.json` or `[hooks]` in `config.toml` | computed                                 | `codex exec`                                             |
| [Copilot CLI](https://docs.github.com/en/copilot/reference/customization-cheat-sheet) | `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`, AGENTS.md, CLAUDE.md, GEMINI.md | `.github/agents/*.agent.md`, `.github/skills/`, those of `.claude/`, `.agents/skills/`            | declarative, `.github/hooks/*.json`                     | computed                                 | `copilot -p --output-format json`                        |
| [Cursor](https://docs.grok.com/build/agents-window/rules.md)                          | `.cursor/rules/**/*.mdc`, AGENTS.md, CLAUDE.md                                                               | `.cursor/agents/`, `.cursor/skills/`, those of `.claude/`, `.codex/`, `.grok/`, `.agents/skills/` | declarative, `.cursor/hooks.json`                       | computed                                 | `cursor-agent -p --output-format stream-json`, not built |
| [OpenCode](https://opencode.ai/docs/config)                                           | AGENTS.md, CLAUDE.md                                                                                         | `.opencode/agents/*.md`, `.opencode/skills/`, `.claude/skills/`, `.agents/skills/`                | code, plugins `.opencode/plugins/*.ts`                  | computed                                 | `opencode run --format json`                             |

The table records the state as of December 2026 according to the vendors' documentation. Formats change quickly, so every cell is rechecked when the adapter is written.

### Launch directory, nested directories and the user layer

`RepoRef` carries `launchDir` (the directory the CLI is launched from, relative to the root; the root by default) and `homeDir` (the home directory for the `user` layer, substituted in tests). `managedDirs` gives, per vendor, the system directory its `managed` layer is read from; an adapter names the directory of a platform in `managedDir`, or several of them, each with a key that starts with the vendor (`copilot-cli-policies`). `movedHome` gives the vendor directories that a variable moves out of the home (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `COPILOT_HOME`, `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME`; an adapter names its own in `homeVariable`, one or a list with the strongest first): their files keep the usual path in the IR. `discoverRoots(repo)` from `adapter-kit` returns the directories with signs of a harness (`.claude/`, `.codex/`, `.agents/`, `.opencode/`, `CLAUDE.md`, `AGENTS.md`, or a `.github/` with files for Copilot). For files of the `user` layer, `source.file` starts with `~/`; for the `managed` layer, with `managed:<vendor>/`. The server and the CLI read both layers with `--user`; with `--home` the managed directory and the variables of this machine are left out, because that home stands for another machine.

The behavior was checked against the vendors' documentation on 2026-12-20 (Claude Code: the pages memory, skills, sub-agents, settings, mcp, plugins, claude-directory; Codex: AGENTS.md, skills, config-advanced, hooks, subagents; the Codex documentation has moved to `learn.chatgpt.com/docs`).

| What                                              | Claude Code                                                                                                                                              | Codex                                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch directory and its ancestors up to the root | `CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules`, `.claude/skills`, `.claude/agents` are loaded at start; when agent names conflict, the nearest one wins | `AGENTS.md` from the project root to cwd, one file per directory: the first that exists of `AGENTS.override.md`, `AGENTS.md` and `project_doc_fallback_filenames`, also when it is empty; `.agents/skills` and `.codex/skills` from cwd to the root, six directories deep |
| Below the launch directory                        | `CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules`, `.claude/skills` of any subdirectory: on demand, when the model reads or edits a file in it             | Nothing is loaded                                                                                                                                                                                                                                                         |
| `settings.json`, `.mcp.json`                      | Only the launch directory; parent and nested ones are not read                                                                                           | `.codex/config.toml` and `.codex/hooks.json` of all directories from the root to cwd, only for a trusted project                                                                                                                                                          |
| User layer                                        | `~/.claude/`: `CLAUDE.md`, `rules/`, `skills/`, `agents/`, `commands/`, `settings.json`; the user's MCP servers are in `~/.claude.json`                  | `~/.codex/`: `AGENTS[.override].md`, `config.toml`, `hooks.json`, `agents/`; skills in `~/.agents/skills` (and the deprecated `~/.codex/skills`)                                                                                                                          |

How this is reflected in the IR:

- Claude Code. Nodes of the launch directory and its ancestors are `always` or `on-invoke`. `CLAUDE.md`, rules and skills of subdirectories are `conditional` with `scope.paths: ["<dir>/**"]` (for rules with `paths`, their globs prefixed with the directory). Skills, agents and commands that are not from the root get the name `<dir>:<name>`, as in Claude Code itself (`/apps/web:deploy`). Directories off the launch path are not read. Plugins are listed from `enabledPlugins` as `plugin` nodes with `ext.enabled` and the version from `~/.claude/plugins/installed_plugins.json`. With the user layer, an enabled plugin (the settings layer with the highest precedence decides) is opened from the installed copy: `installPath` if it is inside the home directory, otherwise `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/`. What is read: `.claude-plugin/plugin.json` (optional; `name` is the namespace), the skills `skills/*/SKILL.md` and the manifest's `skills` paths, commands and agents (manifest paths replace the default directories), hooks from `hooks/hooks.json` and the manifest, MCP servers from `.mcp.json` and the manifest (for equal names the later one wins). The components get the `plugin` layer, the name `<plugin>:<name>` (for MCP servers `plugin_<plugin>_<server>`, as in the tool names in the logs) and a `contains` edge from the plugin node. Manifest paths must start with `./` and must not leave the plugin directory; `.mcpb` bundles, LSP servers, output styles, monitors and `bin/` are not read. Entries of plugin MCP servers are redacted the same way as in `~/.claude.json`.
- Claude Code, managed layer (`/etc/claude-code`, `/Library/Application Support/ClaudeCode`, `C:\Program Files\ClaudeCode`). What is read: `CLAUDE.md`, `.claude/skills`, `.claude/agents`, `managed-settings.json` and then `managed-settings.d/*.json` by name, `managed-mcp.json`. The `claudeMd` key becomes an instruction node; `ext.textAt` says where its text is. `managed-mcp.json` switches off the MCP servers of the other layers, `allowManagedHooksOnly` their hooks, `strictPluginOnlyCustomization` their components: such nodes stay with `load: "never"` and the reason in `ext.notLoaded`.
- Claude Code, lists of MCP servers. `allowedMcpServers` of all settings layers add up (with `allowManagedMcpServersOnly` only those of the organization), `deniedMcpServers` of all layers add up too and win; the documentation names only the managed and the user settings, but Claude Code 2.1.358 counts them all. A refused server makes room for one of the same name in a weaker layer. A server that may not load stays with `load: "never"` and `ext.notLoaded` `mcp-denied` or `mcp-not-allowed`. Entries match by URL, by the exact command or by name; a server is compared as it is configured, before its secrets are taken out, and `${VAR}` is replaced with the variables of the machine. Without the user layer the lists of the user and the organization are not known. The rules differ from those of Copilot CLI in ports, in names and in what the organization deploys, so the two adapters share no code here.
- Claude Code, one name in several layers. Skills: managed, user, project; a skill beats a command. Agents: managed, project (the nearest directory first), user. MCP servers and the switch of a plugin: managed, local, project, user. Instructions and hooks of all layers add up.
- Codex plugins, with the user layer. The documentation is thin, so the semantics come from the sources of `openai/codex`. `[plugins."<name>@<marketplace>"]` of `~/.codex/config.toml` and of the project turns a plugin on or off; the installed copy is `~/.codex/plugins/cache/<marketplace>/<name>/<version>/` (`local`, otherwise the highest version). A plugin installed from the account's catalog has no entry in the config: `ext.enabledOrigin: "unknown"`. Skills are named `<plugin>:<skill>`; MCP servers keep their names, and a server of `config.toml` with the same name wins.
- Codex. An `AGENTS.md` that the vendor will not load in this session (below cwd, off the path, shadowed by an override, empty) stays in the IR with `load: "never"` and the reason in `ext.notLoaded`.
- Codex, `.codex/` of the directories from the root to cwd (compared with Codex 0.166 and 0.180). Hooks add up; `[features] hooks = false` switches all off. MCP servers are merged key by key, arrays replaced, the closest directory wins; the other definitions stay in the IR as overridden, with the file in their id. Of agents with one name the closest wins; in one directory `[agents.<name>]` wins over a file of `agents/`, and an agent whose `config_file` is missing does not load. Ids of hooks and agents below the root start with the directory: `codex:hook:project:apps/web:Stop:*:0.0`.
- Codex, the user layer (compared with Codex 0.166 and 0.180). `~/.codex/` is the weakest directory of the chain above. Its `AGENTS.override.md`, or `AGENTS.md` when that is missing or blank, comes before the project's and is not part of `project_doc_max_bytes`; fallback names do not count there. Skills come from `~/.agents/skills` and `~/.codex/skills`; those in `.system` are Codex's own (`ext.bundled`). Only the user's config can switch off a skill (`[[skills.config]]`) or a hook (`[hooks.state]`), and move the root (`project_root_markers`).
- Codex, trust: `[projects."<path>"] trust_level` counts per directory, its own entry before that of the root. A directory that is not trusted loses config, hooks and agents. When the launch directory is marked `untrusted`, no `AGENTS.md` of the project loads either; skills always load. All of it stays in the IR with `ext.notLoaded: "untrusted"`. Without any entry the project is taken as trusted.
- Codex, the managed layer (compared with Codex 0.166 and 0.180). The system directory (`/etc/codex`, `C:\ProgramData\OpenAI\Codex`) is a `.codex/` weaker than the user's, with `skills/`; an `AGENTS.md` in it does not load. `managed_config.toml` (on Windows in `~/.codex/`) is stronger than the project. Of `requirements.toml`: `[features]` fixes features, also `plugins`; `[hooks]` adds hooks; `allow_managed_hooks_only` leaves the hooks of the managed layer (`managed-hooks-only`); `[mcp_servers]` and `[plugins."<id>".mcp_servers]` list the servers that may run, by name and `identity` (`managed-mcp`), and an empty `[mcp_servers]` allows none, those of plugins included; `[marketplaces]` limits where plugins come from (`ext.disabledBy` of the plugin); `additional_developer_instructions` is an instruction. The check uses the real values of a server, the IR gets the redacted ones.
- Codex, secrets: of the MCP servers outside the repository the IR gets what `redactServer` keeps, switches, numbers and tool lists; of agents there a fixed list of keys. Nothing else of their configs is copied but hooks and `[plugins]`.
- `scope` was moved to the common node fields: not only an instruction can be conditional, but also a nested skill. For a skill in the `file-access` phase, only the metadata reaches the context.

Differences from the original plan:

1. Plan: "`.claude/` of nested roots is `conditional`". Fact: only `CLAUDE.md`, rules and skills are loaded conditionally. Agents and commands of nested directories are not documented and are not read; the `settings.json` of a nested directory is never read, so its hooks appear in the IR only when launched from that directory.
2. The plan did not account for ancestors of the launch directory. Claude Code loads their configuration at start, and so does the adapter.
3. Codex loads nothing below cwd. The earlier treatment of a nested `AGENTS.md` as `conditional` was a mistake and has been fixed.
4. The list of forbidden files in the home directory is wider than `.credentials.json`, `history.jsonl`, `projects/`, `sessions/`. The full list is `isSensitiveHomePath` in `adapter-kit`: transcripts, caches, session state, `plugins/data/`, `~/.claude.json`, and for Codex `auth.json`, `history.jsonl`, `sessions/`, `archived_sessions/`, `log/`, `memories/`; for Copilot CLI `config.json`, `providers.json`, `permissions-config.json`, the stores of MCP keys, `session-state/`, `logs/`, `plugin-data/`. The home directory is read and walked only through helpers that make this check.
5. `~/.claude.json` stays on the forbidden list. With the user layer, the Claude Code adapter takes from it only the MCP servers of the user scope (`mcpServers`), those of the local scope and the `disabledMcpjsonServers` of the launch directory (`projects[<directory>]`), through `readHomeJsonPart` from `adapter-kit`: the text of the file does not leave the helper. Server entries are cut down to `type`, `command`, `args`, `url`, `env`, `headers`; the values of `env` and `headers` are replaced with `<redacted>`, except `${VAR}` references; the query and the credentials are dropped from a URL; arguments that look like a secret or follow a flag such as `--api-key` are replaced. A server from `.mcp.json` that is listed in the `disabledMcpjsonServers` of any layer gets `load: "never"`.

Not implemented and still to be done:

- Claude Code: managed settings that are not files (the claude.ai console, a macOS profile, the Windows registry; they outrank the files), a plugin MCP server dropped because another server has its endpoint, `@path` imports (the content of an import is loaded together with `CLAUDE.md`, so it is `always`, not `instructed`), reading of `AGENTS.md` by Claude Code itself when there is no `CLAUDE.md`, `settings.local.json` in the root of the git repository (except on Windows).
- Codex: apps of plugins (`.app.json`), requirements from the cloud or a macOS profile, `[[remote_sandbox_config]]`, whether the files of a plugin are still those the user reviewed.
- Claude Code auto memory (`~/.claude/projects/<p>/memory/MEMORY.md`) is loaded at start but lies in the forbidden `projects/`. This is a deliberate blind spot for the sake of privacy.

### Context composition by vendor (`resolveContext`)

`LoadedItem` describes what exactly from a node reaches the context: `part` is `full` (the content), `metadata` (name and description) or `name` (only the name and path); `truncate` is the vendor's limit in characters or bytes; `origin: "unknown"` is an assumption that is not in the vendor's documentation. The limit values are adapter parameters (`CLAUDE_CODE_LIMITS`, `CODEX_LIMITS`); they are not in `ir` or `adapter-kit`.

| Point                         | Claude Code                                                                                                                                                                                                                                                                                         | Codex                                                                                                                                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Start, main agent             | The `CLAUDE.md` chain and rules without `paths` in full; skills and commands: name and description (the description is truncated to 1536 characters), except `disable-model-invocation`; descriptions of all subagents; MCP: names only (tool search defers the schemas), in full with `alwaysLoad` | The `AGENTS.md` chain under the shared budget `project_doc_max_bytes` (32 KiB, the deepest file is truncated); skills: name and path (without descriptions since 0.176); agent descriptions; MCP: names only |
| Start, subagent               | The agent body as the system prompt; the same `CLAUDE.md` chain unless `omitClaudeMd` is set; full bodies of the first 32 skills from `skills`; the parent's MCP. The subagent's skill list is not documented: `origin: "unknown"`                                                                  | The agent's TOML in full; the same `AGENTS.md` chain; the parent's skill list and MCP                                                                                                                        |
| File access, skill invocation | By `load` and `scope` (common implementation)                                                                                                                                                                                                                                                       | By `load` and `scope`                                                                                                                                                                                        |

`@path` imports of the project and local memory files are instructions of their own with the load mode of the file that imports them (four hops, code spans and fences skipped; if several files import one, the strongest mode counts). An import from outside the repository loads only after an approval that the repository does not show: it is reported and not counted. Links are followed where the documentation says so: `.claude/skills`, `.claude/rules` and skill folders in `.agents/skills`, inside the repository; other links are reported (`sources/unread-link`).

Claude Code reads `AGENTS.md` (since 2.1.277) when no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` is in the launch directory or above it; in a directory below, when that directory has none either. The setting `instructionFiles` of the user or managed settings can ask for both files, for `CLAUDE.md` only or for managed instructions only; without `--user` the default is assumed. A repository whose only file for Claude Code is `AGENTS.md` is detected as `borrowed`: its context is computed, but `drift` leaves the vendor out and `dz run` uses it only with `--vendor`.

Not modeled yet: imports of the user and managed layers, the `MEMORY.md` auto memory, the skill list budget (1% of the context window in Claude Code, 2% in Codex; the size of the model's window is needed), `claudeMdExcludes`, `enabled_tools`/`disabled_tools`, truncation of nested Claude Code files loaded on demand (40,000 / 150,000 characters).

### Claude Code session logs (`importTrace`)

The format is internal and changes between versions ([documentation](https://code.claude.com/docs/en/agent-sdk/sessions)). The parser skips unknown line types and fields. The description was compiled from the documentation, the code of [claude-code-log](https://github.com/daaain/claude-code-log), discussions in [ccusage](https://github.com/ccusage/ccusage/issues/938) and Claude Code issues. The user's local logs were not opened during development; the fixture `fixtures/traces/claude-code` is synthetic.

| What             | How it is recorded                                                                                                                                                                                                                   | Event                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| Location         | `~/.claude/projects/<cwd with everything except letters and digits replaced by ->/<session>.jsonl`; subagents: `<session>/subagents/agent-<id>.jsonl` (+ `.meta.json`), earlier `agent-<id>.jsonl` next to it or `isSidechain` lines | —                                           |
| Model response   | several `assistant` lines with one `message.id`; the final `usage` is in the last one                                                                                                                                                | `model.call` once per response              |
| Prompt           | a `user` line without `tool_result`, not `isMeta`, not a service tag (`<local-command-…>`, `<bash-…>`, `<task-notification>`, etc.)                                                                                                  | `prompt.submitted`, a new turn              |
| User command     | `<command-name>/x</command-name>`; if an `isMeta` line with the body follows, it is a harness command, otherwise a built-in local one                                                                                                | `skill.invoked {by: "user"}`                |
| Skill            | `tool_use` `Skill {skill}`; earlier `SlashCommand {command}`                                                                                                                                                                         | `skill.invoked {by: "model"}`               |
| Subagent         | `tool_use` `Agent` (before 2.1.63 `Task`) `{subagent_type}`; `toolUseResult.agentId` and `meta.json.toolUseId` link the subagent's file                                                                                              | `agent.spawned`, `agent.returned`           |
| MCP              | tool name `mcp__<server>__<tool>`                                                                                                                                                                                                    | `mcp.call`                                  |
| Denial           | `tool_result` with `is_error` and the text "The user doesn't want to proceed…", `toolUseResult: "User rejected tool use"`                                                                                                            | `tool.result {status: "denied"}`            |
| Hook             | `hook_*` attachments, `stop_hook_summary`, `hook_progress`, blocks in `tool_result` and meta lines; in 1.0.x, `system` lines (details below)                                                                                         | `hook.fired`; a block → `decision: "block"` |
| Lazy instruction | a `nested_memory {path}` attachment for a nested CLAUDE.md                                                                                                                                                                           | `instruction.loaded {reason: "lazy-path"}`  |
| Compaction       | `system` `compact_boundary`, `compactMetadata {trigger, preTokens, postTokens?}`                                                                                                                                                     | `context.compacted`                         |
| API errors       | `assistant` with `isApiErrorMessage`; `system` `api_error`                                                                                                                                                                           | `error`                                     |

Not observed in the logs: loading of CLAUDE.md and rules at start and loading of rules by path. That is why `capabilities.instructionLoad` stays `computed`, and coverage shows such instructions as `n/a`. Lines written twice (resume, rewind) are dropped by `uuid`.

#### Hooks in Claude Code logs

Checked against the minified bundles of the published versions of the npm package `@anthropic-ai/claude-code` (1.0.0 to 2.1.353): where a record is written, which fields it has, what the transcript filter drops. Every kind of record is covered by the fixtures `S2` (1.0.x), `S3` (2.1.97+), `S4` (2.1.8–2.1.84).

| Record                                                                                                                                                                                                          | What it means                                                                                                                               | What the parser does                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| attachments `hook_success`, `hook_non_blocking_error`, `hook_blocking_error` (the command is in `blockingError.command`), `hook_cancelled`, `hook_error_during_execution`, `async_hook_response`                | a run of one hook                                                                                                                           | `hook.fired`; `hook_blocking_error` → `decision: "block"`                                         |
| attachments `hook_additional_context`, `hook_system_message`                                                                                                                                                    | companions, written after the run                                                                                                           | merged into the run of the same event (`modify` / no decision), otherwise a run without a command |
| attachment `hook_stopped_continuation`                                                                                                                                                                          | written before its run; for PostToolUse, instead of it                                                                                      | opens a run with `block`; the next run with the same event and `toolUseID` completes it           |
| attachments `hook_permission_decision`, `hook_deferred_tool`; `hook_cancelled` without a command                                                                                                                | consequences and a cancellation at the caller's level, not runs                                                                             | skipped                                                                                           |
| `system` `stop_hook_summary` (since 2.0.41)                                                                                                                                                                     | all Stop/SubagentStop hooks of one firing, including silent ones: `hookInfos[{command, durationMs}]`, `hookErrors`, `preventedContinuation` | runs that are not in the cycle yet; the event is taken from the run with the same `toolUseID`     |
| `progress` `{type: "hook_progress", hookEvent, hookName, command}` (2.1.8–2.1.84)                                                                                                                               | one line per matching hook, before the run                                                                                                  | `hook.fired` without a result                                                                     |
| `tool_result` "`PreToolUse:<Tool> hook error: [<cmd>]: …`"                                                                                                                                                      | a PreToolUse block with code 2; with JSON output, a `hook_success` with `exitCode: 2` is written as well                                    | `block` on the run with the same `toolUseID` and command, otherwise a new run                     |
| `user` meta line "`Stop hook feedback:\n[<cmd>]: …`"                                                                                                                                                            | a Stop or SubagentStop block with code 2                                                                                                    | `block` on a run of the current Stop cycle, otherwise a new Stop run                              |
| `system` "Running Event:Tool…" and the result lines "… completed successfully", "failed with non-blocking status code N", "failed to run", "cancelled", "JSON validation failed" (1.0.x, the hook name in ANSI) | PostToolUse only; "Running" is written once per event                                                                                       | ANSI is stripped, the first result line completes the pending run                                 |

For UserPromptSubmit, the `toolUseID` of a `hook_additional_context` attachment is its own `hook-<uuid>`; for SessionStart there is one shared line with `toolUseID: "SessionStart"`; for Pre/PostToolUse and Stop it matches the run. Identical command hooks from different settings layers are deduplicated and run once.

The transcript filter by version:

| Versions      | What stays in the log                                                                                     | Gap (`traceGaps.hooks`)                                 |
| ------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 1.0.x         | `system` lines "Running…" and result lines, PostToolUse only                                              | `silent`: silent hooks and other events are not visible |
| 2.0.0–2.0.40  | nothing: attachments and progress are dropped                                                             | `all`                                                   |
| 2.0.41–2.1.7  | only `stop_hook_summary`                                                                                  | `all`, except Stop and SubagentStop                     |
| 2.1.8–2.1.84  | `stop_hook_summary` and `hook_progress`                                                                   | none                                                    |
| 2.1.85–2.1.96 | only `stop_hook_summary`                                                                                  | `all`, except Stop and SubagentStop                     |
| 2.1.97+       | `stop_hook_summary` and attachments; a `hook_success` with empty `content`, `stdout`, `stderr` is dropped | `silent`, except Stop and SubagentStop                  |

The hooks SessionEnd, Notification, StopFailure and InstructionsLoaded are not written in any version (`all`).

The adapter declares gaps in `HarnessAdapter.traceGaps.hooks` (`{since?, until?, events?, except?, missing}`), and the engine checks them against the version of every session. A hook for which all sessions of the vendor fall into an `all` gap is shown in coverage as `n/a`. If at least one session has a gap, the number is a lower bound and is printed as `≥N`. The import format version (`traceVersion`, now 4) is stored in the session, and when it changes, `trace import` rereads the files.

#### Running Claude Code sessions (`liveSessions`)

Claude Code keeps a file `~/.claude/sessions/<pid>.json` for every running process and deletes it at exit. The format is not documented; this description was taken from versions 2.1.288 and 2.1.357 on Windows.

| Field                                | What we take                                                       |
| ------------------------------------ | ------------------------------------------------------------------ |
| `sessionId`, `cwd`                   | The session log and whether it belongs to the repository           |
| `status`                             | `busy` or `idle`; any other value is `unknown`                     |
| `name`                               | The title. It may retell a prompt: it is shown but not stored      |
| `startedAt`, `version`, `entrypoint` | Start time, version, where it was started (`cli`, `claude-vscode`) |

- Files `<pid>.<hash>.key` with secrets of the process lie next to it. The adapter opens only `<pid>.json` and takes only the fields of the table; other fields (a socket address, for example) do not leave the reading function. The `sessions/` directory stays forbidden for `parse` and for the copy of the home directory in runs.
- A record without a live process, or older than the last system boot, is skipped: after a reboot the `pid`s are given out again.
- An empty registry means "nothing runs". If the directory is missing or no file can be parsed, a session counts as running when its log changed within the last 2 minutes (`via: "log"`, status `unknown`).
- The log appears with the first prompt. Until then the session is listed without a log (`started: false`).

Log delay, measured on 2026-12-23 on two sessions over 2.5 minutes: a tool result reaches the file after 0.12 s (median, 25 records), a call after 1.3 s (median, 21 calls; from 0.13 to 11 s). Claude Code writes a model reply once it is complete, so the calls of one reply appear together.

#### Running Codex sessions (`liveSessions`)

Codex documents no list of running sessions. This description comes from versions 0.166.0 and 0.180.0, run against a local stand-in for the model.

- While a thread is open, Codex holds a lock on the empty file `~/.codex/thread-writer-locks/<thread id>.lock`. It deletes the file at exit; after a crash the file stays, without a lock. The adapter only looks: on Windows a held file cannot be read, on Linux it is listed in `/proc/locks`. macOS tells neither, so there a lock file counts while its log changed within the last 30 minutes (`via: "log"`).
- A lock names no directory; the first line of the log does, and the log appears with the first prompt. An open session is therefore listed from its first prompt on. Subagents hold locks of their own and are not listed.
- `busy` and `idle` come from the last `task_started`, `task_complete` or `turn_aborted` in the log. `startedAt` is the time of the lock file, `entrypoint` is `source`; the terminal window writes `vscode` there, so for it `originator` (`codex-tui`) is taken.
- Without the directory of locks (older builds) a session counts as running when its log lies under today or yesterday and changed within the last 2 minutes.
- That Codex waits for a permission or an answer, and that hooks run, stands in no file. The adapter declares both in `traceGaps`. Only the process that owns a thread knows that it waits: another `codex app-server` lists the thread as not loaded.

A call reaches the log as soon as the reply with it is complete, 0.00 to 0.02 s after its time stamp.

#### Running Copilot CLI sessions (`liveSessions`)

GitHub documents no list of running sessions. This description comes from version 1.0.129 on Linux and Windows, run against a local stand-in for the model.

- While a session is open, its directory `~/.copilot/session-state/<id>/` has a file `inuse.<pid>.lock`. Copilot removes it at exit; after a crash it stays until Copilot starts again. It counts while the process lives and it is not older than the last system boot. Its time is `startedAt`.
- `workspace.yaml` next to it names the directory before the first prompt makes the log. The adapter takes `cwd`, `name` and `last_client_name` or `client_name` (`entrypoint`). `name` retells the first prompt: it is shown but not stored.
- The log says what the session does. `user.message` and `assistant.turn_start` of the main agent: `busy`; `assistant.turn_end`, `abort`, `session.error`, or no log yet: `idle`. `permission.requested` without its `permission.completed`: it waits for a permission, also when a subagent asks. A call of `ask_user` or `exit_plan_mode` without a result: it waits for an answer. A dialog of an MCP server is not logged.
- `session-state/` stays forbidden for `parse` and for the copy of the home directory in runs.
- Where no lock was ever seen, a session counts as running when its log changed within the last 2 minutes and does not end with `session.shutdown` (`via: "log"`).
- One file has the events of all subagents. A later line completes an earlier event three times: the files of `apply_patch`, the size of what a subagent handed back, the branch.

A line reaches the log 0.03 s after its time stamp (median; at most 0.14 s, 1.7 s for the first lines).

### Codex session logs (`importTrace`)

The description was compiled from the sources of [openai/codex](https://github.com/openai/codex) (`codex-rs`: `RolloutLine`, `SessionMeta`, `ResponseItem`, `rollout/policy.rs`), versions 0.20 to 0.180-alpha, and from the [ccusage guide](https://ccusage.com/guide/codex/). The fixture `fixtures/traces/codex` is synthetic.

| What              | How it is recorded                                                                                                                                                                                             | Event                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Location          | `~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<uuid>.jsonl`, in newer versions possibly `.jsonl.zst`; not sorted by project                                                                                     | —                                                                    |
| Format            | since v0.33 every line is `{timestamp, type, payload}`, the first is `session_meta {id, cwd, cli_version, git, source}`; the model is in `turn_context.model`                                                  | `session.start`                                                      |
| Prompt            | `event_msg` `user_message`: only the typed text; injected AGENTS.md, `<environment_context>`, etc. arrive as `response_item` `message` and are skipped                                                         | `prompt.submitted`, a new turn                                       |
| Usage             | `token_usage_record` (since ~0.165) for every response; earlier `event_msg` `token_count.last_token_usage`, repeats with the same total are dropped. `input_tokens` includes the cache                         | `model.call`, the cache is subtracted from the input                 |
| Tools             | `response_item` `function_call` / `custom_tool_call` / `local_shell_call` and their `*_output`, linked by `call_id`                                                                                            | `tool.call`, `tool.result`                                           |
| Files             | for shell commands, the arguments of readers (`cat`, `sed`, `head`, `tail`, `nl`, …); for `apply_patch`, the lines `*** Add/Update/Delete File`, `*** Move to`; relative to `workdir` or the `cwd` of the turn | `tool.call.paths`                                                    |
| Skill             | a read of `…/<name>/SKILL.md` or the tool `skills.read {package}`                                                                                                                                              | `skill.invoked {by: "model"}`                                        |
| MCP               | `namespace: "mcp__<server>"` + the tool name; in 0.50–0.100, the name `mcp__<server>__<tool>`; `event_msg` `mcp_tool_call_end` in newer versions                                                               | `mcp.call`                                                           |
| Subagent          | `spawn_agent`; the child writes its own rollout with `session_meta.source.subagent.thread_spawn.parent_thread_id`                                                                                              | `agent.spawned`; the child's events in `agentPath`                   |
| Denial and errors | the output "exec command rejected by user", "patch rejected by user"; a nonzero exit code, "execution error:"; `turn_aborted`, `task_complete.error`                                                           | `tool.result.status`, `error`                                        |
| Compaction        | a `compacted` line (or `response_item` `compaction`); there is no token count                                                                                                                                  | `context.compacted`, `tokensBefore` is the input of the last request |

Limitations:

- A subagent's rollout has the `session_id` of the root session; its own id is `id`. If it inherits the parent's history, the log begins with a copy of it up to `subagent_history_start_ordinal`, which is skipped. `CollabAgentToolCall` and `SubAgentActivity` items say which thread a `spawn_agent` call started (`agentId`), and the end of the subagent's turn is its `agent.returned`.
- The same reader serves the import and `followTrace`, so no line may depend on a later one. What some builds log twice (a prompt as `user_message` and as an item, a compaction as an item and as a line) counts once until the agent goes on.
- Codex logs are not grouped by project. To find the sessions of a repository, `traceSources` reads the first line of every rollout (`session_meta`, only `cwd` is needed from it). The other lines of unrelated sessions are not read.
- Not logged: hook runs, command approvals, which AGENTS.md files were loaded. `instructionLoad` stays `computed`.
- A `spawn_agent` call is not linked to the child's file in the log. The child is placed under its parent by `parent_thread_id` and gets the parent's turn at the moment the child started; `agent.returned` is not produced.
- Files before v0.33 (without the envelope and line timestamps) are skipped.

### Copilot CLI session logs (`importTrace`)

The file is no documented format. The description comes from logs that 1.0.129 wrote with a stand-in for the model; `fixtures/traces/copilot-cli` holds them, without the system prompt and telemetry.

| What         | How it is recorded                                                                                                                                           | Event                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| Location     | `~/.copilot/session-state/<id>/events.jsonl`; a resumed session goes on in the same file                                                                     | —                                 |
| Format       | `{type, data, id, timestamp, parentId, agentId?}`; the first line is `session.start` with `context.cwd`, the only one read of sessions of other directories  | `session.start`                   |
| Prompt       | `user.message`; one with a `source` comes from another agent or from Copilot                                                                                 | `prompt.submitted`, a new turn    |
| Usage        | `session.usage_record` per response, the input includes the cache; the call that writes the summary of a compaction is only in `session.compaction_complete` | `model.call`                      |
| Tools        | `tool.execution_start`, `tool.execution_complete` with `error.code: "denied"` or the exit code of the command; `fileEdits` names the files of a patch        | `tool.call`, `tool.result`        |
| Skill, MCP   | `skill.invoked`; `mcpConfigServerName` and `mcpToolName` of a call                                                                                           | `skill.invoked`, `mcp.call`       |
| Subagent     | `subagent.started`, `subagent.completed`; its lines carry `agentId`, at any depth                                                                            | `agent.spawned`, `agent.returned` |
| Instructions | `system.notification` of the kind `instruction_discovered`, for those that load by path only                                                                 | `instruction.loaded`              |
| Hooks        | `hook.start` and `hook.end` by event, one pair for calls made at once                                                                                        | `hook.fired` for each call        |
| Permission   | `permission.completed`; nothing is logged with `--allow-all`                                                                                                 | `permission.requested`            |

### OpenCode sessions (`importTrace`)

The format is not documented. The description comes from the code of 1.19.6 and 2.6.7 and from the databases both wrote with a stand-in for the model; `fixtures/traces/opencode` holds their rows.

| What         | Version 1                                                                                | Version 2                                                                 | Event                                                        |
| ------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Location     | `opencode.db` in `~/.local/share/opencode`: `session`, `message`, `part`                 | the same file: `session_v2`, `session_message`, `session_part`            | —                                                            |
| Session      | `directory`, `version`, `parent_id`                                                      | the same, and `time_busy`, `time_idle`                                    | `session.start`                                              |
| Prompt       | texts of a message with the role `user`, those marked `synthetic` left out               | a message of the type `user`                                              | `prompt.submitted`, a new turn                               |
| Usage        | a part `step-finish`                                                                     | `tokens` of an answer                                                     | `model.call`; reasoning counts as output, the cache is apart |
| Tools        | a part `tool`, changed in place from `running` to its end; a refusal is told by its text | the same; a refusal has the type `permission.rejected`                    | `tool.call`, `tool.result`                                   |
| Skill        | a call of `skill`                                                                        | the same; `skills` of a prompt and a message `skill` are the user's       | `skill.invoked`                                              |
| MCP          | the tool is `<server>_<tool>`                                                            | the same, or `toolCalls` of a call of `execute`                           | `mcp.call`                                                   |
| Subagent     | a session of its own, named by the call of `task`; its result ends the call              | the same with `subagent`; the result comes later as a message `synthetic` | `agent.spawned`, `agent.returned`                            |
| Instructions | `loaded` of a `read`                                                                     | a message `synthetic` with `instruction.paths`                            | `instruction.loaded`                                         |
| Compaction   | a message with a part `compaction`, then an answer with `summary`                        | a message `compaction`                                                    | `context.compacted`                                          |

A row is changed while its call goes on, so events are made of the last state of each row, and a follower reads the rows that changed since its last look. Hooks and waits for a permission are not recorded.

### Cursor sessions and runs (research)

The Cursor adapter reads and changes the harness only. What follows was found on 2026-12-26 in the code of `cursor-agent` 2026.12.23 and in the documentation; no session was seen, since that needs an account.

**Transcripts are not enough for traces and Live.**

| Question    | What is there                                                                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Location    | `~/.cursor/projects/<project>/agent-transcripts/<id>/<id>.jsonl`; the code can also write `.txt` and `.json`                                         |
| Lines       | `{role, message: {content}}` with parts `text` and `tool_use` (`name`, `input`); `turn_ended` with `status` and `error`; `metadata` with an overview |
| Missing     | times, tokens, the model, ids of tool calls, results of tools, the working directory                                                                 |
| Differences | thinking is merged into the text, parts that are too large are dropped                                                                               |
| Stability   | no documented format; the file is written anew, not appended, and old ones are deleted                                                               |

Without results nothing tells whether a call failed; without tokens there is no context size; without times there is no order between a parent and its subagents. A trace could only count which tools, skills and agents were called. Traces and Live stay out until Cursor documents a format or writes more. Hooks (`postToolUse`, `subagentStop`, ...) carry most of this and are the other way to it, but they would have to be added to the harness of the user.

**`cursor-agent -p` is mostly enough for `run`.** With `--output-format stream-json` it writes JSON lines: `system/init` (`cwd`, `session_id`, `model`), `user`, `assistant`, `thinking`, `tool_call` started and completed with `call_id` and `timestamp_ms`, usage of each model call (input, output and cache tokens) and `result` with duration and usage. There is no price, so `--max-cost` would need the prices from elsewhere. It needs a login or `CURSOR_API_KEY`; `CURSOR_CONFIG_DIR` and `CURSOR_DATA_DIR` move its directories. Two things speak against building it now: `cursor-agent` does not read everything the editor reads, so a run would not test the same harness, and it is called the legacy CLI next to `grok`.

### The `custom` adapter

The `adapter-custom` package builds the IR from a neutral layout (a directory such as `.ai/` with agents, skills, policies and knowledge files) described in the `sources` of the `.daedalyze/config.yaml` file. The schema of an entry is in Zod (`CustomSource`); a mistake in it is a `ConfigError`.

- Every `adapter: custom` entry becomes a separate vendor named by its `id`.
- `entities` describes the kinds `agent`, `skill`, `command`, `instruction`, `document`, `hook`, `mcpServer`: the globs `files` and `exclude` relative to `root`, a mapping of IR fields to frontmatter fields (`fields`), a frontmatter list of strings that is turned into `rule` nodes (`rules`), and lists of names for the edges `canInvoke`, `canDelegate`, `canUse`, `references` (`edges`). Documents have `docKind`.
- Besides Markdown, files can be YAML, JSON (with comments) or TOML; `format` names the one of files with another extension. `entries` names the field with a list or a map of entities, so one file can hold several, also of different kinds; `entries: false` makes a file one hook or MCP server, where the default is a list. `meta.role` reaches into nested fields. An `instruction` or `document` in a data format stays opaque unless the config maps something in it. Examples: [`custom-harness.md`](custom-harness.md).
- All nodes have the layer `project` (`user` for a source in the home directory) and `load: "instructed"`, except hooks and MCP servers: they are `never`, since only the vendor files made from them take effect. The name is `name` from the frontmatter, otherwise the file name, and for a skill in `<name>/SKILL.md` the directory name; equal names of one kind are told apart by path.
- Names in the edge lists are resolved by node name, file name, skill directory, path (from the file, the source root or the repository root) and through the `index` manifest; `-` and `_` are equal. An entry can be an object with `name`, `id`, `key`, `path` or `file`. Unresolved and ambiguous names are recorded in `ext.unresolved` of the source node under the field name.
- `root` and `index.file` may not lead outside the repository: that is a `ConfigError`. Links (symlinks, junctions) inside the repository are followed; links that lead outside it, to nothing or in a loop are skipped; the first two are reported (`sources/unread-link`).
- `root: ~/...` describes a harness in the home directory. It is read only with the user layer, and only because the config names it. Its files are `~/...`, as those of vendors. The home directory as a whole, a path out of it and the places of `isSensitiveHomePath` are a `ConfigError`; links to such places are not followed. What depends on the machine (no such directory, a link out of the home directory) is a finding, not an error, since the config is shared. Its files are never written, and a component nothing points at is informative only: other repositories may use it.
- Templates (`{{...}}` in the name, a `_templates` directory) are skipped; a file that matches several kinds goes to the first of `agent, skill, command, instruction, document, hook, mcpServer`, unless they read different `entries`.

A custom harness can stand next to any vendor. Each supported layout has an example in [`custom-harness-examples.md`](custom-harness-examples.md). When `usedBy` names only tools without an adapter, the components get `ext.loadedElsewhere`: such a tool may load them by itself, so `dead/unreferenced-instructed` leaves them out. The same holds for a source with `offered: true`, a collection or plugin that others install (`ext.offered`); `describe` writes it for `skills/` at the root and for directories of plugins.

`linkReferences(ir, repo)` from `adapter-kit` is called after `mergeIR`: in the instruction bodies of all vendors it looks for paths in backticks and in Markdown link targets, and adds a `references` edge if the path (relative to the file or the root) or an unambiguous file name points to the file of exactly one node. If the file holds several, the edges go to those that are `instructed`.

An `instructed` node loads only because something points at it, so for it more counts, as long as the path is exact: a path in plain text, a directory of at least two levels (`.ai/agents/`) for the files below it, the text of an agent, a skill or a command, and a file printed by a `SessionStart` or `UserPromptSubmit` hook (`hookOutput`). Of a hook only the command is read: plain readers (`cat`, `head`, ...), `echo`, tests and `sh -c`. When it runs anything else, its output is unknown, and `dead/unreferenced-instructed` becomes a note that says so.

`instructed` nodes of the home directory are targets for paths that start with `~/` or `$HOME/`, and for relative paths from other files of the home directory. Instructions of the user and managed layers point only at them, never into a repository.

The budget of a vendor takes in the `custom` sources its agent gets to (`customReach` in `server`). `BudgetReport.linked` lists `instructed` components that can be reached from the loaded ones over `references`, `canInvoke`, `canDelegate` and `canUse`, with the size and what leads there; they are not part of `total`. What a `SessionStart` hook prints in full, and at a normal start (`startup`), is a line of the main agent and counts; printed in part or at every prompt, it is under `linked`. `usedBy` of a source limits it to these vendors, and coverage of its components to their sessions; without it any vendor may use the source. A component that no session opened is a row of coverage, except when a hook prints it (not observable) or a vendor has a copy, which is judged instead.

`foldShared(ir, described)` counts a file once that a `custom` source describes and another vendor has in its own layout (`root: .claude`): the vendor's node stays and takes over the edges and the unresolved names, `sources/shared-files` tells about it, and drift does not call the file missing in either. A file that is only imported (`@path`) is not the vendor's own and stays in both.

### Rules for adapters

- **Conformance tests.** The `adapter-kit` package contains fixture repositories and the reference IR. An adapter is considered working when it passes them and the "parse → write → parse with no diff" test.
- **Degradation by capability.** A feature the adapter has not declared is shown in the UI as unavailable, with the reason, and is not hidden.
- **Upstream versions.** The adapter warns if the installed vendor version is outside the checked range.
- **Copilot is several surfaces.** The set of supported customizations differs between the CLI, VS Code and other IDEs. The base adapter targets Copilot CLI.
- **Third-party adapters.** They are loaded only when named explicitly in the config, because they execute in the engine's process.

## Analysis, visualization and drift

Analysis works in two modes: a static lint of the config with no model calls, and a binding of the config to traces that shows actual behavior.

### Static lint

| Category        | Example rules                                                                                                                                                                                                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Context         | An agent's always-loaded context is over budget; the tool schemas of an MCP server are heavier than the threshold; one instruction is duplicated in two layers                                                                                                                                                                          |
| Triggers        | The descriptions of two skills overlap; a description is too general; an agent has no description by which it could be chosen                                                                                                                                                                                                           |
| Dead components | Nothing references a skill, agent or command; a hook's matcher matches no tool; all tools of an MCP server are denied                                                                                                                                                                                                                   |
| Conflicts       | A hook blocks a tool that an agent needs; a deny in the settings contradicts a skill's tool list; two rules demand opposite things                                                                                                                                                                                                      |
| Security        | A hook downloads and executes a remote script; a secret is written in the MCP config; an MCP server is started from a package without an exact version or reached over plain HTTP at another machine; a hook runs a script that is not in the repository; the settings let the agent run any shell command unasked or without a sandbox |
| Sources         | A glob of the config matches no file; the frontmatter is not valid YAML; a link is not followed; a directory looks like a harness, but no source describes it; a source describes files that a vendor reads itself                                                                                                                      |
| Checkability    | A rule without a check; wording that cannot be checked                                                                                                                                                                                                                                                                                  |

Lint requirements:

- Every rule has a stable code, a level (`error`, `warn`, `info`), a link to the file and range, an explanation and a recommendation.
- Rules are enabled, disabled and reconfigured in `.daedalyze/config.yaml`.
- One finding can be accepted there with a reason and an optional last day (`lint.exceptions`). Accepted findings are listed, not dropped in silence; an exception that has ended or matches nothing is a finding itself.
- Output: text, JSON, SARIF.
- Semantic rules (overlapping descriptions, contradictions) need a model and are kept in a separate `--deep` set. The base lint works offline.

### Team policy

The `policy` section of the config names the MCP servers that are allowed, the permissions that are forbidden and the components that have to be
there. Breaches are lint findings. Implementation: `packages/engine/src/policy.ts` and `mcp.ts`; `lintHarness` in `packages/server/src/host.ts` is the one
entry for all callers, since it asks the adapters for permissions.

- **It checks, it does not enforce.** An agent on a developer's machine is not stopped by it; that is what the managed settings of the vendors are for.
- **A server is what it starts, not what it is called.** `serverSubjects` gives `npm:`, `pypi:`, an address, or the whole command line. It says
  `npm:` only when it is sure that nothing else is run; in doubt the server is not allowed.
- **Not checked is not passed.** What an adapter cannot tell, and a kind of component a vendor does not have, is `policy/not-checked`. For permissions
  two patterns that may meet do meet, and a deny rule settles one only when it covers all of it.
- **A pull request cannot excuse itself.** With `--base` the rules, exceptions and policy of the base judge both sides. `Report.policyChanges` names what the
  change does to them. The config of the head must be valid all the same, and its exceptions that are of no use are told.
- **The same name is not the same finding.** `LintFinding.subject` is what a finding of the policy is about. When another server takes the place of a
  forbidden one, that is a new finding. Exceptions from `policy/mcp-server` name the subject for the same reason.
- **Shared config.** `extends` names one git repository and a full commit. Only `daedalyze policy update` loads it, with the user's git, into
  `.daedalyze/shared.yaml`; the copy has its source and a digest, and one that does not fit `extends` or was edited is a config error. The digest finds
  mistakes; what guards the copy is the review of the pull request. Only `policy` and `lint` are taken, as data. Lists of the two
  configs add up, a server has to be in both, and where the repository sets a rule lower, `policy/looser-rule` says so. An `extends` in
  the shared config is not followed.

### Findings from trace binding

- A component is loaded in every session but has not fired once in N sessions.
- A hook has never fired. Only sessions whose logs show all of its runs are counted (no gap in `traceGaps.hooks`): where silent runs are not logged, a zero in the log proves nothing.
- A subagent returns more tokens to its parent than the threshold allows.
- A hook fires often and blocks a large share of calls.
- Only a small share of an MCP server's tools is used, while the schemas of all of them sit in the context.
- The results of one tool take up a disproportionate part of the context.
- One file is re-read many times in a session.
- Context compaction happens more often than the threshold.

### Trends

`dz trends` and the Trends screen show the imported sessions week by week, and the sessions before and after a commit that changed the harness.
Implementation: `packages/engine/src/trends.ts`, pure functions over bound events; `packages/server/src/trends.ts` and `history.ts`, the sessions and git.

- **A session** counts from the first call of the model; without one it is left out. It belongs to the week it started in. Weeks start on Monday in
  local time.
- **Values.** Tokens at start: context of the first call of the main agent, the median of the sessions. Failed and denied calls: their share of all tool
  calls of these sessions together, so that a session with one call does not weigh like one with a hundred. Compactions and used components: the mean per
  session. A used component is what coverage counts as used, also when the config no longer has it: otherwise a removed skill would lower the past.
- **Vendors stay apart**, since their contexts and logs cannot be compared. A vendor whose sessions are not read is named.
- **Few sessions.** A week or a side with under five is marked. An empty week has no values, and the line of a chart does not cross it.
- **Commits.** Those of the current branch as it got them (`--first-parent`): a merge is one commit at the time of the merge, named by the title below
  "Merge pull request". A commit counts for a vendor when it changed one of its `harnessFiles`, a file that was parsed for it, or a file of a custom
  source it uses. Git runs only with commands that read objects, and a partial clone fetches nothing. A shallow clone shows no commit for its
  oldest state, which would look like a change of everything.
- **Before and after.** Up to 20 sessions nearest to the commit on each side. One that ran while the commit was made is on neither side.
- **No reason is given.** The texts say what differs after a commit, never that the commit did it. Next to the numbers stand what else may be behind
  them: another model or version of the vendor in at least a quarter of the sessions, other harness commits in between, few sessions, other tasks. A
  proof needs the same tasks on both sides: `run --base`.
- **Known limits.** The time of a commit is not the time a session got it: a session may run on another branch or before a pull. Uncommitted
  changes, the user layer and settings of an organization leave no mark.

### Usage of a team

"Never used" in the logs of one machine means never used by one person. `usage export` writes the counts of a machine, `usage merge` adds the
exports of several people up, and `--usage <file>` of `coverage`, `optimize` and `report` judges by them instead of the sessions of this machine.
Implementation: `packages/engine/src/usage.ts`, pure functions over the report of `coverage`; `packages/cli/src/usage.ts`.

- **What is in an export.** For each vendor the sessions and the first and last day; for each component of the repository its id, the sessions and
  uses, and `searched`: the sessions whose logs would have shown a use. Besides, a random id and the time of the export.
- **What is not.** No prompts, commands, paths of the machine, session ids or names of people. Components of the user, the managed and the local
  layer, and of plugins outside the repository are left out; the output says how many, not which. So are names the sessions used that the config
  does not have, and vendors the repository is not set up for.
- **The id** is random, made for the repository on that machine and kept there. Of several exports with one id the newest counts, so nobody counts twice.
  The merged file has no ids and only the number of exports. That is why it cannot be merged again: nobody could tell whose sessions it has.
- **Unknown stays unknown.** `observable: false` holds only when no export could see the component. Where some could, the counts are lower
  bounds (`partial`), and only the sessions of those are `searched`.
- **The basis is named** wherever the counts are shown: exports, sessions, period. With fewer than three exports a note says that they tell little about a
  team and that one can guess whose they are. Components that no export knows are not judged; ids the harness no longer has are listed apart.
- A hook is known by its event, matcher and place, so exports should be of about the same version of the repository.
- With `--usage`, `optimize` leaves the local sessions out, also for its optional proposals, so that everybody and CI get the same plan.
- The format has a version of its own. A newer one is refused. The merged file is meant for `.daedalyze/usage.json`, committed by hand; no command
  reads it without `--usage`.

### Visualizations

| Screen    | What it shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Source                    |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Structure | The "Structure" screen: a graph of the whole harness in the spirit of Obsidian, folded into groups vendor → kind → folders. At first the top-level groups are visible; a group opens into subgroups and components, and the links of a folded group are summed into one line. Links come from the vendor's context model (what is loaded at start, what an agent can invoke, whom it can delegate to) and from IR edges. Link color and stroke: used in sessions (orange), loaded at start (blue, a filled arrow), named in a file, such as a reference (thinner, gray-blue, an open arrow), asked for in a text (long dashes), only possible (gray dashed). A line has a contrast of 3:1 or more in every theme, unless many share the screen. Three or more links between two open groups run together. A line that would cross the names of an open list goes around it. Where a link of the node in focus leaves the screen, a tag at the edge names its other end and goes there. Many links of one kind into a big open group are one line to its rim, until a node at their end is in focus. With more than 12 components side by side an open group is a list in columns with the names beside them; links within it show at the node in focus. The size of a group depends only on what is in it. A group opens in its place: only what it grows over moves. Closing it brings the other nodes back, and the view too unless the user moved it. The view moves only to show what was just opened or picked; **Fit** shows everything. A node that is dragged moves only what it lies on. Open groups, the selection and the view stay on the way to another screen and back. The outline is a tree with arrow keys, one stop of Tab; it filters by name or path, and the graph lights what was found. The table has the same filter, sorts by its columns and shows 100 rows at a time. Zoom with the wheel, two fingers, buttons, or the keys + − 0. Force layout on canvas; a group tree and a table for the keyboard and screen readers | IR, context model, traces |
| Usage map | Three columns: agents → components → sessions. The component column has the same groups as "Structure": a folded group is one row that carries the links of everything inside it. Links and rows are colored on a heat scale from blue (least) through green and yellow to red (most) by the tokens they put into contexts over the imported sessions (an estimate), or by the number of uses: where the harness spends tokens and what the sessions invoked. Dead weight is dashed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | IR, context model, traces |
| Session   | Agent tree and timeline: tools, skills, hooks, context growth by turn                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Traces                    |
| Live      | A running or past session on the graph of its harness: calls, failures, sizes by tokens, the event feed, what the context is made of                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Context   | Context composition by agent and category                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | IR, traces                |
| Coverage  | The "scenario × component" matrix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Runs                      |

The graph shows possible links, not the order of execution: the model decides at runtime which agent or skill to invoke. Real workflows are visible only on the session screen. A click on any node or finding opens the source file at the right line.

### Live: watching a session

Shows a running or past session on the graph of its harness: which components fired, which stay silent and what takes up the context. It only watches: the session cannot be controlled, and the vendor's settings are not changed.

| Step | Contents                                                                                                                | State    |
| ---- | ----------------------------------------------------------------------------------------------------------------------- | -------- |
| 1    | `liveSessions` and `followTrace` for Claude Code, the `live/*` methods, `daedalyze live`                                | Done     |
| 2    | The Live screen: graph, animation of calls, sizes, failures, event feed, context                                        | Done     |
| 3    | Effects; replay of a past session with pause and rewind                                                                 | Done     |
| 4a   | Waiting for the user: the status `waiting` of Claude Code and its reason, in the list, on the screen and in the notices | Done     |
| 4b   | Running Codex sessions                                                                                                  | Done     |
| 4c   | Hooks if the user opts in: the start of a call before the log has it                                                    | Proposed |
| 4d   | Running Copilot CLI sessions                                                                                            | Done     |

**Attaching.** To a running session, reading its log from the start; to a new one, by waiting for the next session of the repository. In Claude Code `/clear` starts a new session and ends the earlier one.

**Replay.** A past session opens on the same screen and plays from its start: from the session page ("Replay") or from the list on the Live screen. Its events come from the log or, when that is gone, from the import. A running session can be paused, wound back and returned to the present ("Live"); while an earlier moment is shown, new events are collected.

**Data.** Events live in the server's memory while somebody asks for them and do not get into the store; past sessions still arrive through `trace import`. As with the import, the events hold no text of prompts, inputs or results.

**Names of subagents.** Next to an `agent.spawned` event the server sends `run`: the name of the run and its group. The model writes them, like the session title, so they are shown but are not part of the event and are not stored. Secrets are removed from them the same way as from the text of commands.

**Text of commands.** With `texts: true` the server sends a `text` field next to a `tool.call` event: the command, the search pattern, the URL, the task description of a subagent. The vendor's adapter decides which input field may be shown; the inputs of other tools, MCP tools included, are not shown. The text is not part of the event, so it cannot get into the store or an import. The server removes known kinds of secrets, e-mail addresses and the user's paths from it, reduces it to one line and cuts it to 300 characters. This is pattern matching, not a guarantee: a secret of an unknown kind stays visible. Without `texts` the texts are neither kept in memory nor sent.

Rules of the screen:

- A node is a component of the harness, an agent or a tool, not a single call: a large session has thousands of events. Components are visible but dimmed before their first use and light up when they fire.
- Every group of subagents has its own node and its own color. A group is an agent of the config; for workflow agents without a component of their own it is the phase of that run or, without a phase, the whole workflow; for the rest it is the agent type. Colors are given in the order in which the groups start; red, orange and yellow are not used, since they mean failure and denial. After the eighth group the same hues repeat paler.
- Around the node of a group there is a dot for every run, with its name: filled while it thinks, hollow while a call runs, small and pale once it has ended. The canvas shows up to 24 names, the panel of the node lists all of them. The feed calls a subagent by its name.
- What moves is happening now: a link moves only while a call runs on it, a component only while it works, and the graph stands still while the session waits. The look of the graph (Classic, Blocks, Concert and others) changes the drawing, never this rule or what is shown.
- A level says how much of the harness is shown: everything, what is in use, what is used a lot, or the main few. What works now or needs the user is shown at every level.
- A call moves along its link while it runs. Failure, denied permission and compaction differ by more than color.
- The size of a node grows with tokens. Only a model reply (`model.call`) has exact numbers. What a tool result adds is first estimated from `resultBytes` and marked as an estimate. The next reply of the same agent replaces it: the growth of the context minus the previous reply is exactly the results between them. Several results share the growth by their bytes; an image, whose size is not in the log, gets the remainder. If there was a prompt or a loaded instruction file between the replies, the estimate stays. The accumulated price is shown separately: a result is sent again with every following request until a compaction.
- While the status is `busy` and there are no new events, the agent is shown thinking: calls become visible only at the end of a reply.
- The tool name and the file path are always shown. The text of commands is shown only after "Show commands", which is off by default; the browser remembers the choice.
- Playback bar: waits longer than 3 seconds are cut to 3, otherwise a night between two prompts would take up all of it. The time next to it is the real one, from the log. Marks on the bar: prompts, failures, denials, compactions; the "‹" and "›" buttons step through them. The speed goes from 1× to 100×; the initial one is the lowest at which the session plays within 3 minutes.
- Seeking shows the state at the chosen moment at once, without animating what led to it.
- Links of agents that do not work at the moment are paler. When node labels overlap after zooming out, the more important one stays: the main agent, then subagents, then the rest by tokens; under the pointer all related ones come first.
- The canvas stops drawing frames when nothing moves and respects `prefers-reduced-motion`. Events of a running session from before attaching are not played by themselves: they are visible at once as a result. The event feed carries the same facts without the canvas.

**Room before a compaction.** The log does not say how large a context may grow, so the limit is learned: the median size before the last 20 automatic compactions of the same model in the repository's 50 newest imported sessions. Once the session shown has two such compactions of its own, their median counts instead. The screen shows the tokens left and, after five requests that grew the context, for how many more it is enough at the pace of the last ten. With fewer than three known compactions of the model it says that the room is unknown; it never assumes a window size. The screen and `dz live` say how many compactions the value is based on and that some come earlier: in a check on real sessions the median error was 0.7 %, but 8 of 41 compactions came more than 5 % before the predicted size.

**Hints.** The screen names what is worth a second look and what can be done about it. Hints come from counts, sizes and input digests, not from text; the vendor plays no part in them. They belong to the moment shown, are marked on the playback bar, and one click shows the session as it was then.

| Hint               | When                                                                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read again         | One agent read the same part of a file for the 3rd time; the size of the result is the same, no other tool touched the file and there was no compaction in between. Results without a size (images) do not count |
| Same failure       | The same call with the same input failed 3 times without a success                                                                                                                                               |
| Stuck              | All calls of 3 replies in a row failed                                                                                                                                                                           |
| Heavy result       | One result has at least 20,000 tokens and is at least 20% of the context of the next request                                                                                                                     |
| Denied             | Calls to one tool or component were denied 3 times in the session                                                                                                                                                |
| Hook blocks        | A hook blocked at least 3 times and at least half of its runs                                                                                                                                                    |
| Context full again | A compaction within 15 replies after the previous one                                                                                                                                                            |

Each threshold can be set in the config, and `off` switches a hint off. What is left out keeps its default; these are the defaults:

```yaml
# .daedalyze/config.yaml
hints:
  reread: 3
  same_failure: 3
  stuck: 3
  heavy: { tokens: 20000, share: 0.2 }
  denied: 3
  hook_blocks: { count: 3, share: 0.5 }
  refilled: 15
```

- A wrong value or name is an error with its path, such as `hints.heavy.share`. `dz doctor` reports it too.
- `daedalyze trace show` lists the hints after the timeline, with the time each first came up. `daedalyze live` prints one, marked `!`, when it comes up, and those from before attaching after its summary; a hint that grows is not printed again. JSON has them as `hints`, and in `live` as lines `{"hint": ...}`: `kind`, `title`, `advice`, `ts`, `lastAt`, `event` (index of the event that brought it), `agentPath`, `count` and what the kind adds.
- The session page lists them under "Worth a second look"; a click moves the cursor to the event that brought the hint. Without hints there is no such block.
- The store holds no commands, so a hint on a stored session names the tool and the file, not the command.
- The model of a session, the rules and the words of the hints are in `packages/server` (`@daedalyze/server/live-model`), without DOM or Node.js, so that every place that shows hints counts them the same way.

**Notices.** "Notify me" on the Live screen tells the user about running sessions while the page does not have the focus. Each event has a switch of its own, off by default and remembered by the browser:

- a session waits for the next prompt (`busy` → `idle`);
- a session needs a permission or an answer (any status → `waiting`); a dialog of another kind is not told, since the user has often opened it;
- a session ended while it was working; after `/clear`, when a new session takes its place, nothing is said;
- the session open on the Live screen may be stuck: a new hint "Stuck" or "Same failure", at most one notice a minute. Hints of the history before attaching do not count;
- the session open on the Live screen is close to a compaction: the context of its main agent reached 90 % of the size at which its model is usually compacted (see "Room before a compaction"). Once until the context is emptied.

All but the last two cover every running session of the repository and work on every screen. In the browser they are system notifications, for which the browser asks permission, and need an open page; in VS Code and JetBrains they are messages of the editor and need the panel or the tool window to have been opened. A click opens the session on the Live screen. A notice names the vendor and the short id, not the title: titles may retell a prompt, and the notification centre of the system keeps what it showed.

**Waiting for the user.** No hook is needed for it. Claude Code writes the status of every session to `~/.claude/sessions/<pid>.json`, which Live already reads: besides `busy` and `idle` there is `waiting`, with the reason in `waitingFor`. The [documentation](https://code.claude.com/docs/en/agent-view) describes the same fields in the output of `claude agents --json`.

- `LiveSession.status` has the value `waiting`, and `waitingFor` is one of `permission`, `answer` and `other`. The adapter maps the vendor's words: `permission prompt` and `sandbox request` → `permission`, `input needed` → `answer`, everything else → `other`. A status it does not know stays `unknown`.
- The list, `daedalyze live` and the state line say what the session waits for; with a single open call the state line names it. On the graph the main agent has a yellow ring and a question mark.
- The file is not a documented interface, the command is. The file is read all the same, because it costs no process a second; when its format changes, the status becomes `unknown` and nothing else breaks.
- Not checked on a real dialog: by the program text of 2.1.288, sessions of the VS Code extension and of the desktop app seem to write `idle` while one is open. Then the notice is the one of an ended turn, so it only says that the session waits.

**What a vendor does not tell.** An adapter declares it in `traceGaps`, and the server passes it on as `untold` of the session: `waits`, `hooks`. The Live screen and `daedalyze live` then say so in a sentence. An open call of such a session reads "or asking you about it", and a hook without a run is "not logged", not "not used". Codex has both; notices of a needed permission cannot come from it.

**Hooks (step 4c, proposed).** The log gets a call at the end of the reply that made it; a hook tells of it when it starts. A long command is seen running without hooks too, so all they add after step 4a is the time between the two. It is measured first on real sessions; if it is short, this step is dropped.

- _What the user does._ `daedalyze live --hooks` prints a command: `claude --settings <file>`. The file belongs to the tool and lies in its data directory. The hooks work in the session started with it and nowhere else; no settings file of the user or the repository is written, and there is nothing to remove. Without the flag nothing changes. Sessions of the VS Code extension cannot be started this way and stay without hooks; writing to `settings.local.json` for them is a decision of its own, after "Editing" can create hooks.
- _Which hooks._ `PreToolUse` for the start of a call and `PermissionRequest` for the moment of the question. Both with `async: true`: Claude Code does not wait for them, and by its documentation they cannot allow, deny or change anything. They print nothing. They are started without a shell (`command` and `args`), because on Windows without Git Bash a failed shell hook can block the call.
- _What they write._ One line per event to a file of the session in the tool's cache directory: the time, the event, the ids of the session, the agent and the call, and the name of the tool. The input of the tool reaches the script, but the script drops it. The commands on the screen still come from the log, after "Show commands".
- _When they write._ Only while a server watches the session; it says so with a file it renews. Otherwise the script ends at once. The file is deleted when the session ends or nobody has watched it for a minute.
- _How it is used._ A call from a hook is drawn as running and is marked as such; the log stays the source of everything else. When the call arrives in the log with the same `tool_use_id`, it replaces the one from the hook. `PermissionRequest` has no such id: it belongs to the last call of the same agent and tool that has not ended.
- _What it costs._ A Node process per call. The time it takes and its effect on a session with many parallel calls are measured before the step is called done.
- _Where it does not work._ `disableAllHooks`, `allowManagedHooksOnly`, a Node.js that is not found. When a session started with the hooks sends no event at its first call, the screen says so.
- The tool's own hooks are left out of coverage and lint, or they would look like a part of the harness.

### Drift between harnesses

When several vendors are configured in a repository, `daedalyze drift` matches their components and shows the differences.

- Matching goes by name, then by the hash of the normalized text, then by text similarity.
- Statuses: same, diverged, present at one vendor only, has no counterpart at the vendor.
- Matches that the tool guessed wrong are corrected by hand and saved in the config.
- One side is brought in line with the other by `dz transfer`, one component at a time (see "Transfer between vendors").

Implementation (`engine/src/drift.ts`, `daedalyze drift`):

| Family        | Node kinds         | Name key                                                                                                                               | What is compared                   |
| ------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `instruction` | `instruction`      | The directory the file applies to (a `scope` of the form `dir/**`, or the file's directory; `.claude/rules` without paths is the root) | Body without frontmatter           |
| `rule`        | `rule`             | None: text only                                                                                                                        | Rule text                          |
| `skill`       | `skill`, `command` | Name without the owner qualifier                                                                                                       | Description and body               |
| `agent`       | `agent`            | Name                                                                                                                                   | Description and body               |
| `hook`        | `hook`             | Normalized event and matcher (`^Bash$` = `Bash`)                                                                                       | Command                            |
| `mcpServer`   | `mcpServer`        | Name                                                                                                                                   | Transport, command, arguments, URL |

- The body is the text the model gets. Where an adapter keeps it in a field of a structured file (`ext.textAt`: `developer_instructions` of a Codex agent), only that field is compared and counted.
- Text is normalized: case, Markdown markup, whitespace; the names of vendors and instruction files (`CLAUDE.md`, `AGENTS.md`, Claude, Codex) are replaced with a single marker.
- Order: manual pairs, equal key (with several candidates, the closest by text), equal normalized text, then the pairs with the highest Dice coefficient over word sets, not below `drift.similarity` (0.6). A skill, command or agent whose text only points at the file of its counterpart is `same` (`stub`), as long as the descriptions are equal.
- Statuses in JSON: `same`, `diverged`, `only`, `no-counterpart` (the other vendor has no such kind; a vendor's kinds are `HarnessAdapter.kinds`).
- Findings: `drift/diverged` (warn), `drift/missing` (info, except `drift.single`), `drift/unknown-id` (warn). The exit code follows `--fail-on`, `error` by default, that is 0.

```yaml
drift:
  match: [[claude-code:agent:project:code-reviewer, codex:agent:project:reviewer]]
  unmatch:
    [[claude-code:rule:project:CLAUDE.md#4323566f64e8, codex:rule:project:AGENTS.md#c7e18d75da3e]]
  single: [claude-code:command:project:release-notes]
  similarity: 0.6
```

## Context and budgets

The tool calculates what each agent's context consists of and compares the result with thresholds from the config; it cannot put a hard limit on the context in someone else's runtime.

### Static calculation

For every agent (including the root one) `resolveContext` returns the composition of the context at session start.

| Category                               | When it is in the context                   |
| -------------------------------------- | ------------------------------------------- |
| System instructions and guidance files | always                                      |
| Rules scoped to paths                  | when working with files that match the glob |
| Skill metadata (name, description)     | always                                      |
| Skill body                             | after invocation                            |
| Agent descriptions                     | always, in the parent                       |
| Schemas of built-in and MCP tools      | always, unless the vendor defers loading    |
| Memory and included files              | by the vendor's rules                       |

Every row carries the number of tokens, the counting method and an `observed` or `computed` mark.

A row of known size also has `share`, its part of all known tokens of this context, and `rank`, its place by size; rows of one size have the same rank. `dz budget`, Context and the page of a component show these two and work out none of their own (`shareText` gives the words). The share is never of the window of the model, whose size the files do not tell. Rows of unknown size are in no share, and the output says so. Switching items off in the what-if does not change the shares: they are of what the harness loads.

### Size of MCP tools

No file says how large the tool schemas of an MCP server are: only the server knows, and to start it is against principle 8. So it is done by one flag, `dz budget --measure-mcp`, and by nothing else.

- **Which servers.** Those of the budget that is asked for, if a file of the repository configures them. Servers of the home directory, of plugins and of the organisation are left out: their settings are read without their values. One server in the config of several vendors is asked once.
- **Consent.** The command shows each program or address, the names of the variables it gets, and a warning about a package without an exact version. Then it asks. Without a terminal the answer is no, unless `--yes` is given.
- **The start.** Without a shell and without a sandbox, in the launch directory. The program gets the variables its config names and a few that programs need (`PATH`, the home directory, the temporary directory), not the whole environment. A server that needs something this start does not give, such as an unset variable, a header or a directory of its own, is left out with the reason.
- **The questions.** `initialize` and `tools/list` in all its pages; a server of protocol 2026-07-28, which has no handshake, gets `server/discover`. No tool is called, and what the server asks is refused. Time, size and the number of pages are limited; afterwards the program and what it started are stopped. A redirect is not followed, and no token goes over plain http to another machine.
- **What is kept.** In `mcp-sizes.json` in the cache directory: by a digest of the repository and the config, the date, the number of tools, and two sizes for each counter. `full` is the name, description and input schema of every tool as JSON and the instructions of the server; `names` is the names and the instructions.
- **How it counts.** A server whose schemas are in context from the start counts with `full`, one whose schemas load on demand with `names`. Such a line has `size: { origin: observed, at }`, and every report shows the date. After a change of the config the size is unknown again. A new version of the server is noticed only by measuring again.
- **Limits of the number.** A vendor may shorten descriptions or put more around them. Other machines have not measured, so their totals, and those of CI, are lower.

### Token counting

- Exact counting goes through the provider's count-tokens API, if the user has supplied a key.
- Without a key a local estimate is used. The report marks it as approximate.
- Results are cached by content hash and model.

### Dynamic analysis

Traces and runs are used to build: context growth by turn, the share of each category (tool results, model output, instructions), the peak, the number of compactions, the size of subagent returns.

### Budgets

```yaml
# .daedalyze/config.yaml
budgets:
  always_loaded_tokens: { warn: 12000, fail: 20000 }
  per_agent:
    reviewer:
      always_loaded_tokens: { fail: 6000 }
  mcp_schema_tokens_per_server: { warn: 3000 }
  subagent_return_tokens: { warn: 4000 }
  scenario_cost_usd: { fail: 2.00 }
```

The numbers in the example are arbitrary; the specification sets no default values. `mcp_schema_tokens_per_server` is checked for servers of the main agent whose schemas are in context from the start and whose size was measured.

| Budget type | Where it is checked         | What happens when it is exceeded            |
| ----------- | --------------------------- | ------------------------------------------- |
| Static      | `daedalyze budget`, CI      | Non-zero exit code, a finding in the report |
| Dynamic     | Report over traces and runs | A finding with example sessions             |
| Run cost    | Runner                      | The run stops                               |

### What-if

- Disabling a component in the UI recalculates the static budget instantly.
- On a recorded session an estimate of the effect is shown: how many tokens would leave each turn. The result is marked `computed`.
- `daedalyze budget --base main` shows the budget delta between the branch and the base. This is the basis of the pull request comment.
  - The base files are extracted into a temporary directory only with commands that read objects (`rev-parse`, `ls-tree`, `cat-file --batch`), with `core.fsmonitor` and hooks disabled: no checkout is made, and the repository's smudge filters and fsmonitor are not started. Symlinks, submodules, `node_modules` and files larger than 512 KB are skipped.
  - Line endings of the base are taken from the file in the working copy: with `core.autocrlf`, LF from the commit does not turn into a false delta.
  - The delta is calculated per vendor and agent, and rows go by node id: added, removed, size changed. Rule ids are built from the text hash, so shifted lines do not produce false changes.

### Optimize

A plan of what to change so that sessions start with fewer tokens (`optimizePlan` in `packages/server`). It needs no model and no network.

- **Proposals.** Remove a skill, agent, command or MCP server that is in context at session start and was not used in 20 or more sessions of its vendor; remove a rule that is in context from another file anyway. The conditions are those of [the fixes](#fixes-of-findings).
- **Saving** (`computed`): the difference between the budget now and with the patch applied in memory, so it is what `dz budget` reports after writing. It is given for each context (main agent and subagents); the number of a proposal is that of the main agent. A component whose size is not known, such as an MCP server, is named as not counted and never guessed. What saves nothing at session start is not proposed.
- **Total**: one more budget with all patches applied together, not a sum, since proposals overlap. Of several copies of a rule one always stays.
- **Evidence** is `observed` when it comes from imported sessions and `computed` when it comes from the files.
- **Undecided**: components without a logged use that are not proposed, each with the reason: `few-sessions`, `log-gaps` (the logs leave out runs of the hook), `not-logged` (an instruction loaded at every start leaves no trace of its use), `kind` (a silent hook may guard a rare case), `relied-on`, `shared`, `not-editable`, `refused`, `no-saving`.
- **Optional proposals** change when the model sees a text, so they are no part of the total and the patch until they are chosen. Their risk is `high`.
  - `limit-to-paths`: a project instruction of its own file, loaded at every start, of whose rules at least half name existing paths of the repository (five at most), is limited to these paths. The adapter decides whether the vendor can: today only `.claude/rules` of Claude Code. Not offered when more than half of 20 or more sessions worked in these paths.
  - `move-to-skill`: a section of 100 tokens or more of a project instruction becomes a skill, for every vendor that reads the file. The sections are those of the highest heading level that has several. A section with a rule stays, because a rule has to be in context before it is broken, unless all its rules name paths and at most a quarter of 20 or more sessions worked there. Sections with imports or relative links stay as well: they mean something else in another directory.
  - The description of the new skill is taken from the heading and the first line, without a model; `--describe <proposal>=<text>` replaces it.
  - Which files a session worked on comes from its tool calls; files touched only by shell commands are not in the logs.
- Chosen proposals that cannot be written together, or that would take the kept copy of a removed duplicate out of the session start, are refused.
- **`dz optimize`** prints the plan as text or JSON (the fields of `OptimizePlan`). `--only` and `--skip` pick proposals; the total is then counted for those. `--apply` goes through [the preview](#editing) and its confirmation; without it nothing is written. The exit code is 0 whatever the plan says.
- **`--verify`** runs the scenarios twice in the sandbox, with the harness as it is and with the chosen proposals applied to the copy, as one arm for each vendor whose session start changes. It starts like `dz run`: plan and cost estimate first, then a question or `--yes`; `--dry-run` stops before. The arm is bound and graded against the harness as it is after the change, so that a new skill counts as one.
  - A scenario is worse when its mean score is lower by more than `--tolerance` (default 0). One worse scenario is a regression, exit code 1. Without a worse one, but with a scenario that lacks a score on one side, nothing is decided: exit code 2. Scenarios that fail on both sides do not count as a regression.
  - With `--apply` the change is offered for writing only when no scenario is worse and all could be compared.
  - The batch is stored with the option `optimize` (ids of the proposals); its arm runs count neither for coverage nor for the status of rules.
  - It says nothing of what the scenarios do not cover, and few runs make small differences noise.
- What only a removed component relied on is proposed by the next plan, not by the same one.

### Runtime regulation

The context can be limited while an agent is working only by the vendor's own means: disable a server or tool, narrow the agent's tool list, add a hook. The tool suggests such edits as recommendations on findings and applies them through the usual editing path.

## Testing: scenarios, datasets, runs

Scenarios are executed by the vendor's real harness in a sandbox, and the report answers three questions: which component fired, which one should have and did not, and which rules were followed.

### Scenario format

```yaml
# .daedalyze/scenarios/review-pr.yaml
name: review-pr # the file name by default
prompt: |
  Look at the changes in src/billing and say whether they can be merged.
fixture: fixtures/billing-change # a directory, laid over the copy of the repository
vendors: [claude-code, codex] # all vendors of the repository by default
runs: 3
max_turns: 20
timeout_seconds: 300
max_cost_usd: 1.00
allowed_tools: [Read, Grep, Glob, "Bash(npm test *)"]
expect:
  - agent_spawned: code-reviewer
  - skill_invoked: security-checklist
  - tool_order: { before: "Bash(npm test *)", after: Edit }
  - not: { skill_invoked: release-notes }
  - rule: no-direct-db-access
  - judge: |
      PASS if the reply names specific files and gives a verdict.
      FAIL if there is no verdict.
```

- Scenario fields are named as in native evals: `runs`, `max_turns`, `timeout_seconds`,
  `allowed_tools`, `disallowed_tools`, `model`, `tags`, `env` (`EVAL_*` keys). Our own fields:
  `vendors`, `fixture`, `solution`, `max_cost_usd`. The names of the first draft (`limits`, `timeout_s`,
  `allow_tools`) are read too.
- An `expect` item is written in short form (`skill_invoked: name`,
  `tool_used: { tool: Bash, min: 2 }`) or in the native form `{ type: tool_used, tool: Bash }`; the
  `graders` key is equivalent to `expect`. `weight` and `name` may be given next to the short key.
  `judge` is a synonym of the native `llm`.
- The subdirectory `.daedalyze/scenarios/<dataset>/` sets the dataset name; files in the root of the
  directory belong to the `default` dataset.
- `daedalyze dataset validate` checks the form, giving the field path and the file line, and against
  the harness it checks that the vendors are present in the repository, the `fixture` directory
  exists, regular expressions compile, and the named skills, agents, hooks, rules and instruction
  files are found. An unknown name is a warning: the component may be built in or live in a layer
  that was not read.

The concepts and grader names are compatible with the [native evals of Claude Code plugins](https://code.claude.com/docs/en/plugin-evals.md), so that cases can be converted both ways. The difference: native evals load only the plugin and do not load the project config, while here the whole project harness is under test.

### Datasets

A dataset is a named set of scenarios. There are four sources.

| Source                      | Command                      | How it works                                                                                 |
| --------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------- |
| Logs of past sessions       | `daedalyze dataset mine`     | Extracts user prompts, removes duplicates, redacts secrets, proposes a list for confirmation |
| Generation from the harness | `daedalyze dataset generate` | A model reads the IR and writes positive and negative cases for every skill, agent and rule  |
| Import                      | `daedalyze dataset import`   | JSONL or CSV with prompts and expectations                                                   |
| By hand                     | Editor in the UI, or YAML    | For critical workflows                                                                       |

Generated and mined scenarios enter the dataset only after a human confirms them.

- `dataset mine` reads prompts straight from the vendor's logs: the trace store keeps no text. By
  default the first prompt of each session is taken, because later ones rely on the conversation
  (`--turns all` takes all of them). Short prompts (under 20 characters), repeats (identical after
  normalization, or with a share of common words of 0.85 or more) and prompts that have already
  become scenarios are dropped.
- Keys and tokens of known formats, passwords in assignments, credentials in URLs and email
  addresses are redacted from the text; the repository path becomes relative, and the home directory
  becomes `~`.
- Proposals are written to `.daedalyze/proposals/mined-<time>.yaml`. A `.gitignore` is created next
  to them so that prompt text does not get into git by accident. The command's output contains only
  names and counters.
- Each proposal gets graders from what fired in its turn: `skill_invoked` and `agent_spawned` for
  harness components (built-in ones are not taken) and `hook_fired` for a hook that blocked
  something. This is a starting point, for a human to edit.
- `dataset accept <file>` moves proposals with `accept: true` (or all of them with `--all`) into
  `.daedalyze/scenarios/<dataset>/` and removes them from the file. A proposal without graders or
  with a name already taken stays in the file with the reason.
- `dataset import` accepts JSONL (one line is one scenario, in the fields of the file) and CSV with a
  header. In CSV a column named after a grader adds one grader per value separated by `;`, and
  `not_<grader>` adds its negation; the `expect` column contains a list in YAML. An import is all or
  nothing: on any error not a single file is written.
- `dataset generate` takes the skills, agents and rules of the project and local layers (the user
  layer is not loaded in the sandbox). A component shared by several vendors (the same name; for a
  rule, the same text) is one target: the cases go to each of them. One model call per component; the
  model gets the name and description of the component, the names and descriptions of neighboring
  skills and agents of the same vendor, the text of the component (of a skill or agent without its
  frontmatter, up to 8000 characters, with known kinds of secrets cut out), and up to 200 paths of repository files:
  those the agent will see in the copy, the shallowest ones (`--no-paths` does not send them). Other file
  contents and logs are not sent. The system prompt says that the copy is clean (no diff, branch or
  PR), that nobody answers questions during the run, and that only paths are known, so a task must be doable whatever is in
  the files, and that there is no network and no installed dependency, so nothing may depend on a test suite or a build; it
  forbids inventing paths. A positive case does not ask for what the component would add, and its criterion does: a request that
  spells it out passes on both sides. A criterion asks for one to three things and passes every sound way to do them.
- Before the calls the command shows what will be sent and to which model, and asks for confirmation
  (`--yes`, `--dry-run`). The defaults are 20 components, 2 positive and 1 negative case for each,
  and a limit of $2 (`--limit`, `--positive`, `--negative`, `--max-cost`).
- Every case gets a `judge` with `focus: result` and a criterion that the model writes: an agent may put its work in the
  reply or in a file; a case without one is
  dropped. The criterion does not mention the component or its steps, because it also decides the runs
  without the component. A positive case of a skill or agent also gets `skill_invoked`/`agent_spawned`, a negative one
  their `not`. It may take 30 turns, not the usual 10: a component that asks for a test first needs them. Proposals are written to `.daedalyze/proposals/generated-<time>.yaml` with
  `accept: false` and are accepted with the same `dataset accept`.

### Runner

- Each run happens in a temporary copy of the repository's working tree as it is on disk, with uncommitted harness edits. `.git`, `node_modules` and the whole of `.daedalyze/` are not copied: the agent must not see scenarios, graders and mock responses. The scenario's `fixture` directory (it may also live in `.daedalyze/`) is laid over the copy. The original does not change.
- Isolation is Docker. One image `daedalyze-sandbox:<hash>` contains the CLIs of all vendors at pinned versions (`node:22-bookworm-slim`, git, ripgrep, a non-root user). The image is built after confirmation, before the first run.
- Each run gets: a copy of the repository in `/work`, an empty home directory in `/home/dz`, an internal Docker network with no way out. The only other thing in this network is a proxy container that lets HTTPS (CONNECT, port 443) through to the vendor's hosts (`api.anthropic.com`, `api.openai.com`; for Copilot `api.github.com` and its own API) and refuses all others. The agent's container gets the address of the proxy with `--add-host`, so that it needs no name service. npm is told to stay offline (`npm_config_offline`): behind a proxy that refuses, `npm install` does not give up and burns the time of the run. The container runs without capabilities, with `no-new-privileges` and with memory and process limits.
- The key is passed through the environment of the `docker` process (`-e NAME` without a value) and does not reach the command line. The run's home directory is deleted once the outcome has been read: it holds the transcript with text.
- Claude Code: `claude -p` with `--session-id`, `--max-turns`, `--max-budget-usd` (what remains of the cost limits), MCP from mocks only (`--strict-mcp-config --mcp-config`). With an `allowed_tools` list the mode is `dontAsk` (everything outside the list is denied), without it `bypassPermissions` inside the container. `/work` is marked as trusted in the sandbox's `~/.claude.json`, as on the user's machine: otherwise Claude Code ignores the project's `permissions.allow`. The project's permissions are added to the scenario's `allowed_tools`. Authorization: `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`.
- Codex: `codex exec --json` without approvals and without Codex's own sandbox (the container holds the boundary); the working directory is marked as trusted. Codex merges config layers table by table, so `-c` can neither remove a project server nor replace an HTTP server with a stdio mock: the runner removes `mcp_servers` from `.codex/config.toml` of the working copy (`HeadlessCli.prepare`) and passes the mocks through `-c mcp_servers={...}`. Codex cannot limit the number of turns or the tool list and does not report cost: the plan warns about this, and such runs do not count toward the cost limits. Authorization: `CODEX_API_KEY` or `OPENAI_API_KEY`.
- Copilot CLI: `copilot -p` with `--output-format json` and `--session-id`; `/work` is in `trustedFolders`, without which the hooks and settings of the project do not count. A server of `--additional-mcp-config` replaces one of the same name, and every other server of a file or a plugin of the repository is switched off with `--disable-mcp-server`. A server in the header of an agent starts even so, therefore `HeadlessCli.prepare` takes `mcp-servers` out of the agents of the working copy; such an agent gets the mocks of the session, and its file counts as changed. With an `allowed_tools` list everything that would ask is refused, without it `--allow-all` inside the container. Syncing of sessions, updates and built-in servers are off. Copilot has no turn limit and counts in AI credits and premium requests, not in money: such runs do not count toward the cost limits. Authorization: `COPILOT_GITHUB_TOKEN` only. `GH_TOKEN` and `GITHUB_TOKEN` are not taken, because they often open more than Copilot and the agent can read its environment.
- OpenCode: `opencode run --standalone --format=json` of version 2. Everything the run needs is in `OPENCODE_CONFIG_CONTENT`, which outranks the files of the repository, so the working copy stays as it is. Version 2 takes a server whole from the strongest file: a mock replaces the one of the same name and keeps its `codemode`, and every other server is an entry with `disabled: true`. With an `allowed_tools` list there is a rule that denies everything, then rules that allow what changes nothing (`read`, `glob`, `grep`, `skill`, `todowrite`, `subagent`) and the listed tools, then those of `disallowed_tools`, since the last rule that fits counts; without the list `--auto` inside the container. Rules in the header of an agent come after these and stay stronger. Hooks are code of plugins: those in the repository run in the container, those from npm do not load, as no registry is open. The outcome is read from the database in the home directory of the run. There is no turn limit and no cost limit in the CLI; the cost is reported when OpenCode knows the price. Authorization: the key of the provider of the model, and only its host is open. A repository with `versions: { opencode: 1 }` is refused, as the result would be that of another harness. OpenCode cannot be the judge: its CLI would keep every question as a session among those of the user and load their plugins.
- The plan shows the state of Docker, the image (ready or to be built) and missing keys. Without Docker or without a key, runs do not start.
- MCP servers are replaced with mocks. Every server that the vendor would start from the repository (not the user layer, not disabled) is either replaced with a mock of the same name or turned off. Real servers are not started in runs. The plan shows per vendor which servers are mocked and which are off for lack of a mock.
- A server's mock is a file `.daedalyze/mocks/<server>.yaml` (or `.json`). The scenario's `mocks` field replaces the repository's mock for its servers. Format:

  ```yaml
  tools:
    create_issue:
      description: Create an issue
      input_schema: { type: object, properties: { title: { type: string } } }
      responses:
        - input_match: '"title":"[^"]*bug' # a regular expression over the JSON of the arguments
          result: Issue 7 created
        - result: Issue 8 created # without input_match: for any call
    list_issues: "[]" # short form: one response as text
  ```

  A response is `result` (text) or `content` (MCP content items); `is_error` marks the response as an error. A call that no response fits gets the error "no response matches", not an invented response. `dataset validate` checks mocks: the format with the file line, regular expressions, the existence of the server in the harness (a warning).

- The mock server is a Node script without dependencies in the sandbox image, stdio, line-by-line JSON-RPC: `initialize`, `ping`, `tools/list`, `tools/call`. In the container the mocks are in a read-only directory.
- Responses from a recording of a past real call are not supported yet: the trace store does not keep tool results, and recording requires starting the real server.
- By default there are three runs per scenario; parallelism is configurable.
- Before the start a cost estimate is shown: scenarios × runs × ablation arms × average spend from history. The `--max-cost` cap stops the run and gives a partial result. So does a judge that fails six calls in a row: runs without a score would be paid for in vain.
- The average spend, with the cost of the judge, is taken from past runs of the same scenario on the same vendor, otherwise from the vendor's average. If there is no history, the estimate is "unknown", and the upper bound is calculated from the scenarios' `max_cost_usd`.
- The cost of a run is the number its CLI reports. A CLI prices a model it does not know like another one: Claude Code 2.1.288 reported Haiku 5.5 at the price of Sonnet. So the pinned version is raised when a new model comes out.
- Claude Code reports the cost in its last line, so a run that was killed (a timeout, a stop) has none. Such a cost is not
  known, which is not zero: the record has `costUnknown`, and totals have `unpriced`, the number of such runs, and are shown as "at least $X".
  In the limits it counts by an estimate: the tokens in the log of the run at the highest price per token of the runs of the
  batch on the same model; else the average of past runs of the scenario; else all that was left. Never more than that, since the
  CLI has the rest of the limit as its own. The batch may stop too early, not too late. Codex and Copilot CLI never report a cost: their
  runs count for nothing, and the plan warns of it.
- Starting requires confirmation: the answer `y` in the terminal or the `--yes` flag.
- Limits are checked before the start of each run: `--max-cost` for the whole launch and `max_cost_usd` per scenario. Runs over the limit are recorded as skipped, and the launch is marked partial (exit code 2). Runs already in progress finish, so with `--parallel N` an overspend of N − 1 runs is possible. Ctrl+C aborts the runs in progress and starts no new ones.
- A stop (`Ctrl+C`, or **Stop** in the UI) kills the containers of the runs in progress. They are recorded as `error: stopped` without a score, like a run cut off at its cost limit: they say nothing about the harness. Every run is stored as it ends, so an interrupted program loses none that was paid for.
- A run that crashed without events gets a score of 0, as in native evals.
- A run that ended because the connection was lost (`EAI_AGAIN`, `ECONNRESET`, "can't reach the API server" and the like) is
  started once more in a new copy, when the limits leave room for it. Its record is that of the second attempt, with the cost
  of both and the first error in `retried`. A refusal, such as a quota or a login, is an answer and is not repeated.
- A run that the vendor's CLI stopped at the remainder of the limit passed to it (`--max-budget-usd`)
  gets the status `budget`: there is no score, the judge and the rule checks are not asked, and the
  launch is marked partial. Such a run says nothing about the harness, so it does not pull the
  scenario's score toward zero.
- The reason for a run's error is taken from the CLI's outcome (`result`, `errors`, the subtype), and
  only without an outcome from the last line of stderr: it often holds an unrelated warning.
- Repeatability: `daedalyze runs compare` compares two batches by scenario, vendor and ablation
  arm, on the same model: the mean score, the spread of runs within a batch, the change. A change larger than
  `--tolerance` (0.25 by default) gives exit code 1. Without `--a`/`--b` the newest batch is compared
  with the nearest earlier one that has the same scenarios. `daedalyze runs` lists the repository's
  batches.
- Results are kept in a separate database `runs.sqlite` in the user's data directory: it is not a cache and is never recreated. It stores events (sizes and digests), verdicts, cost, time and the hosts the sandbox proxy did not let the agent reach. The reply text, the transcript and tool inputs are not stored.
- Proxy refusals: after a run the runner reads the log of the proxy container and saves up to 20 unique targets (`host:443` for HTTPS, `http://host` for plain HTTP). The `dataset run` report lists them with the number of runs: a tool that needs the network fails in runs.
- The vendor is launched through the adapter's `headless` in the runner's Docker driver; events are bound to the IR by the working directory the CLI saw (`/work`).

### Graders

| Type                                           | Checks                                                       | Model call           |
| ---------------------------------------------- | ------------------------------------------------------------ | -------------------- |
| `tool_used`, `tool_order`                      | The fact and order of tool calls                             | no                   |
| `skill_invoked`, `agent_spawned`, `hook_fired` | That a component fired, by name                              | no                   |
| `instruction_loaded`                           | A rule or file got into the context                          | no                   |
| `regex`, `file_exists`                         | The text of the reply, trace or file; the presence of a file | no                   |
| `budget`                                       | Context peak, cost, number of turns                          | no                   |
| `rule`                                         | The check bound to a rule                                    | depends on the check |
| `judge`                                        | A PASS/FAIL rubric, three judge votes                        | yes                  |
| `script`                                       | The exit code of a command on a copy of the result           | no                   |

- A grader gives "passed", "failed" or "unknown". "Unknown" means that the needed data is missing: an
  imported log has no tool arguments, reply text or working directory. Such a grader is left out of
  the score and shown separately.
- The score of a run, as in native evals, is the weighted share of graders that passed, but only
  among the decided ones. The score of a scenario is the mean over its runs.
- A tool argument is given as a regular expression over the JSON input (`input_match`) or as a
  pattern in the form of a permission rule: `Bash(npm test *)`, where `*` is any text; it is compared
  with the `command` field of the input. The tail ` *` also allows the command without arguments:
  `npm test *` matches `npm test`.
- `instruction_loaded` is credited by a load event in the log, by a tool reading the file, or by the
  vendor's loading rules: a file with the `always` mode, or `conditional` if the session touched a
  file from its paths. The last two cases are marked as computed.
- `daedalyze dataset grade <scenario> --session <id> [--turn N]` applies a scenario's graders to an
  imported session without running an agent.
- Targets of `regex` and `judge` (`target`): `last_message` is the agent's reply, `trace` is the
  transcript, `files` is the paths of created files, one per line (as in native evals, without
  contents), `{source: file, path}` is the contents of a file after the run, `changed_files` is the
  contents of all files created or changed in the run (Daedalyze's own target: a rule check needs the
  code the agent wrote, and the paths are not known in advance). A file counts as changed when its
  size or modification time differs, a link when it leads elsewhere; a link is shown as `(a link to X)`. Only regular files
  that lie in the working copy are read: one behind a link out of it counts as absent. Before the session log is read, links,
  pipes and sockets are removed from the home of the run; a file longer than 100,000 characters is truncated, and the
  total is at most 1,000,000. `result` is the reply together with those files; without one of the two, as in an imported
  session, it is unknown. A judge gets an edited file in it as a diff with 8 lines around each change, and a new one in
  full; a `regex` gets the whole text of both. Where the text before the run is not known, because the original changed
  meanwhile, or the diff would be longer than the text, the text after the run is shown.
- `judge` (`llm`) judges the text the grader looks at (`focus`: the reply, a file, the list of
  created files, changed files, the transcript) against a criterion. The judge is a pinned model
  (`claude-opus-5-5`; `--judge-model` changes it deliberately), effort `low`, no tools. The first two
  votes are asked in parallel; the third only if they disagreed or one of them failed. The majority
  of three decides; without a majority the grader is "unknown". Texts longer than 8000 characters, or 24,000 with `result`,
  are not judged ("unknown").
- The text of the run is passed to the judge as data in `<evidence>` tags; the system prompt tells it
  to ignore anything in the text addressed to the judge. The run result records the verdict, the
  number of votes, the model and a reason of up to 120 characters; the reply text is not stored.
- The judge is asked after the run, except for runs with an error. Its cost is recorded separately
  (`judgeCostUsd`) and counts toward `--max-cost` and `max_cost_usd`. `--no-judge` leaves `judge`
  graders unknown. The run plan shows the number of `judge` graders and the judge model.

- `script` runs a command (`run`, `files`, `cwd`, `timeout_seconds`, `image`) after the evidence of the run is read and before the judge, unless the
  run ended in an error, at its cost limit or by the user. [`TESTING.md`](TESTING.md#check-the-result-with-code) has the fields and how to use them.

#### Commands as graders

- **Two containers for a command.** The first lays a fresh copy of the result, over it the files of the check, into an empty directory; the second
  runs `sh -ec <run>` there. Neither has a network, keys or capabilities. The first is always the sandbox image, so an image of the user needs only `sh`. The second has 4 GB of memory
  and at most 512 processes.
- **A command that started always passes or fails.** The exit code is that of the container, not of the docker client. Unknown is left for docker, a stop by the user, and
  an imported session: else the code of the agent could take itself out of the score.

| What happened                                      | Verdict | Said as                              |
| -------------------------------------------------- | ------- | ------------------------------------ |
| Exit code 0                                        | pass    | `exit 0 in 1.4 s`                    |
| Any other code, 125 and 137 included               | fail    | `exit 1 in 2.3 s`                    |
| `timeout_seconds` or the memory were not enough    | fail    | `no result in 60 s`, `out of memory` |
| `cwd` is not there, no directory, or leads outside | fail    | `no directory api after the run`     |
| Docker did not lay the files or start the command  | unknown | the reason of docker                 |

- **Tried before anything is paid for**: on the untouched copy, on `solution` (a directory of the scenario with a finished solution, laid over the code), and on the starting
  copy of every other side of a comparison. No start when a command is missing (126, 127), docker does not run it, or it does not pass on the solution. Only a warning
  when it passes without any work, reaches a limit, has no `cwd` yet, or differs between the sides.
- **Fixed for a batch**: files and solutions are copied at the start, and each verdict has a digest of the command, its files and the image. `runs compare` says where it
  differs. Three commands in a row that docker does not start stop the batch.
- **Output** is never stored. The terminal and the **Tests** screen show the end of it for the trial, where no agent took part; `--show-output` also for runs. Secrets and paths of the user are cut out.
- A rule check cannot be a `script`: it would run in every run of every scenario.

### Coverage report

- The "scenario × component" matrix with the share of runs in which the component fired.
- Four outcomes for each component: expected and fired, expected and did not fire, not expected and fired, never tested.
- Components without a single scenario are put in a separate list: this is a gap in the dataset, not in the harness.
- The same matrix is built from the logs of real sessions, at no run cost.
- With several vendors the report compares them on one dataset.

Implementation (`runner/src/coverage.ts`, `daedalyze coverage --source runs`):

- The source is baseline runs (without ablation arms) from the last `--batches` batches, 20 by
  default. For each "scenario × vendor" pair only the newest batch is taken: old runs are not mixed
  with runs made after a harness edit.
- A component is "expected" by a scenario if a positive grader names it: `skill_invoked`,
  `agent_spawned`, `hook_fired`, `instruction_loaded` (a path pattern) and `tool_used` with the
  prefix of an MCP server's tool. Graders inside `not` and rule checks create no expectations.
- "Fired" means the node is in the bound events of the run; for an instruction, it was loaded; for an
  MCP server, any of its tools was called.
- The report includes the components of the project and local layers: skills, commands, agents, MCP
  servers, hooks, instructions, documents. Rules are shown on the "Rules" screen.

### Rule checks

| Rule status | Condition                                       | Recommendation                          |
| ----------- | ----------------------------------------------- | --------------------------------------- |
| Not loaded  | Did not get into the context in any run         | Check the path scope and the layer      |
| Unchecked   | Loaded, there is no check                       | Write a check or rephrase the rule      |
| Holds       | The check passes in the set share of runs       | Nothing                                 |
| Violated    | Loaded, the check fails                         | Rewrite the rule or turn it into a hook |
| Redundant   | Without the rule the check passes just the same | Delete the rule and free up context     |

- A rule check is any grader from the table above, bound to a `Rule` identifier. It is stored in `.daedalyze/rules/`.
- The tool proposes a check from the rule's text; a human confirms or edits it.
- A rule like "tests before commit" is checked deterministically through `tool_order`. Vague rules are checked by `judge`.
- A check file is `.daedalyze/rules/<name>.yaml` with the fields `rule` (a fragment of the rule's
  text, ignoring case, whitespace and the emphasis characters `` ` * _ ``, or a node id), `vendors`
  (by default all whose rule matched), `applies` (a deterministic grader: the check counts only in
  runs where it passed) and `check` (any grader except `rule` and `script`). Binding by text survives edits to
  neighboring lines of the file; a rule shared by vendors gets one check.
- Each run evaluates all the rules of its vendor (the project and local layers): whether the rule was
  loaded (an event in the log, a read by a tool, `always`, `conditional` by touched paths) and the
  verdicts of its checks. The result is written to the run store. Checks with `judge` are judged only
  for loaded rules where `applies` passed; their cost counts toward the limits.
- The `rule: <name>` grader in a scenario takes the check by file name, or the first check of the
  rule with that id; if `applies` did not pass, the grader is "unknown".
- `daedalyze rules [status]` calculates statuses over the runs of the last 20 batches (`--batches`):
  "not loaded", "unchecked", "not applied" (the checks never applied), "holds" (the share that
  passed is not below `--threshold`, 1 by default), "violated", "untested", "redundant" (followed in
  the ablation runs without this rule too). Ablation runs do not count toward the other statuses. A
  violated rule gives exit code 1.
- `daedalyze rules suggest`: one model call per unchecked rule and vendor, because tool names differ
  between vendors. The model gets the rule's text, the grader catalog and the vendor's built-in tools
  (the adapter's `builtins.tools`), and answers with a check with `applies` or with a refusal ("cannot
  be checked from one run"). Proposals go to `.daedalyze/proposals/rules-<time>.yaml`; `rules accept`
  moves the accepted ones into `.daedalyze/rules/`.

### Ablation

- A scenario is run twice: with the component and without it. The difference shows the component's contribution.
- Ablation is selective: the user marks the components, because each arm doubles the cost.
- The component is disabled in the copy of the repository through the same `adapter.write`; the source files do not change.
- `daedalyze run --ablate <component...>`: a node id, `kind:name`, a name or a fragment of a rule's
  text; only the project and local layers (the user layer is not loaded in runs). A name that matches
  several components of one vendor is an error with a list of ids. Each component is its own arm: the
  same scenarios and the same number of runs on the component's vendor, right after the baseline
  ones, so that a batch interrupted by a limit keeps its pairs. For `max_cost_usd` an arm is a
  separate scenario.
- What "remove" means is up to the adapter: for a rule, cut out its lines; for an instruction file,
  agent or command, delete the file; for a skill, delete its directory; for a hook from JSON
  settings, delete the entry while the rest of the file keeps its formatting. Hooks and agents from
  Codex's `config.toml` cannot be removed yet. An MCP server is removed without edits: in runs
  servers are reachable only through mocks, and the arm simply gets no mock.
- Nodes from the component's files and lines go together with it (the rules of a deleted `CLAUDE.md`,
  the tools of a server); in the run they are "not loaded: removed for ablation". The checks of a
  removed rule are still evaluated and judged: they are what the arm was launched for.
- The plan shows the number of runs and the edits for each arm. The outcome of `run` is the mean
  score of each scenario with and without the component, the difference and a verdict (below). Graders that only ask whether the component of the arm was used
  (`skill_invoked`, `agent_spawned`, `hook_fired`, `instruction_loaded`, `tool_used` of its MCP server, also through `not`
  or a rule check) are left out of this comparison on both sides, unless another component could satisfy them too:
  without the component their answer is known beforehand. How often it was used with the component there is shown apart. A
  scenario with no other grader is "not comparable". A run that ended in an error is left out of the comparison:
  a lost connection on one side would look like the work of the component. The score of the scenario itself counts it as 0. That score also keeps the graders of use, and so does
  `dz optimize --verify`, whose arm is a plan and not a component. The exit code depends only on the baseline runs. In the store a run of an arm
  has the `ablated` column (version 3).

#### Verdict

`verdictOf` in `packages/runner` turns the scores of both sides into one of five verdicts. It is a pure function: the same
scores give the same verdict, in whatever order the runs ended.

| Verdict         | When                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| Not used        | Runs with the component asked for its use, and it was used in none of them                              |
| Not enough data | Fewer than 3 scenarios scored on both sides, or no difference shown and too little to say there is none |
| Helps, harms    | p is at most 0.05, and the mean scores differ by at least 0.1                                           |
| No difference   | Neither of these, with at least 3 scenarios of 5 runs on each side that do not always fail              |

- p comes from a two-sided permutation test: the runs of a scenario are dealt out to the two sides at random, 20,000 times with
  a fixed seed, and p is the share of deals with a difference at least as large as the real one.
- A verdict that rests on one scenario says so: "helps in one case", with its name (`onlyIn`). This is the case when it has more
  than half of the whole difference and the test finds none in the others. The scenarios of a small effect may each be needed for
  p, because fewer runs are left without them; none of them is named.
- A scenario that failed in every run on both sides (`failed` counts them) may be too hard to show anything, so "no difference"
  does not rest on it. One that always passed does count: the agent does the work without the component.
- In a simulation with a component that does nothing, 3 scenarios of 5 runs gave a wrong "helps" or "harms" in about 2 % of cases.
- "No difference" means "none shown". In the same setting a fall of the success rate from 80 % to 40 % is found in about half of
  the cases, one from 80 % to 60 % in a tenth; with 10 runs in 84 % and 27 %. So the output says how to see smaller ones.
- `visibleEffect(cases, runs)` is the smallest difference that is found in at least 4 of 5 tests: 0.6 with 3 cases of 5 runs, 0.4 with 6, 0.3 with 6 of
  10. It is a bound known before the first run: worked out for runs that pass or fail, around a score of 0.5, where chance is largest.
  `dz prove` names it in the plan and next to "no difference", also on the card, without the cases that always failed.
- `dz optimize --verify` shows the same test over all scenarios of a vendor, but it does not decide by it: any score
  lower than `--tolerance` allows is a regression, because the check guards a change and must not let harm pass for lack of runs.

#### `dz prove`

`daedalyze prove <component> [path]` answers one question: does this component help? It is `run --ablate` with the cases
picked or written for it.

- The component is named as for `--ablate`. It is tested on one vendor, the first that has it and can run; `--vendor` picks
  another. Whether it can be taken out is checked before anything is paid for, and so are Docker and the credentials.
- Cases are the scenarios of the dataset that name the component in a grader, also through `not` or a rule check, and
  have a grader for the result besides. For a rule they are those that name it or its check, and accepted cases that were
  generated for it. At most `--cases` (6) are taken, two thirds of them where it should be used. `--scenario` names others.
- With fewer than 3 of them, or none where it should be used, a model writes the missing ones for a skill, agent or rule as
  `dataset generate` does, in one call. This is shown and asked about before the runs, with the number of runs to come.
- Written cases run from memory. They are kept in `.daedalyze/proposals/prove-<time>.yaml` and enter the dataset only with
  `dataset accept`. No other file of the repository is written.
- Each case runs `--runs` (5) times with the component and as often without it, whatever `runs` the scenario has: 60
  runs by default. The cases, the plan and the estimate are shown first. `--yes` answers both questions; `--dry-run` calls
  and runs nothing. `--max-cost` covers the cases, the runs and the judge together.
- The output is the verdict and what it does not say, the mean scores, the lowest and highest score of a single run on each
  side, p next to its threshold, how often the component was used (apart for cases that want it and those that do not), the
  runs, the models, the version of the vendor CLI and the cost. It also says in how many cases the score differs at all, and
  marks those that failed in every run on both sides, or passed in every one (`always` in the JSON): a mean hides that one case
  made all the difference. When the component was used in fewer than half of the runs that should use it, a sentence under the
  verdict says so: the scores then say little about it. The exit code is 0 with any verdict and 2 when the batch was
  cut short.
- `--format markdown` prints the result for a pull request or a README; plan and questions go to stderr. `--card result.svg`
  also writes it as a picture: one SVG without scripts, fonts or links, on a ground of its own, in the light or dark scheme of
  the reader. Both have the verdict, the scores, the spread, the runs, the cost, the models, the version of the vendor CLI, the
  date and the command that repeats the test. Names come from the repository and are escaped. Prompts, replies and paths are
  left out, but the name of an instruction file is its path. `--launch` stands in the command without its directory.
- Whether the card can be written is checked before anything runs. A file that is not a card is not overwritten. It is sent
  nowhere. With cases a model just wrote, the command repeats the test only once they are in the dataset; the output says so.

## Editing, library, blueprints, workflow builder

All four features write to the harness in one way: IR patch → `adapter.write` → file diff → confirmation; the tool has no storage format of its own.

### Editing

- The form for each entity is built from the adapter's schema (`entitySchemas`), so new vendor fields need no UI changes.
- Operations: create, rename, delete, move between layers; change the description, model or tool list; enable or disable a hook, an MCP server or a single tool.
- Before writing, the tool shows the file diff, new lint findings and the context budget delta.
- Writing preserves formatting and comments. To do this, the parsers work with a concrete syntax tree instead of rebuilding the file.
- Undo is done with git. The tool warns if an affected file has uncommitted changes or is not in git at all, as `settings.local.json` often is.

The first version writes with four operations: `remove`, `setText`, `setField` (`description`, `tools`, `model`, `paths`; the adapter maps them to the vendor's own fields) and `create` (instruction, rule, skill, agent, command). Hooks and MCP servers are created too, under the stricter rules below. Rename, move between layers and switches come later as further operations.

A custom source takes two operations. `describe` adds a directory to `sources` in `.daedalyze/config.yaml`, or creates that file: the names of its directories (`agents`, `skills`, `policies`, ...) say what the Markdown files in them are, and other Markdown files become documents. The rest of the config stays as it is, and a directory outside the repository or already described is refused. `relink` replaces a name in a list of references that leads nowhere, in the frontmatter of a Markdown file. The adapter lists such names in `ext.unresolved` and the kinds they may mean in `ext.unresolvedKinds`. What else the files mean is known only to those who made the layout.

How a patch reaches the disk:

1. The adapter turns the patch into file edits. It parses the edited YAML, JSON or TOML again and refuses if anything but the requested value changed.
2. The preview reads the harness once more as if the edits were written (`withChanges` in `adapter-kit`; the disk is not touched) and compares components, lint and drift findings and the budget with those of now. Findings from session logs are not foreseen. Its id is a digest of the affected files before and after.
3. The user confirms this id. The edits are computed again; if the id differs, because a file changed since, nothing is written and a new preview is needed. There is no way to write without a preview.
4. The new files are prepared next to the old ones and renamed into place. If a step fails, the files already replaced are restored. A power failure in the middle can still leave a part of the change.

Only files of the project and local layers inside the repository are written; this is checked on the real path. When a file is a symbolic link inside the repository, its target is edited and the link stays.

#### Creating components

`dz new <kind> <name>` creates a skill, agent, command or instruction (`createPlan` in `packages/server`). It works out one `create` operation per vendor and hands the patch to the preview above.

- **For whom.** Every vendor with files of its own in the repository, or those named with `--vendor`. A vendor that has no such kind is left out with a note, unless no vendor has it.
- **No needless copies.** Vendors are asked in turn, each on the harness as it is with the files made so far. One that already finds the new component there, as Copilot CLI does in `.claude/skills`, gets no file of its own, and a note says so.
- **An instruction** is named by its path, and the path says for whom it is: the first vendor that takes it creates the one file. So `dz new instruction CLAUDE.md` works in an empty repository, where other kinds need `--vendor`.
- **All or nothing.** If one of the vendors refuses, nothing is offered: a tool list that Codex cannot express is a restriction, and must not be lost on the way. The answer names the vendors that would take it.
- **A model** belongs to one vendor, so it cannot be set for two at once.
- **The text** comes from a file or standard input. Without one the file gets a start with lines marked `TODO`, and a note says so.
- **In the UI** the same is a form, opened with **+** in the top bar, from the palette and from the screen of an empty repository. It asks `create/plan`, then shows and writes the files like the fix of a finding. Changing the form after that takes **Write** away until the new files were shown.

#### Creating hooks and MCP servers

They run code, so more is asked of them than of a text (`packages/server/src/runs.ts`). This holds for every patch with such a `create`, not only for `dz new`.

- **Where.** They are added to a file of settings, and the rest of the file stays as it is: `addToJson` in `adapter-kit`, `addTable` for TOML. The adapter names the file and knows the events: `.claude/settings.json` and `.mcp.json`; `.codex/hooks.json`, or `config.toml` when that has the hooks of the directory, and `config.toml` for servers; `.github/hooks/hooks.json` and the one of `.mcp.json` and `.github/mcp.json` that counts.
- **What will run** comes before the files (`EditPreview.runs`): the command or the address, when, with which rights, which variables it is given. It is taken from the harness as it would be, so a vendor that reads the file of another one is listed as well. The rights are sentences of the adapter (`HarnessAdapter.runs`), after the vendor's documentation; where that says nothing about a sandbox, the sentence says so.
- **It may not run as meant:** the settings switch hooks off, or a matcher fits none of the known tools. Both are warnings there.
- **Refused:** a secret, a package without an exact version, a line break or an invisible character in a command. The reason never repeats the value. There is no switch against this; whoever wants it edits the file.
- **Stopped:** a finding of level `error` about what would run (`EditPreview.stopped`). It is written only with `insist`: `--insist` in the CLI, a checkbox in the UI. `edit/apply` checks this again. The level is the one the repository gives the rule.
- **Nothing is started** to try it.

#### Transfer between vendors

`dz transfer <component> --to <vendor>` carries a skill, command, instruction, rule, agent, hook or MCP server of the repository over to another vendor (`transferPlan` in `packages/server`). It makes a patch of the operations above, so preview, confirmation and writing are the same.

- **Through the IR.** The adapter of the source names what only its vendor understands (`ownParts`), the one of the target where things belong (`instructionFile`, `write`).
- **Losses come first.** Fields, syntax such as `$ARGUMENTS`, the tool list and the model of an agent, files that are no text, a scope the target lacks: each is named with its reason before the diff. Names of tools and models are never translated by guess.
- **A counterpart** that `drift` pairs with the component gets the text and the description; its other fields stay. Without one a new component is made. A file that is there and is no counterpart is never replaced.
- **No needless copies.** A vendor that reads the file itself, or has the same already, is refused with that reason.
- **Another kind.** A command becomes a skill where a repository has no commands, and the output says that the model may start it by itself. A rule goes into the counterpart of its file. An instruction for path patterns is refused where the vendor can limit it only to a directory.
- **Files of a skill** are copied when they are text. In a counterpart they are not changed: those that differ are named.
- **The result is tried** on the harness as it would be: the plan says whether `drift` calls the two the same afterwards (`same`), and whether the target loads the file in a session started here.
- **Hooks and MCP servers** run code, so they go by the rules of "Creating": the preview says what will run, secrets and packages without an exact version are refused, security findings stop the change until the user insists. The adapter of the source says in the words of a `create` operation what it is (`asRun`), with what does not fit: fields such as `timeout`, headers other than a bearer token, a limit of the tools. No value that may be a secret gets into a reason.
  - An event gets its common name, and the target says when it has none for it. A matcher is carried over as it is; if it fits no tool of the target, that is a loss.
  - A server of the same name is replaced. A hook has no name, so one at the same point stays, and the output says that both run.
  - What the source does not run is refused, since the copy would run. A server in a file that is passed over for another one (`shadowed`) is still carried over.
  - A new file can keep a vendor from reading another, as `.mcp.json` does with `.github/mcp.json` in Copilot CLI. Components that go this way are named as losses.
- **In the UI** the Vendors screen has the button in the empty slot of a pair, and one for each direction between two that differ.

### Fixes of findings

A finding can carry fixes. A fix is a title, a patch and how much of it is decided:

| Kind         | Meaning                                                          | Example                                                 |
| ------------ | ---------------------------------------------------------------- | ------------------------------------------------------- |
| `mechanical` | Nothing is left to decide; `dz lint --fix` collects these        | A nested rule that is loaded at every start anyway      |
| `choice`     | The patch is complete, but whether it is right is up to the user | One of two copies of a rule, both loaded at every start |
| `input`      | The user types a value first                                     | A missing description                                   |

- The engine works fixes out from the harness and the finding (`fixer`). A fix is offered only if the adapter accepts its patch; otherwise there is the recommendation alone.
- Every fix goes through the preview and the confirmation described above. **Fix** in the Fix queue and on the component page opens it: the finding, the text to type if one is needed, the file diff, components and findings that come and go, tokens at session start, git warnings. `Ctrl+Enter` applies it, `Esc` closes; the focus never starts on **Apply**. A row without a fix has **Copy for agent**, the finding as a task for a coding agent, and in an IDE **Open file**. If a file changed meanwhile, nothing is written and the new preview has to be confirmed.
- After writing, the queue refreshes and the focus goes to the next row.
- A copy of a rule is offered for removal only if another one is in context wherever this one is: in the same directory or further up, loaded at every start or on the same paths, and not in a layer that others do not have. If another vendor reads the same file, it has to keep a copy too.
- A component that is never used is offered for removal from 20 imported sessions on (the finding itself appears from 5). Only skills, agents, commands and MCP servers, and not while another component refers to it or another vendor reads the same file, through a link too.
- An unresolved reference is offered for repair when exactly one name of a fitting kind is a typo away: one edit, two in names of ten letters and more, the same numbers in both. Names that have no such neighbour stay as they are.

### Component library

The tool connects to existing catalogs through the `RegistrySource` interface and does not maintain a registry of its own.

| Source                     | What it provides                    |
| -------------------------- | ----------------------------------- |
| MCP server registry        | Servers and their manifests         |
| Agent Skills catalogs      | Skills in the `SKILL.md` format     |
| Vendor plugin marketplaces | Bundles of agents, skills and hooks |
| Git URL                    | Any repository with components      |

Before installation a preview shows:

- which files will appear and in which layer;
- how many tokens will be added to the permanent context;
- which tools and permissions the component requests;
- which scripts and hooks it executes, with their full text;
- the license and the pinned version or commit.

Installed components are recorded in `.daedalyze/lock.json`. There is no auto-update.

### Blueprints

A blueprint is a template in IR terms that compiles to the files of the chosen vendor and comes with example scenarios.

| Blueprint              | Contents                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------- |
| Chain                  | An orchestrator skill and sequential steps                                         |
| Multi-agent processing | An orchestrator, parallel subagents, assembly of the result                        |
| Routing                | A classifier and a handoff to a specialized agent                                  |
| Executor and evaluator | A "do → check → refine" loop with a limit on iterations                            |
| Self-improving chain   | A chain, a dataset and a step that proposes instruction edits based on run results |
| Empty project          | A minimal harness skeleton                                                         |

The self-improving chain only proposes edits: a person applies them through the usual diff.

`dz init` makes the empty project, `dz init --blueprint <name>` the chain (`chain`) or the executor and evaluator (`evaluator`); the others are not built yet. Implementation: `initPlan` and `BLUEPRINTS` in `packages/server`.

- **For whom.** The vendors named with `--vendor`, else those with files of their own here. A repository that has none needs a name.
- **As few files as the vendors need.** Of several orders the one with the fewest files is taken, so `AGENTS.md` alone does for all three. Who reads the file of another vendor gets no copy, and a note says so.
- **A blueprint** is a skill that hands the work to agents, each with a context of its own. A skill and not a command, because Codex has no commands in a repository. What it creates are ordinary components: nothing of the tool runs with them.
- **Agents that must not change files** get only the tools that read (`readTools` of the adapter). Codex cannot limit one agent, so there only the text asks for it, and the output names that before the files.
- **Text or hook.** The output lists what only the texts ask for, such as the limit of three rounds: a model can leave it out. No blueprint brings a hook yet.
- **Scenarios** go to `.daedalyze/scenarios/<blueprint>/`, in the same preview: one case that takes the whole way, one question that must start none of the agents. They need nothing of the repository. They name `vendors` only when the repository has others too.
- **In the UI** it is **Workflow** under **+**, and a button on the screen of an empty repository. `init/plan` says what a vendor ensures, what it has no place for and what only the texts ask for; the files come after it, like any change. The client sends the name of the blueprint and the vendors, never the files: scenarios with contents of its own cannot be written over the protocol.
- **What is there stays.** A component with the same text counts as made, so a vendor can be added later; one with another text stops it. A scenario that was changed is kept.

### Hand-offs

Who hands work to whom: the first part of the workflow builder. No vendor has a place for the order of agents, so a hand-off is a step in the text of a skill, command or agent. The model carries it out or leaves it out.

- **The step.** `packages/engine/src/handoff.ts` keeps the steps in one section at the end of the text, `## Hand on the work`: a sentence on how to hand over, then a numbered list, one line for each agent (``1. Start the agent `planner`: write a plan.``). A step can be added, moved, changed and taken away; the numbers follow, and what somebody wrote below a step or after the list stays. With the last step the section goes, unless there are words of somebody else in it.
- **Found in other words too.** `handOffsIn` reads the texts of instructions, skills, commands and agents for a verb with an agent by its name ("use the reviewer subagent", `@agent-reviewer`, `subagent_type`). A mere mention or a "never start" is none. Such a link is shown with its words and the line, but it is not changed: `--remove` names the place to edit.
- **What holds it.** `HarnessAdapter.handsOn` says whether the vendor allows it, `yes`, `no` or `unknown`, and why. Claude Code: an agent needs `Agent` in its `tools`. Copilot CLI: `agent` in its `tools`, and the other agent must not be kept from the model. Codex: no list; an agent that starts an agent is `unknown`, because of a depth limit (`agents.max_depth`). A list of tools that lacks the tool gets it in the same change, and the output says what that opens. `no` without such a way out is refused. Not seen: `permissions.deny` of Claude Code for one agent.
- **For several vendors.** `handoff/plan` takes one component and goes along to its counterparts of the same kind and name. A vendor without the agent is named and left out. One file that two vendors read is changed once.
- **Refused:** an agent that would hand work back to one it gets work from, over however many agents.
- **In the UI**, on Structure: the tiles of the shelf **Add** (agent, skill, command, instruction, hook, MCP server) open the form of `dz new`; **Add to …** in the details of a vendor creates for that vendor. The details of a component have **Hand work to…**, **Change…** and **Take away…**. Those of a hook and an MCP server say what holds them: a hook is run by the vendor (`guaranteed`), the tools of a server are called when the model wants to (`up to the model`), and one that the settings switch off says why. The list next to the graph selects the same components, so all of it works with the keyboard. These links have a colour and long dashes of their own, dotted when the vendor may not allow it.
- **In the CLI** it is `dz handoff <component> <agent>`.

### Workflow builder

- The canvas is an editable view of the IR: nodes are agents, skills, commands, hooks and MCP servers; edges are delegation, tool access and triggers.
- Dragging a node from the palette or the library creates a component; connecting nodes changes entity fields (an agent's tool list, the right to delegate).
  - The palette is the shelf **Add** beside the graph, with a tile for each kind that `dz new` creates. While a tile is dragged, the vendors that can take it are outlined, and the one under the pointer is lit. Dropped, it opens the form of `dz new` for the vendor whose area or node is under it, and the new component stands where it was dropped. An instruction names its vendor by its path, so a drop chooses none.
  - A link is drawn from the arrow at the rim of a skill, command or agent of the repository to an agent, and opens the dialog of **Hand work to…** with that agent, or with the step that is there already. While it is drawn, only the nodes that can take it stay lit; at any other the reason is shown: another vendor, no file here, not an agent.
  - A component is deleted with **Delete…** in its details or on its page, with the Delete key, or by dropping its node on the bin, which shows at the bottom of the graph while such a node is dragged. The dialog sends the `remove` of `IRPatchOp`, as `dz edit --remove` does. It first says how often the sessions used the component, which texts still point to it (they stay as they are) and whether git can bring it back, and offers those of the same name for other vendors, unticked. A component outside the repository, of a plugin or of a vendor that is only read has the reason in place of the button.
  - All of this ends in the usual preview, and nothing is written before it. The keyboard has the same in the tiles and the details. Links to a hook or an MCP server are not drawn: what an agent may use there is set in its own fields.
- The result is harness files. The order of steps is carried out by the model from the text of the instructions; only hooks work deterministically. The UI shows this difference by edge type.
- The canvas layout is stored in `.daedalyze/layout.json` and does not affect the harness.
  - Only nodes that somebody moved are in it, a line for each, sorted by key: moving a node changes one line. The force layout places the others around them.
  - A node stays where it is dragged. The file is written on **Save layout** alone, so looking around changes nothing in the repository. **Let it float** in the details lets one node go, **Reset** all of them; saving without a place left deletes the file.
  - With the keyboard: the arrow buttons under "Place in the graph" in the details. An open group is an area around its members, so it has a place only while it is closed.
  - A component that the repository no longer has is left out at the next save. One from the home directory or another place outside the repository is never written: its place holds until the page is closed, and the screen says so.
  - A file that cannot be read, for example with marks of a merge, is named on the screen and not overwritten.
- A change on the canvas goes through the same path with a diff, lint and a budget delta.

## CLI and CI mode

The `daedalyze` CLI (alias `dz`) is the first interface of the product: everything the UI can do is available as a command with machine-readable output.

| Command                                                    | Purpose                                                                                                   | Model calls        |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------ |
| `daedalyze scan`                                           | Inventory of components by vendor and layer                                                               | no                 |
| `daedalyze lint`                                           | Static findings; `--deep` adds semantic rules                                                             | only with `--deep` |
| `daedalyze budget`                                         | Context composition and threshold checks; `--base <ref>` shows the delta                                  | no                 |
| `daedalyze graph`                                          | Graph export to JSON, DOT or Mermaid                                                                      | no                 |
| `daedalyze drift`                                          | Differences between vendors                                                                               | no                 |
| `daedalyze edit <component>`                               | Preview of a change; writes it after a confirmation or with `--confirm <id>`                              | no                 |
| `daedalyze init`                                           | Starts a harness: the smallest one, or with `--blueprint` agents with their scenarios                     | no                 |
| `daedalyze new <kind> <name>`                              | Creates a component for the vendors here, hooks and MCP servers too, through the same preview             | no                 |
| `daedalyze handoff <component> <agent>`                    | Adds, moves or takes away a step that hands work to an agent, through the same preview                    | no                 |
| `daedalyze transfer <component> --to <vendor>`             | Carries a component over to another vendor and names what is lost, through the same preview               | no                 |
| `daedalyze launch [vendor]`                                | Checks the harness, then starts the vendor's CLI in this terminal                                         | yes                |
| `daedalyze optimize`                                       | What to change so that sessions start with fewer tokens; `--apply` writes it after a confirmation         | no                 |
| `daedalyze report`                                         | `lint`, `budget` and `drift` against the base branch: a pull request report                               | no                 |
| `daedalyze trace import`, `list`, `show`, `export`         | Import and viewing of sessions                                                                            | no                 |
| `daedalyze live`                                           | A running session: tools, skills, agents, hooks and tokens as it works                                    | no                 |
| `daedalyze coverage`                                       | Coverage from logs; `--source runs` takes it from scenario runs                                           | no                 |
| `daedalyze overview <paths...>`                            | Several repositories in one table, and components of the same name that differ                            | no                 |
| `daedalyze trends`                                         | Past sessions by week, and before and after a commit that changed the harness                             | no                 |
| `daedalyze usage export`, `merge`                          | Counts of use of a team, passed on as files                                                               | no                 |
| `daedalyze policy update`                                  | Copies the config that `extends` names, after a preview                                                   | no                 |
| `daedalyze dataset mine`, `generate`, `import`, `validate` | Work with datasets                                                                                        | only `generate`    |
| `daedalyze dataset grade`                                  | Grades an imported session with a scenario's graders, without an agent run                                | no                 |
| `daedalyze dataset accept`                                 | Moves accepted `mine` proposals into the dataset                                                          | no                 |
| `daedalyze run`                                            | Scenario runs; `--runs`, `--vendor`, `--model` (several are compared), `--ablate`, `--base`, `--max-cost` | yes                |
| `daedalyze prove`                                          | Whether a component helps: cases with it and without it, and a verdict                                    | yes                |
| `daedalyze runs`, `runs compare`                           | Batches; repeatability of scores between two batches                                                      | no                 |
| `daedalyze doctor`                                         | Whether the machine and the repository are ready, with advice                                             | no                 |
| `daedalyze snapshot`, `doctor --against`                   | What this machine loads, as a file; this machine compared with such a file                                | no                 |
| `daedalyze serve`, `daedalyze ui`                          | Local server; UI in the browser                                                                           | no                 |

### Without arguments

`dz` alone in a terminal is the start screen: the logo, components and tokens at session start of the main agent per vendor, the first three statements of "What matters now" and one command to go on with (`trace import` without sessions, `budget` when nothing is wrong, else `ui`). Without a harness it says what was looked for and how to start.

- It only reads: no import, no network, no model; it does not create the stores. It cannot see what was dismissed in the browser.
- The exit code is 0 whatever the findings: it is an overview, not a check. A broken config gives 3.
- Into a file or a pipe `dz` prints the help to stderr and exits with 3, as before. `dz --help` has no logo.
- Colours and the bar of token shares need a terminal with 256 colours and no `NO_COLOR`; every fact is also there in words. The logo is large from 73 columns on, compact below and left out when it does not fit. Control characters in names of the repository are removed.

### Doctor

`dz doctor` says, a line for each check, whether this machine and this repository are ready, and what to do where they are not. A line is `ok`, a `warning` (a part of the tool cannot be used yet) or a `problem` (something is broken).

| Check                                      | Problem                                                 | Warning                                                                             |
| ------------------------------------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `node`: Node.js                            | older than the CLI needs                                |                                                                                     |
| `config`: `.daedalyze/config.yaml`         | unreadable, or an error in any section                  |                                                                                     |
| `harness`: what is in the repository       | cannot be read                                          | none found; a likely directory without an entry in `sources`                        |
| `store`: sessions, runs, names             | damaged, no access, or runs or names of a newer version | the session store is of another version                                             |
| `logs`: session logs                       |                                                         | none; new, changed or read by an older version; unreadable                          |
| `cli`: vendor CLIs that answer model calls |                                                         | not on `PATH`; on Windows also when there is only a script, which cannot be started |
| `docker`, `image`: the sandbox             |                                                         | not installed, not running, silent for 10 seconds; image not built yet              |
| `credentials`: by vendor of the harness    |                                                         | none of the variables is set                                                        |

- What only `dz run` or a model call needs is never a problem. The exit code is 1 with a problem and 0 with warnings alone.
- It changes nothing: stores are opened read-only where they are, without a migration, the move from a former location or new files. Nothing is imported or built, no network is used, and vendor CLIs are looked up, never started.
- Of a key it says that it is set, not its value and not that it works: only a paid call would show that.
- A broken config hides nothing but what it describes: the other checks are still made.
- `--format json` gives `repository`, `problems`, `warnings` and `checks` with `id`, `status`, `text`, `advice` and, where there is one, `vendor`.
- On a Node.js that is too old no command starts, `doctor` included: each prints what is needed and exits with 3.

### Two machines

"The agent follows the rule for me, but not for you." `dz snapshot` writes what a machine loads in a repository, `dz doctor --against <file>` compares another machine with it (`packages/engine/src/snapshot.ts`, `packages/cli/src/snapshot.ts`).

- **The file.** Format `daedalyze-snapshot`, version 2. For each component: id, load mode, size, digests, why it is not loaded, what overrides it. Also the versions of Daedalyze and the vendor CLIs, the operating system, the launch directory, the commit and the harness files that are not as committed. A rule inside an instruction is part of the instruction. A file of a newer version is refused; one of version 1 is read, without the defaults below.
- **Defaults of a session.** For each vendor whose adapter has `sessionDefaults`: the model and the permission mode in force (Codex: also the sandbox and the approval policy), each with its layer, and the permission rules that count, each with its effect, its layer and a digest. A value is in the file only when it is a plain word, such as `opus`; an address or an ARN may name an account, so there only the digest is. Rules are compared by effect and digest, whatever layer they are in, and only their number, effects and layers are told. An adapter says `partial` when there may be more rules in a file it does not read.
- **What is not in it.** No texts, no other values of settings, no environment variables, no absolute paths. The names of personal components are in it, since they are what one looks for. The command shows them before it writes; `--hide-personal` puts numbers there and leaves out the values of the layers `user` and `local`; their digests stay, so a difference is still seen. A digest does not give a text back, but whoever has the same text can recognize it, and a short one such as the name of a model can be guessed.
- **Two digests.** One of the text, one of the settings with the frontmatter, so that the output can say which differs. Line endings and the order of keys do not count, and the repository and the home directory are written as `.` and `~`. Of environment variables and headers only the names count; what looks like a secret is left out of the digest.
- **Vendor versions.** That of the newest imported session, with its day, else "unknown". No vendor CLI is started. An unknown version is a note, not a difference.
- **Order.** Another commit; harness files not as committed; components overridden on one side only; the model, the permission mode and the permission rules; versions; components that one side lacks; components that differ. A personal component that overrides another is named there and not a second time. What is on one side only and not loaded there is counted in a note.
- **Matching.** By id. Hooks are matched by what they do first, since their id is their place in the file; components with a hidden name by their digests.
- **The user layer** is read only with `--user`. When one side was made without it, only the layers of the repository are compared, and a note says so.
- **The launch directory** is that of the file. With another `--launch` the command stops: what loads would differ for that reason alone.
- A difference is stated as a fact, not as the cause of what an agent did. What a session is given by an option, a variable or a dialog is in no file.
- The exit code is 1 with differences and 0 without. `--format json` gives `repository`, `against`, `differences` with a `text` each, and `notes`.

### Several repositories

`dz overview <paths...>` shows a line for each repository and the components of the same kind and name whose content differs (`packages/engine/src/overview.ts`, `packages/cli/src/overview.ts`).

- **Input.** Local directories; nothing is cloned and no network is used. The same directory twice counts once. `dir/*` that the shell did not expand stands for the directories in `dir` without hidden ones.
- **A line.** The vendors with files of their own, tokens at start of the main agent, and the findings of `lint` by level. Budgets that are crossed are listed below, those of agents too. Each repository is judged by its own config, so the numbers are those of the single commands there.
- **Which components.** Instructions, documents, skills, agents, commands, MCP servers and plugins that are in the repository for everyone and are loaded. Left out are files each repository writes for itself (`CLAUDE.md`, `AGENTS.md`, `README.md`, `copilot-instructions.md`, `.cursorrules`), hooks, whose name is their place in a file, rules, which have no name, and permissions.
- **Content.** Digests of the text, of the files next to a `SKILL.md`, and of the settings, as in a snapshot: line endings and secrets make no difference. No digest is in the output.
- **Comparing.** Copies for the same vendor are compared. Two repositories without a common vendor are compared by the text alone, since settings have the format of the vendor. Copies that differ inside one repository are the matter of `drift`, and one more copy on a side is no difference.
- **Words.** The same name is no proof of the same origin, so the output says "different", never "outdated". Copies that are the same share a letter, the most frequent first.
- **Failures.** A repository that cannot be read has `error` instead of its values and does not stop the others; the exit code is 2. Findings leave it at 0: `lint` and `report` are the gates.

### Launch

`dz launch [vendor]` brings the harness to work: checks first, then the CLI of the vendor in the same terminal. Without a vendor it is the only one with files of its own here.

- **Checks.** Errors of `lint`, `fail` thresholds of `budget`, and whether the CLI is on `PATH`. One of them stops the start, with the reason; `--force` starts anyway, `--check` stops after them (exit code 1, `--format json` with `vendor`, `ready` and `checks`). Findings about the files of another vendor do not count: they are not part of the session. A missing CLI cannot be forced.
- **The start.** The CLI the user has, in the launch directory, with its own login and questions. Nothing is added to its context and no permission is widened. Arguments after `--` are passed on, and its exit code is given back (128 and the number of the signal when a signal ended it). The name of the command is `cli.command` of the adapter.
- **Without a shell.** The program is looked for on `PATH`, relative entries left out, and started by its full path, so a file of the repository is never taken for it. On Windows npm and pnpm install a `.cmd`, which only a shell can start, and a shell would read the arguments a second time. The tool takes from it the program it names and starts that; a script of another form is refused.
- **No runtime of our own.** The session is the vendor's; the tool only watches its log, with `--live`, as Live always does. The server of `--live` ends with the CLI. The page gets the moment of the start (`#/live/new?since=<ms>`), because the session may be there before the page is.
- **No sandbox.** Hooks and MCP servers of the repository run, as they would without the tool. It is the one command that lets them run outside the sandbox. It says so, lists the hooks, the MCP servers and what else the vendor runs by these files (`otherRuns` of the adapter: `statusLine`, `apiKeyHelper` and the like, hooks and servers in the header of a component), and asks. The answer holds for one vendor in one repository and for exactly these commands (`packages/cli/src/consent.ts`): each is kept as a digest of its configuration, values of variables included, and digests of the files of the repository its command names, in `launched.json` in the user data directory. Something new or changed is named and asked about; what is gone is not. Not followed: what a script loads itself, package scripts (`npm run x`), and packages from a registry. The user's own hooks and servers are left out: they come with every session. `--yes` answers for one start and is not kept. Runs of scenarios stay in the sandbox.

### Trial sessions

`dz launch --patch <file>` and `--without <component>` start a session with a changed harness that is not written (`packages/cli/src/trial.ts`).

- **Where.** A git worktree of the last commit, detached, in `trials/` of the user data directory: not a temporary directory, since work may stay in it. The change is made there by the adapters, with the preview of `dz edit` on stderr. The working copy is only read; git keeps an entry for the worktree.
- **What is missing** is named first: changes not committed, files not in git, files git ignores, and which of them are parts of the harness of this vendor. Nothing is copied over.
- **Checks and consent** are those of `dz launch`, on the changed harness. What the user agreed to in the repository holds in the trial, and what the change adds is asked about. An answer given for a trial is not kept: its harness is not that of the repository. A trial is no sandbox either.
- **At the end** the tool lists what the session changed, apart from the change of the trial: edited, new and deleted files, files git ignores, and the number of commits. The exit code stays that of the CLI. The change itself goes into the repository by `dz edit`, and the command for it is shown.
- **Deleting.** A trial that never started leaves nothing. After a session a worktree without any work is removed when the user says so; one with work is not even asked about, the command to remove it is shown.
- It needs git and a commit. It does not go with `--check`, nor with a patch from standard input, which belongs to the CLI. Hooks of the repository do not run when the worktree is made; filters of the user's git configuration (LFS) do, as in any checkout.

### Output in a terminal

`scan`, `lint`, `budget`, `drift` and `coverage` over sessions have a second layout for a person at a terminal: headings, aligned tables, colours by component kind and by level, bars of token shares. It shows the same facts. A file or a pipe gets the plain text, and `--format json` or `sarif` is the same everywhere; scripts must not depend on the terminal layout. Exit codes do not depend on the output. `file:line` is never wrapped, so that terminals can link it. `dz ui` shows the compact logo and the address.

### Exit codes

| Code | Meaning                                                                               |
| ---- | ------------------------------------------------------------------------------------- |
| 0    | No findings above the threshold, budgets and scenarios passed                         |
| 1    | There are `error` findings, a budget is exceeded or a scenario is below its threshold |
| 2    | Partial result: the cost cap was hit or the run was interrupted                       |
| 3    | Configuration or environment error                                                    |

### Comparing models

- `daedalyze run --model <id> --model <id>` runs every scenario on every model with one harness, one set of fixtures and one
  judge. The runs of the models follow each other scenario by scenario, so that a batch interrupted by a limit keeps its pairs.
  For `max_cost_usd` each model is a separate scenario. `--base` and `--ablate` are other comparisons and take one model.
- `--model` wins over the `model` of a scenario; the plan and the JSON (`replacedModels`) name those it replaced. A model belongs
  to one vendor: with several in the plan the command asks for `--vendor`.
- The plan says how many times the runs of the first model it takes, and how many times the cost. The cost is known when each
  scenario has past runs on each model. The estimate takes past runs of the scenario on the same model, else on any other, and
  says for how many runs it did.
- An agent whose file names a model may be started on it whatever the run asks for. The plan lists such agents.
- The report (`compareModels` in `packages/runner`, `models` in the JSON) measures every model by the first one. Score, cost, tokens
  and time are means over the scenarios with a score on every model, each with the same weight; the cost of the judge is not in
  them, and what the vendor does not report is a dash. It gives the name the vendor used in the runs where that is another one.
  Runs that ended in an error count for nothing and are counted apart: a model name that does not exist is no bad model.
- The verdict is the one of ablation, with the first model on the side of the component.
- A rule is "followed less often" when a smaller share of its checks passed than on the first model, in scenarios that ran on
  both, in runs where the rule was loaded and the check applied. Rules without such an answer on both sides are only counted.
- A run in the store has the model it was asked for (`model`, version 5). A run of an older version, or on the vendor's default
  model, has none. `runs compare` treats two models as two scenarios. `rules` and `coverage --source runs` count the runs on every model.

### CI

- **Cheap loop, on every pull request.** `daedalyze report --base <ref>`: `lint`, `budget --base` and `drift` in one go. No model calls, takes seconds. The output is Markdown for a comment, or JSON; `--sarif` also writes the findings of the head. Findings are compared with the base: by default only new findings at the `--fail-on` level fail the check (with `--fail-scope all`, all findings at that level do), and so does a crossed budget threshold. The rules, exceptions and policy of the base count ([Team policy](#team-policy)).
- **Expensive loop, by label.** `daedalyze run --base <ref>` runs the scenarios on the version after the change and on the one before it, one arm per vendor (`base:<vendor>`), each run right after its counterpart. It starts only with `--max-cost` and a pinned model, so that a model change does not look like a harness regression; a model name without a version is refused, and with `--yes` so is a vendor that reports no cost. The earlier version is the present working copy with every change since the ref undone, code included: files are compared by their git hashes, read with `ls-tree` and `cat-file`, so no filter or hook of the repository runs, and what is the same stays identical (links, large and ignored files). Its runs are bound and graded against its own harness. Scenarios, fixtures and mocks are the present ones on both sides.
- `daedalyze report --scenarios <file>` puts the JSON of such a run into the report: both scores of each scenario, what got worse first, the expectations met in fewer runs than before, whether the difference is more than chance, cost and model. Lower scores are a warning, not a failure: a few runs do not prove a regression. Scenarios that were asked for and did not start fail the check. Error texts of runs are not shown, only their number.
- `daedalyze report --usage <file>` says of each removed or edited component in how many sessions of the team it was used. It is a column of the comment, not a finding: a component that is used may still go.
- The Action runs them when the label named in `run-label` is set, on the event `pull_request` only, never on `pull_request_target` and never for a fork. A push starts nothing; the comment keeps the earlier scores and says that they are from an earlier run. If some were lower, the warning stays at the top.
- **GitHub Action** (`action/`). A thin wrapper over `daedalyze report`: it fetches the base commit into a shallow checkout, publishes SARIF to code scanning and posts one pull request comment that is updated on every push: the budget delta by agent, the components that were added, removed or edited (also those that no session loads at start), new and fixed findings with their recommendations, exceeded budgets, vendor drift. Names of fields that changed are shown, never their values. What was there before the change is folded. The report is also written to the job summary. When code scanning does not take the findings, the action marks their lines with annotations. When the analysis fails, the comment says so instead of keeping the report of an earlier push. For a pull request from a fork the token is read-only: the comment is skipped with a warning. Coverage is not shown in CI: session logs exist only on developers' machines.
- All commands support `--format json`. The output schema is versioned; new fields are added without renaming old ones.

## IDE shells and UI

The UI is one React bundle that is embedded in every shell unchanged; the shell is responsible only for starting the server, the transport and the native IDE features.

### Shells

| Shell     | UI embedding                        | Native features                                                                                                                                                | Publishing                                                                                  |
| --------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| VS Code   | Webview, exchange via `postMessage` | Findings in the Problems panel, CodeLens above component files (tokens, number of calls), a component tree in the side bar, the built-in diff editor for edits | VS Code Marketplace and OpenVSX; the second channel covers Cursor, Windsurf and other forks |
| JetBrains | Tool window on JCEF                 | Inspections from lint, go to file, built-in diff                                                                                                               | JetBrains Marketplace                                                                       |
| Browser   | `daedalyze ui` opens localhost      | None                                                                                                                                                           | Included in the CLI                                                                         |

The JetBrains shell does not require Node to be installed: the engine is the same bundle as in the VS Code extension; if there is no suitable Node, the plugin, with the user's consent, downloads a pinned version from nodejs.org and verifies its SHA-256.

### Screens

| Screen    | Contents                                                                                                                                                  |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Context   | The main screen ("Loadout"): context rows of the selected agent with size and usage, budget and dead weight tiles, thresholds                             |
| Component | The component card: verdict, where it is loaded, usage by session, related findings, source file                                                          |
| Sessions  | The list of sessions with outcome, context peak and a growth sparkline                                                                                    |
| Session   | The session workbench: summary, context chart, lanes by agent and tool, event panel                                                                       |
| Vendors   | Comparison of the vendors of one repository; an explanation when there is only one vendor                                                                 |
| Structure | The harness graph, collapsed into groups (vendor → kind → folders) that can be expanded; a panel for the selected node; a tree of groups and a table view |
| Usage map | Agents → components → sessions; components in the same groups; links and rows on a heat scale (tokens or uses); a table                                   |
| Trends    | Weeks of past sessions as small charts or a table, commits that changed the harness, the sessions before and after one of them                            |
| First run | One fact about the repository, one button to import sessions, what stands out once they are in                                                            |
| Tests     | Scenarios and their score by vendor, the coverage matrix, the dataset gap, ablation, batches, commands to run                                             |
| Rules     | The list of rules with statuses, facts from runs and advice; a filter by status and vendor; check files                                                   |
| Library   | Search across registries, installation preview                                                                                                            |
| Editor    | Entity forms, the workflow canvas, blueprints                                                                                                             |

The screens are in four groups. The top bar shows the groups, a row under it the screens of the current group; a narrow window has all of them in one menu. The component and the session page have no entry of their own.

| Group     | Screens                       | Notes                                                                                                            |
| --------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Context   | Context                       | The number is what the Fix queue has to fix, without notes                                                       |
| Structure | Structure, Usage map, Vendors | Vendors only where there are two, or while it is open                                                            |
| Sessions  | Sessions, Live, Trends        | The number of imported sessions; a dot while a session runs, of another shape and colour while one waits for you |
| Tests     | Tests, Rules                  |                                                                                                                  |

A screen has one name: in the menu, in its heading and in the title of the window. `Alt+1`…`Alt+9` follow the order of the menu. While a dialog is open the keys of the page do nothing.

The address of a screen holds its filters and view (`?…` after the path, `packages/ui/src/location.ts`); what goes to another screen is a link, not a button. **Skip to content** is the first stop of the keyboard.

### First steps and help

- **No harness.** When no adapter recognises the repository, the UI says where it looked and gives a small instruction file to copy, instead of screens full of zeros.
- **Getting started.** After the first import, one line on Context names the next step: a token limit, the Fix queue, the vendors. A step is judged by the data, not by a click. The line can be hidden and comes back from the help menu. There is no tour in popups.
- **Automatic import.** Off until the user agrees, in the settings menu or by the box shown after the first import. The page then imports the new session logs of this repository once when it opens, in the background. The browser keeps the choice, and `dz ui` gives every repository an address of its own, so it holds for one repository. It speaks up only when sessions came in or the import failed as a whole; logs that cannot be read are listed after an import by hand. The IDE shells do the same when a folder or project opens. They keep the choice in the private state of the workspace and not in a setting, since a repository could bring settings along and so agree for the user.
- **Terms.** The words of the tool (dead weight, drift, origin and others) are explained where they stand: a dotted underline opens the text by click, touch or keyboard. All texts are in one file, `packages/ui/src/glossary.ts`, and the help menu (`?`) lists them.
- **User layer.** It is read only once the user asks for it. While it is not, the numbers say that they leave it out, and a component of a personal kind that was used but is not in the config is a note, not a warning. In the browser a button counts it in until the server stops; in an IDE it is a setting.
- **IDEs.** VS Code has a walkthrough ("Get Started with Daedalyze") and, in the empty Components view, what to do without a folder, a harness or Node.js. The JetBrains plugin introduces itself once per installation, in the first project with a harness.

### What matters now

One to five statements about the whole harness on the Context screen, below the name and the size of the chosen agent, in plain words, each with one place to go. Three are shown at first. They summarise the Fix queue; they are not a second one. The ranking is a pure function (`highlights`, `@daedalyze/server/highlights`) that the UI and the CLI share. At most one statement per topic, in this order:

1. no session is imported: import (only if an adapter can);
2. findings of level `error`;
3. components never used that cost tokens at every start, of the vendor where they cost most: tokens and sessions of two vendors do not add up. A size that is not known is said to be unknown;
4. contexts over the warning threshold of their token budget;
5. rules broken in test runs;
6. hooks that block at least half of their runs;
7. the last session, from 3 denied or 5 failed calls or one compaction on;
8. other warnings: used but not in the config, broken references;
9. drift between vendors;
10. a directory that looks like a harness of the user's own but is not in the config (`info`): the button opens its fix;
11. components never used that cost nothing at start.

Statements of level `error` and `warn` come before the informative ones; the import stays first. Two more cases: a repository without a harness has only the statement that says so, and components used in sessions that may come from the user layer are one informative statement while that layer is not read.

Other `info` findings stay in the queue, folded under Notes and not counted as something to fix. When nothing is left, one line says what was checked. A dismissed finding is not part of any statement. Dismissals are kept without the counts in the message, so that an import does not bring them back.

The block stands above the header of the agent and replaces the short copy of the Fix queue that narrow windows had. Each statement is a list item with its level in words and one button, described by the statement. A button that leads to the queue sets its filter to All and focuses the first row the statement is about. The budget of the agent on screen leads to its row, not to the same page. A session list that could not be read is not taken for an empty one.

### Names of sessions

A session is shown by its own name, else by the automatic one (`summary.name`, "Local server protocol"), in Sessions, on the session page, in the palette, on the Context shelves and among the sessions to replay in Live. Vendor, start, branch and model stay next to it as a second line or in the columns; without totals from the server they are the name.

- A running session in Live has its own name, else the title of the vendor, else vendor and id. The title of the vendor may retell the prompt, so it is shown only there.
- **Rename** and **Pin** are buttons on the session page and in Live. On a row of Sessions, `F2` renames and `P` pins, the latter while single-key shortcuts are on; after a pin the focus goes along with the row. An empty name gives the automatic one back.
- Pinned sessions come first in Sessions and in the palette. Newer and Older on the session page follow the time, or the sort chosen in the list, and leave pins out.
- `dz trace list` shows the same names, in a terminal with the pinned sessions first. In a pipe and as JSON the newest stays first, since scripts may rely on it; pinned ones are marked.
- The time next to a session in lists is the active time, as in its name; the session page shows both.

### UI requirements

- Four themes. The default is `ide` in an IDE extension ("Follow editor"; in the browser, "Follow system") and `daedalyze` in the web interface. `ide`: a calm look with gray surfaces, a blue accent, rounded corners, the IDE font and normal case; colors come from the IDE theme variables, and without them from a light or dark palette that follows the OS scheme. `light` and `dark`: the same look with a fixed palette. `daedalyze`: the brand theme with graphite, a red accent and narrow headings. Described in `docs/design/calm.md` and `docs/design/daedalyze.md`. The theme is chosen in the settings menu of the header and in the command palette; in VS Code, with the `daedalyze.theme` setting (default `ide`). Finding levels differ from the accent by hue, icon and word, not only by color; text contrast is at least WCAG AA.
- Every finding, node and event leads to its source file and line.
- Every number shows its origin: `observed`, `computed`, or an approximate estimate.
- Long lists and traces are virtualized; a session of tens of thousands of events opens without delay.
- All actions are available from the keyboard: the `Ctrl+K` command palette leads to any screen, component and session; in the Fix queue in the header, `J`/`K` move through the items, `O` opens the file, `C` or `Enter` opens the component card, `F` opens the preview of its fix, `D` dismisses the finding, `U` undoes the dismissal. The graph has a tree of groups and a table view for screen readers.
- Empty states suggest the next step: no traces means offer an import, no scenarios means offer `dataset mine`.
- Expensive actions (a run, generation) show a cost estimate and require confirmation.
  Scenarios start from the Tests screen, after a plan with the estimate and a cost limit; see "Runs from the UI".
  Rule checks, ablation and comparisons are shown there and started from the CLI.

### Runs from the UI

`runs/plan` → `runs/start` with the `id` of that plan → `runs/state` until the end. As with `edit/preview` and `edit/apply`, only what was
on screen can be started: other scenarios, texts, limits or an estimate that changed make another id, and the call answers `Stale`.

- **The same runner as `daedalyze run`** (`runBatch` in `packages/server/src/scenario-runs.ts`): the same plan, sandbox, judge, limits and store.
  The cost limit is required. Runs go one after the other, so a limit is not passed by runs already in progress.
- **Keys** come from the environment of the server. The plan names a missing variable; no method takes, returns or stores a value.
- **Commands that check the results** (`script` graders) are in the plan, and the files they bring are part of its `id`. Before the first run, in the phase
  `checking`, they are tried without the agent; a broken one ends the batch before anything is paid for. The batch shows the last lines
  that such a command wrote; they are in the memory of the server only.
- **The server owns the batch**, not the page: a page that was reloaded or lost its connection asks `runs/state` and finds it. The page
  polls while a batch runs, so that no progress depends on a notification.
- **One batch at a time per repository**, across servers: a lock next to `runs.sqlite`, which the system frees when the process ends,
  however it ends. `daedalyze run` does not take it.
- **A stop** ends the containers, waits for them, and keeps what ended. So does the end of the server; the IDE shells give it five seconds for that.

### Local server protocol

Implementation: the `packages/server` package, the `daedalyze serve` command. The protocol types are in `@daedalyze/server/protocol`. The UI imports only this module, and the module itself imports only types from the engine.

| Transport | Start                          | For whom                | Notifications and cancellation                                      |
| --------- | ------------------------------ | ----------------------- | ------------------------------------------------------------------- |
| stdio     | `daedalyze serve --stdio`      | IDE shells              | Yes; LSP framing (`Content-Length`), `$/cancelRequest`              |
| WebSocket | `daedalyze serve`, `GET /ws`   | Browser, `daedalyze ui` | Yes; JSON-RPC in text frames, `$/cancelRequest`                     |
| HTTP      | `daedalyze serve`, `POST /rpc` | Scripts, debugging      | No; a request, a batch of up to 50 requests or a notification (204) |

Methods. New methods and optional fields do not change `protocolVersion`; renaming and removal do.

| Method                 | Parameters                                                                                                                                                                     | Result and screen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize`           | —                                                                                                                                                                              | Versions of the protocol, server and IR; root, layers, vendors and their files; the token counting method; `creates`: the vendors `create/plan` works for; `blueprints`: the workflows of `init/plan`; `watch`: whether the harness files are watched; `sourceRoots`: the directories the custom sources describe, for the watchers of the IDE shells                                                                                                                                                                                                                                                                                                                                                                                                     |
| `workspace/reload`     | —                                                                                                                                                                              | The same; drops the caches after a config change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `workspace/layers`     | `user` (boolean)                                                                                                                                                               | The same as `initialize`; from now on the user layer is read, or no longer, until the server stops. The IDE shells use their setting instead                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `workspace/ir`         | `rules?`                                                                                                                                                                       | The IR with node tokens, without rules by default                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `workspace/overview`   | —                                                                                                                                                                              | Components, contexts, top findings, a summary of coverage and drift                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `findings/list`        | —                                                                                                                                                                              | Lint, budget, trace and drift findings in one form, with file and line, for trace findings example sessions with the index of the event (`eventIndex`), and `impact`, the price in tokens (per session or one-time) used for the order in the Fix queue, and `fixes`, the patches for `edit/preview` that the adapter accepts — Problems panel, Fix queue                                                                                                                                                                                                                                                                                                                                                                                                 |
| `context/list`         | —                                                                                                                                                                              | The total for every agent of every vendor, the configured threshold and `deadWeight`: rows at start that were never used in the vendor's imported sessions (absent if there are no sessions) — "Context", agent switcher                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `context/get`          | `vendor`, `agent?`                                                                                                                                                             | The full budget report of one agent: rows, load reasons, thresholds; rows have `usage` from coverage, the result has `sessions`, the number of the vendor's sessions — "Context"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `coverage/get`         | `minSessions?`                                                                                                                                                                 | The coverage report, as in `daedalyze coverage --format json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `drift/get`            | —                                                                                                                                                                              | The drift report, as in `daedalyze drift --format json` — "Vendors"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `component/get`        | `nodeId`                                                                                                                                                                       | The component page: the node with tokens, where it is loaded at start and what it costs, the body, usage by agent and session (up to 50, newest first), findings, the twin at another vendor, who includes it; `-32002` for an unknown id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `usage/map`            | `vendor?`                                                                                                                                                                      | Who used what: agents, components and links from the events of all sessions, plus "loaded at start" links (`atStart`) from the context reports; all components except rules, even without links, with their usage (as in `component/get`, the 20 newest sessions). The "Usage map" screen                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `structure/get`        | `vendor?`                                                                                                                                                                      | The harness graph: agents with their context at start, the other components (without rules; a file has its number of rules) and links. Agent links come from the vendor's context model: `loads` (in the context at start), `canInvoke` (a skill or command in the list to choose from), `canDelegate` (a subagent); with the part (`full`, `metadata`, `name`), tokens, source and number of uses from the logs. The other links are IR edges (`contains`, `references`, ...). From the logs: the number of sessions of an agent, agents without a config (`ghost`), `used` links for pairs that have uses but are not in the config. The "Structure" screen and its table; on the "Usage map": files, sizes, tokens at start and plugins for the groups |
| `structure/layout`     | `nodes`: a key of the graph with `{x, y}`, or `null` to let it go                                                                                                              | Writes the moves into `.daedalyze/layout.json`; returns the whole `layout` and `skipped`, the keys that are not of this repository. `structure/get` has the saved places as `layout`, or `layoutProblem`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `trends/get`           | `vendor?`, `weeks?` (1 to 52, 12 by default)                                                                                                                                   | Per vendor the values of each week and the commits that changed its harness, with the sessions to compare on each side — "Trends"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `trends/compare`       | `vendor`, `commit` (id only)                                                                                                                                                   | The sessions before and after a commit: values, models, versions, what else changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sessions/list`        | `vendor?`, `outcome?` (`all`, `issues`, `compacted`), `sort?` (`newest`, `peak`), `pinnedFirst?`, `from?`, `to?` (ISO 8601, by session start), `limit?` (up to 500), `offset?` | Sessions of the repository, newest first (with `pinnedFirst` the pinned ones before the others), with `label` (own name and pin) and `summary`: duration, counters, context peak, models, branch, most frequent skill, a sparkline of the main agent's context (up to 24 points, `null` means unknown) — "Sessions"                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sessions/get`         | `vendor`, `sessionId`                                                                                                                                                          | The agent tree with token spend and config nodes, context growth points (`null` after a compaction without a resulting size), event counters, unknown components — session page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `sessions/label`       | `vendor`, `sessionId`, `name?` (up to 200 characters; `null` or blank: back to the automatic name), `pinned?`                                                                  | Names or pins a session of the repository, imported or running; a field left out stays as it is. Answers with the label as it is then                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `sessions/events`      | session, `offset?`, `limit?` (up to 5000), `agentPath?`, `types?`, `text?` (every word must occur in the type, names, paths, command, message, figures or linked components)   | A page of events in time order, with their binding to the config — event list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `sessions/marks`       | session, `limit?` (up to 20000)                                                                                                                                                | Compact marks of all events of the session (index, time from the start, agent, type, node, tokens, status) — agent lanes on the session page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `sessions/hints`       | `vendor`, `sessionId`                                                                                                                                                          | The hints of an imported session, in the order in which they came up. Apart from `sessions/get`, so that a wrong threshold in the config does not hide the session — session page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `trace/import`         | `vendor?`                                                                                                                                                                      | Log import; `trace/progress` notifications                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `live/list`            | `{ cursor?, waitMs? }`                                                                                                                                                         | Running sessions of the repository, newest first, the vendors whose sessions can be watched, and a `cursor`. With `cursor` and `waitMs` the answer waits until the list differs from the one the cursor names                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `live/crews`           | —                                                                                                                                                                              | What each running session has called so far, for the map: its calls, how many components the main agent has called (tools, MCP servers, skills, commands, subagents), and at most 16 of them with their calls: first those with an open call (`state`: `open`, or `held` while the call waits for the user), then those called most. No texts                                                                                                                                                                                                                                                                                                                                                                                                             |
| `live/limits`          | `vendor`                                                                                                                                                                       | Per model the median context before an automatic compaction in the imported sessions, and how many compactions it comes from                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `live/events`          | `vendor`, `sessionId`, `cursor?`, `waitMs?` (up to 25,000), `texts?`, `past?`                                                                                                  | Events of a running session after `cursor`, bound to the config; without `cursor`, from the start. With `waitMs` the answer waits for news: events, a change of status or the end of the session. `reset`: forget the earlier events; `more`: ask again at once. `texts`: also the text of calls; cursors with and without it differ. `past`: also give a session that has ended, from the log or, without one, from the import; it has `running: false`                                                                                                                                                                                                                                                                                                  |
| `tests/get`            | `batches?` (up to 1000)                                                                                                                                                        | Scenarios with graders, dataset file errors, batches, coverage as in `coverage --source runs`, the arms of the newest batch with ablation, CLI commands — "Tests"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `rules/get`            | `batches?`, `threshold?` (0–1)                                                                                                                                                 | Rule statuses as in `daedalyze rules --format json`, check files, their errors, the `rules suggest` and `run --ablate` commands — "Rules"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `create/plan`          | `kind` (`skill`, `agent`, `command`, `instruction`), `name`, `fields?`, `text?`, `vendors?`, `local?`                                                                          | For whom the component is created: a patch for `edit/preview` with `vendors` and `notes`, or the refusals and the vendors that would take it. Writes nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `workspace/used`       | —                                                                                                                                                                              | Vendors with sessions of this repository that are no part of its harness (`vendor`, `sessions`), and the `files` of others they read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `describe/directories` | —                                                                                                                                                                              | Directories that look like parts of a harness of one's own and that no source reads (`likely`), and the others at the top (`others`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `describe/plan`        | `dirs`                                                                                                                                                                         | What is in these directories: `rows` of patterns with their kind, the `choices` for it and the number of files, and what is left out (`leftOut`); or `refused`. The operation `describe` of `edit/preview` takes corrections by row in `kinds`. Writes nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `transfer/plan`        | `id`, `to`, `description?`                                                                                                                                                     | The patch that carries a component over, with `losses`, `notes`, `same` and the counterpart it `replaces`; or `refused` with the reason. Writes nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `handoff/plan`         | `from`, `to`, `vendors?`, `task?`, `before?`, `remove?`                                                                                                                        | How a hand-off is added, changed or taken away, as a patch for `edit/preview`, with what holds it for each vendor; or why it cannot be                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `init/plan`            | `blueprint` (`chain`, `evaluator`), `vendors?`                                                                                                                                 | What a workflow is made of here: `vendors`, `notes`, `losses`, `held`, `asked`, `start`, `dataset`; or `refused`. Writes nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `edit/preview`         | `ops`: a patch, up to 100 operations; or `init`: the parameters of `init/plan`; or `limit`: `agent`, `warn?`, `fail?`                                                          | The preview (`id`, diffs, components, findings, budget) or the refused operations. Writes nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `edit/apply`           | `ops`, `init` or `limit`, `id` of the preview                                                                                                                                  | The files written. The only method that changes the repository. VS Code does not pass it on until its UI has a preview                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `runs/plan`            | `scenarios` (`dataset/name`), `maxCostUsd`, `vendors?`, `runs?`                                                                                                                | What a batch would do and cost: `id`, runs, estimate, judge, `checks` (commands), `blocked`, `missingKeys` (names of variables), `warnings`. Starts nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `runs/start`           | as `runs/plan`, and its `id`                                                                                                                                                   | The batch, once it is under way. `Stale` when the plan is another one now, `Busy` when a batch runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `runs/state`           | —                                                                                                                                                                              | `batch`: the one that runs or the last one of this server, with progress, score and cost by scenario; or null                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `runs/cancel`          | `batchId`                                                                                                                                                                      | The batch, `stopping`. It ends when its containers are gone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

The texts of prompts and tool results do not get into the store, so a session has no title. `summary.name` is made of paths, names of tools and skills, counts and times, never of texts (`packages/server/src/session-name.ts`):

- Files changed: `Edits in packages/ui · 3 subagents · 42 min`. Folders are named from the repository root, two levels deep; one file is named itself; `mostly in` needs half of the calls, else `in packages/ui and 17 more folders`. Calls that failed or were denied do not count, nor files outside the repository.
- Only files read: `Reads in …`. Files named by shell commands, or by tools of a vendor that does not describe them: `Work in …`, since the log does not say whether they changed. Which tools edit files or run commands is up to the adapter (`builtins.toolUse`).
- No files: the most used skill and the number of commands or tool calls, else of prompts.
- The time is `summary.activeMs`: silences of more than 10 minutes are pauses and left out. `durationMs` stays the time from the first to the last event.

The user's own name and pin are the field `label` in `sessions/list`, `sessions/get`, `live/list` and `live/events`; the automatic name stays in `summary.name`. They are read from `labels.sqlite` on every call, so another window's change is visible too. When the file cannot be read, sessions come without labels, and `sessions/label` fails with the reason.

`live/events` is a request that waits, not a subscription: it works the same on all transports, and there is nothing to clean up after a client disconnects. The server reads the log at most once every 200 ms while a request is waiting, and forgets a session after a minute without requests.

Server notifications: `workspace/changed {reason: "reload" | "import" | "label" | "files" | "runs", files?}` (`runs`: a batch of scenarios started or ended; `import`: only when the imported sessions are others than before, so an import that finds nothing new leaves the screens alone; `files`: the server watches the harness and saw a change on the disk; with it come the files and, in `tokens`, the start of each vendor's main agent before and after), `workspace/watch {state: "off" | "on" | "failed", message?}`, `trace/progress {vendor, done, total}`.

Errors: the JSON-RPC 2.0 codes and our own: `-32001` configuration, `-32002` not found, `-32003` an import is already running, `-32004` the files changed since the preview, `-32800` request cancelled. Parameters are checked strictly: an extra field is a `-32602` error.

Cache: results live until `workspace/reload` or an import. Before answering about sessions the server checks the session list in the store, so an import from the CLI is visible too. The bound events of all sessions for `usage/map` and `component/get` are computed once per store state. Sessions reduced for `trends/get` are kept as long as the harness is loaded; git is asked every time. Session totals for `sessions/list` are computed at the first display and kept by session and its import time. `tests/get` and `rules/get` are not cached: the run store is opened on every call, so a run from the CLI is visible at once. The state of a batch that runs is kept in memory only.

HTTP and WebSocket protection:

- The server listens only on `127.0.0.1`.
- The `Host` header must name this address and port: this protects against DNS rebinding.
- `Origin`, if present, must match the server address. A WebSocket without `Origin` is accepted only with an `Authorization` header.
- Every call requires the session token: 32 random bytes per start, compared in constant time. The client sends it as `Authorization: Bearer`.
- The browser opens `GET /auth?token=…`. The server sets the cookie `dz_session_<port>` with `HttpOnly`, `SameSite=Strict` and redirects to `/`. The cookie holds a separate secret, not the token. A browser sends a cookie of the address 127.0.0.1 to any port, so a leaked cookie must not work as the token, and the port in the name keeps two servers from overwriting each other's cookie.
- `POST /rpc` accepts only `application/json` and a body of up to 1 MB; a WebSocket frame is also at most 1 MB.
- There are no CORS headers.
- Other `GET` paths serve the built UI (`packages/ui/dist`, or the directory from `DAEDALYZE_UI_DIR`) only with a session. A path cannot leave the bundle directory, and dotfiles are not served. The page comes with a CSP: `default-src 'none'`, scripts and styles only from the server itself (styles also `'unsafe-inline'` for the chart and the graph), `connect-src` is the server itself and its WebSocket, `frame-ancestors 'none'`. With `--frame-ancestor http://127.0.0.1:<port>` that one local page may show the UI in a frame; no other origin is accepted.
- `daedalyze ui` is the same server, which opens the `/auth?token=…` link in the browser by itself.

## Security and privacy

The tool reads other people's configs and logs that contain code and secrets, and it starts agents, so the boundaries are set explicitly for each of the three actions.

| Action         | Risk                                              | Measure                                                                                                                                                                                      |
| -------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Config parsing | Execution of code from the repository             | `parse` only reads files. Hooks, plugins and MCP servers are not started; `budget --measure-mcp` starts servers once you agree                                                               |
| Shared config  | It comes from another repository                  | Only a full commit, loaded by an explicit command over https, ssh or file, without hooks or a checkout; read as data, shown as a diff before it is written                                   |
| Trace import   | Logs contain code, prompts, secrets               | Sizes and digests are stored, not the content. When prompts are extracted into a dataset, secrets are redacted by patterns and a person confirms the list                                    |
| Watching live  | The same logs, and the vendor's list of processes | The same reductions, nothing is stored. Only `<pid>.json` is read from `~/.claude/sessions`, not the keys next to it. Of the locks of Codex only whether they are held                       |
| Launch         | The harness runs on the user's machine            | It is started only by the user, with the vendor's own permissions and questions, after the checks; the tool asks before the first start in a repository and when what runs there has changed |
| Scenario runs  | The agent executes commands and harness hooks     | Sandbox, a copy of the repository, closed network, a list of allowed tools, MCP on mocks, explicit confirmation of trust in the repository before the first run                              |

### Other rules

- **Keys.** Runs take the vendor key from an environment variable and pass it to the container through the environment. The tool does not store keys and does not read the authorization files of the CLIs; the key for exact token counting is also read from an environment variable.
- **Run environment.** Only an allowlist of variables gets into the sandbox.
- **Network.** The engine uses the network in four cases: token counting through an API, requests to library registries, model calls in runs, and `policy update`, which fetches one commit with the user's git. Each one can be turned off with a flag.
- **Telemetry.** None.
- **Local server.** Listens on loopback only, requires a one-time session token, checks the Origin header. It starts no program of the repository on this machine: `runs/start` runs scenarios in the sandbox, and only as a plan the user confirmed; the judge, when there is one, is the CLI of the vendor without tools. There is no method that opens a file in an editor. On Windows the editor launchers are `.cmd` files that need a shell, where a file name from a foreign repository could become a command, and the system's own handler could execute the file. In the browser the page follows a link of the editor the user chose (`vscode://file/…`), only for files inside the repository, and the browser asks first.
- **Installation from the library.** The version is pinned, and executable scripts are shown in full before installation.
- **Exported reports.** By default HTML and JSON reports do not contain the bodies of prompts and tool results.
- **Third-party adapters.** This is code that executes on the user's machine. They are enabled only by an explicit entry in the config.
- **Commands of `script` graders.** They come from the repository and run on code that an agent wrote, so only in containers without network, keys and
  capabilities, and only after the user confirmed the plan that shows them.

## Stack and repository layout

The whole product, except the JetBrains shell, is written in TypeScript in one monorepo: one language for the engine, the CLI, the UI and the VS Code extension.

| Layer                                     | Choice                                                                                                                                        |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Language and runtime                      | TypeScript in strict mode, Node 22 LTS; a standalone binary via `bun build --compile`                                                         |
| Monorepo                                  | pnpm workspaces, Turborepo, Changesets                                                                                                        |
| Build and quality                         | tsdown, Vitest, Biome                                                                                                                         |
| Schemas                                   | Zod with export to JSON Schema                                                                                                                |
| Markdown and frontmatter                  | unified and remark; the `yaml` package in Document mode, which preserves comments                                                             |
| JSON and JSONC                            | `jsonc-parser`: targeted edits without reformatting                                                                                           |
| TOML                                      | `smol-toml` for reading; writing by text edits that are checked by parsing again                                                              |
| Store                                     | SQLite behind a thin interface: the Node driver in the npm package, `bun:sqlite` in the binary                                                |
| Server                                    | JSON-RPC 2.0 over stdio (`vscode-jsonrpc`); Hono for HTTP and WebSocket                                                                       |
| CLI                                       | commander; text, JSON and SARIF output                                                                                                        |
| Token counting                            | The provider's count-tokens API; `o200k_base` as an approximate local estimate                                                                |
| Model calls (judge, generation, `--deep`) | By default through the vendor's headless CLI with the user's authorization; optionally directly through the Vercel AI SDK with the user's key |
| Sandbox                                   | git worktree; Docker or Podman if installed; the vendor's sandbox where there is one                                                          |
| Trace export                              | OTLP in JSON, written without the OpenTelemetry SDK: that one traces what runs now, with random ids                                           |
| UI                                        | React 19, Vite, Zustand, TanStack Query, Table and Virtual                                                                                    |
| Graph and canvas                          | React Flow (xyflow) with ELK.js layout                                                                                                        |
| Charts                                    | Apache ECharts: treemap, heatmap, timeline                                                                                                    |
| Components                                | Radix and Tailwind CSS; colors from the CSS variables of the IDE theme                                                                        |
| Forms                                     | Generated from the adapter's JSON Schema                                                                                                      |
| Diff                                      | The IDE's built-in diff; Monaco only in the browser shell                                                                                     |
| VS Code extension                         | TypeScript, esbuild; published via `vsce` and `ovsx`                                                                                          |
| JetBrains plugin                          | Kotlin, IntelliJ Platform Gradle Plugin, JCEF                                                                                                 |
| Documentation                             | Astro Starlight                                                                                                                               |
| CI and releases                           | GitHub Actions, npm provenance                                                                                                                |
| License                                   | Apache-2.0                                                                                                                                    |

- A model call through the vendor's CLI (the adapter's `HeadlessModel`) runs on the user's machine,
  not in the sandbox: `claude -p --output-format json` in an empty temporary directory, the prompt
  via stdin, our own system prompt, `--tools ""`, `--strict-mcp-config`, `--no-session-persistence`,
  `--disable-slash-commands`. With `ANTHROPIC_API_KEY`, `--bare` is added (without the user's hooks
  and CLAUDE.md); a subscription login needs the keychain, which `--bare` does not read. The
  response format is set in the prompt and checked with a Zod schema on the Daedalyze side.
- Codex as a model is not implemented yet: `--via codex` gives an error.

### Repository layout

```text
daedalyze/
├── packages/
│   ├── ir/                    # IR and event schema: Zod, JSON Schema
│   ├── engine/                # analyzer, budget, coverage, drift, reports
│   ├── store/                 # SQLite: traces, runs, token cache
│   ├── runner/                # sandbox, MCP mocks, graders, ablation
│   ├── adapter-kit/           # adapter interface, conformance tests
│   ├── adapter-claude-code/
│   ├── adapter-codex/
│   ├── adapter-copilot-cli/
│   ├── adapter-cursor/
│   ├── adapter-opencode/
│   ├── adapter-custom/        # neutral layouts described in the config
│   ├── registry/              # RegistrySource and catalog connectors
│   ├── server/                # JSON-RPC, HTTP, WebSocket
│   ├── cli/                   # daedalyze
│   └── ui/                    # React bundle
├── shells/
│   ├── vscode/
│   └── jetbrains/             # Kotlin, Gradle
├── action/                    # GitHub Action
├── fixtures/                  # fixture repositories for conformance
└── docs/
```

### Dependency rules

- `ir` depends on nothing. `engine`, `store` and `runner` depend on `ir` and `adapter-kit`, but not on concrete adapters.
- Adapters depend only on `ir` and `adapter-kit`.
- `ui` talks to the engine only through the `server` protocol. The UI has no direct imports of the engine: this lets one bundle work in a webview, JCEF and the browser.
- Shells contain no analysis logic.

## Roadmap

The project is released in five phases; phases 0 and 1 already give a self-contained product, so the public release comes after phase 1.

```mermaid
flowchart LR
    P0["Phase 0. Foundation<br/>IR, two adapters, lint and budget"]
    P1["Phase 1. Observability<br/>traces and binding, VS Code and CI"]
    P2["Phase 2. Testing<br/>scenarios, runs, rule checks"]
    P3["Phase 3. Editing<br/>editor, registries, synchronization"]
    P4["Phase 4. Builder<br/>blueprints, canvas, JetBrains"]
    P0 -->|conformance of two adapters| P1
    P1 ==>|"public release: npm and extension"| P2
    P2 -->|"stable rates, cost cap"| P3
    P3 -->|write without a diff| P4
    P1 -.-> AD["In parallel: Copilot CLI, Cursor and OpenCode adapters"]
```

A diamond marks a criterion without which the next phase does not start. The Copilot CLI, Cursor and OpenCode adapters go in a parallel lane from phase 2, when the adapter contract is stable; this is a good entry point for external contributors.

### Phase contents

| Phase                    | What is included                                                                                                                                                                                                                                                                                                                  | Readiness criterion                                                                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Foundation            | IR and event schema; `adapter-kit` with fixtures; Claude Code and Codex adapters (`detect`, `parse`, `resolveContext`); the `scan`, `lint`, `budget`, `graph` commands                                                                                                                                                            | Both adapters pass conformance on shared fixtures; adding the second adapter required no incompatible IR changes; the packages are published to npm |
| 1. Observability         | `importTrace` for Claude Code, then Codex; the store; binding of the config to traces; `coverage`, `budget --base`, `drift`; the server; the VS Code extension with the context, component, sessions, session, vendors and harness graph screens, a command palette and the Fix queue; the GitHub Action; after the release, Live | On a real harness the report shows unused components based on logs; the extension is published to the VS Code Marketplace and OpenVSX               |
| 2. Testing               | Scenario format; `dataset mine`, `generate`, `import`; a runner with a sandbox and MCP mocks; graders; rule checks; selective ablation; the Tests and Rules screens                                                                                                                                                               | A repeated run of the same dataset gives rates within the set spread; the cost cap stops a run; scenarios execute on Claude Code and Codex          |
| 3. Editing and library   | `adapter.write`; editor forms and diffs; `RegistrySource` and connectors; installation preview; transfer of rules between vendors                                                                                                                                                                                                 | The parse → write → parse cycle gives no diff on all fixtures; the installation preview shows tokens and permissions before writing                 |
| 4. Builder and expansion | Blueprints; the workflow canvas; the JetBrains shell                                                                                                                                                                                                                                                                              | Every blueprint compiles to at least two vendors and passes its scenarios; the plugin is published to the JetBrains Marketplace                     |

### Order within phase 0

1. Write `parse` for Claude Code and Codex on one test repository and compare where the shared IR does not hold up to the differences.
2. Freeze the IR schema version 0 and the conformance fixtures.
3. Implement `resolveContext` and the static budget.
4. Implement the basic set of lint rules without model calls.
5. Release the CLI.

## Risks and open questions

The main risk of the project is its size: seven groups of features, four vendors and three shells for one author; the protection against it is the release after phase 1 and adapters as an entry point for contributors.

| Risk                                 | What to do about it                                                                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Amount of work                       | Phases 0 and 1 are released as a finished product. The editor and the builder do not start before the public release                    |
| Vendor formats change every month    | A version range in the adapter, conformance fixtures, a warning about an unverified version                                             |
| A vendor builds in the same feature  | Rely on what a vendor will not have: several vendors in one report, binding of the config to traces, the project's harness as a whole   |
| Cost of runs                         | An estimate before the start, a hard cap, coverage from logs without runs, selective ablation                                           |
| Instability of the LLM judge         | Deterministic graders by default; the judge only for short answers, three votes, a pinned model                                         |
| Session log formats are undocumented | Trace import is declared as an adapter capability; hooks and the streaming output of headless mode as a second source                   |
| Sandbox on different OSes            | A container as the main path; without it, runs with shell permission are rejected                                                       |
| Lossless TOML writing                | Text edits by a scanner of tables (`smol-toml` gives no positions), checked by parsing again; inline tables and dotted keys are refused |

### Open questions

- [ ] The project name and the CLI name; `daedalyze` is a working name.
- [x] Where and in what format OpenCode stores session logs (Codex, Copilot CLI and Cursor: see their sections). One SQLite file for all sessions, `opencode.db` below `~/.local/share/opencode`, with other tables in version 1 than in 2. It also holds credentials, so the import reads named tables and columns only. The format is not documented: `scripts/opencode-sessions.ts` records it anew from a real binary (2026-12-28).
- [x] Which version of a vendor counts when two are in use and load the same files differently, as with OpenCode 1 and 2. The newer one, unless `versions: { opencode: 1 }` in `.daedalyze/config.yaml` says otherwise (2026-12-27).
- [x] Whether Copilot CLI has a non-interactive mode with machine-readable output sufficient for `run`. Yes: `copilot -p … --output-format json` writes events as JSON lines (checked with 1.0.129).
- [ ] Granularity of `Rule`: a list item, a paragraph or extraction by a model.
- [x] How to isolate custom `script` graders. In containers of their own, see [Commands as graders](#commands-as-graders) (2026-12-28).
- [x] Whether a Cursor adapter is needed in the base set. Yes (2026-12-23): statics first, traces and runs after research. Cursor is now Grok Build with a separate terminal program, so there are two adapters: this one reads the harness since 2026-12-26, the other is deferred; see I12 and I13 in [`BACKLOG.md`](BACKLOG.md).
- [ ] The exchange format with native Claude Code evals: a two-way converter or import only.
- [ ] A SQLite driver that works the same in the npm package and in the compiled binary.

## Sources

Vendor documentation used to compile the table of base adapters; during implementation every page is read again.

- [Claude Code: hooks reference](https://code.claude.com/docs/en/hooks)
- [Claude Code: test plugins with evals](https://code.claude.com/docs/en/plugin-evals.md)
- [Codex: advanced configuration](https://developers.openai.com/codex/config-advanced)
- [Codex: hooks](https://developers.openai.com/codex/hooks)
- [Codex: customization](https://developers.openai.com/codex/concepts/customization)
- [GitHub Copilot: customization cheat sheet](https://docs.github.com/en/copilot/reference/customization-cheat-sheet)
- [GitHub Copilot: about hooks](https://docs.github.com/en/copilot/concepts/agents/hooks)
- [Cursor (Grok Build): rules](https://docs.grok.com/build/agents-window/rules.md)
- [Cursor (Grok Build): skills](https://docs.grok.com/build/agents-window/skills.md)
- [Cursor (Grok Build): hooks](https://docs.grok.com/build/agents-window/hooks.md)
- [OpenCode: config](https://opencode.ai/docs/config)
- [OpenCode: plugins](https://opencode.ai/v2/docs/build/plugins)
