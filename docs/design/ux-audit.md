# UX audit of the Daedalyze UI

2026-12-20. Subject: `packages/ui` (the Overview, Graph, Context and Sessions screens), a demo build on the
recorded responses of `test/data/basic.json` (fixtures/basic: claude-code + codex, 3 sessions).

## Method

- Read: `docs/SPEC.md` (sections "IDE shells and UI", "UI requirements", "Analysis, visualization and
  drift", "Context and budgets"), `packages/server/src/protocol.ts` and the code of all screens.
- Screenshots (`scripts/shot.ts`, port 4761): overview (light and dark), graph, graph with a selected node
  (`code-reviewer`, `PreToolUse:^Bash$:0.0`), context, sessions, session S1 of claude-code (1400×900 and
  1400×1700), the same screens at a width of 760 px.
- Walked through five scenarios of a developer who maintains a Claude Code / Codex harness. Evaluated
  against Nielsen's heuristics, information hierarchy, density, wording, navigation, feedback, keyboard
  and a width of 700 px.
- The "no sessions" state is not available in the demo: evaluated from the code (`Coverage.tsx`,
  `SessionList.tsx`, `Graph.tsx` `UsageNotice`, `App.tsx` `Header`).

## Five main points

1. **Overview starts with the least useful thing.** The context card comes first, and all four of its
   rows say `no threshold` and `+1 of unknown size`. Findings come in the second card, and the answer to
   "what is not used" (`Never used 1`) is a number without a link.
2. **Navigation between screens works in one direction only.** From a finding you can get to the graph or
   to a session, but you cannot return: there is no "Back", no history, no state in the URL. From the
   graph and the context you cannot get to the findings about a component.
3. **The promise "every finding leads to a file" is not kept in the browser.** Without `transport.open`
   `SourceLink` turns into gray text: in `daedalyze ui` no file opens, and the path cannot be copied in
   one action.
4. **On the session screen you have to find problems by eye.** 2 API errors, a denied MCP call, a block by
   a hook, a compaction and 2 components not in the config are visible only as colored rows among 41
   events. Each tool action takes 2–3 timeline rows.
5. **Context answers the wrong question.** To "why is the context so big" the screen shows ≈195 tokens and
   does not say that the vendor's system prompt and the schemas of built-in tools are not in this sum.
   Meanwhile the first model call in S1 sees ~910 tokens, and before the compaction there were 160,000.

## What is already done well (keep)

- Almost every number has an origin mark (`from logs`, `from config`, `estimate`), and an estimate
  carries `≈`.
- Empty states offer an action: `Import logs`, `Reload`, `Clear filters`, a `budgets` snippet with the
  path to the config.
- The keyboard is worked out in depth: a roving tab stop in the graph table and in the session list,
  arrow keys in the agent list, Esc closes the details and returns focus, after "Back" focus lands on the
  row that was opened.
- Long lists are virtualized (findings from 50, the graph table from 150, sessions, the timeline with
  page-by-page loading).
- The graph has a table view, and the context growth chart has a `Table`.
- The theme takes its colors from `--vscode-*`; light and dark both work.
- The privacy texts are in place: "Prompts and tool results are not stored", "Logs stay on this
  machine".

## Scenarios

### 1. "What in my harness is unneeded or broken?" (Overview → file)

| Step                                            | What the user sees                                                                                                        | Problem                                                                                                                                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Opens Overview                                  | `Context at session start` at the top: 4 agents of ~200 tokens each, all with `no threshold`                              | No "is everything all right" signal. The main card does not ask for any action                                                                               |
| Looks for problems                              | `Findings`, 6 warn out of 10. The first four have one code, `trace/unknown-component`; the recommendation repeats 4 times | No grouping; two rows `skill deploy-prod was used in 1 session(s)…` are indistinguishable (the vendor is visible only in the session link)                   |
| Wants only warn                                 | The counters `0 error 6 warn 4 info` are colored like links                                                               | They are not clickable, there is no filter                                                                                                                   |
| Looks for what is not used                      | Coverage: `Never used 1`                                                                                                  | The number does not lead to the component. Findings has no such finding: 3 sessions do not reach the `minSessions` threshold = 5, but the UI does not say so |
| Opens a finding about a component not in config | `Sessions: claude-code S1`                                                                                                | The session opens at the start, not at the event; you have to search among 41 rows                                                                           |
| Recommendation                                  | "…or it comes from a layer that was not read (try --user)"                                                                | This is a CLI flag, it cannot be applied in the UI                                                                                                           |
| Opens a file                                    | `CLAUDE.md:1`                                                                                                             | Works in VS Code. In the browser it is gray text                                                                                                             |

### 2. "Why is my context so big?" (Context)

- The sum ≈195 and its breakdown by kind are visible. What is missing from it (the vendor's system prompt,
  the schemas of built-in tools, the MCP schemas) is not said. There is only the `Unknown size (1)` card
  about MCP.
- There is no link to reality: how many tokens there were in the first model call and at the peak in the
  sessions. This data is on the Sessions screen, but Context does not show it.
- What-if (clear a checkbox and see the new sum) is a strong feature, but it is hard to find: the checkbox
  column has no visible header, the hint is only in `title`.
- The `estimate` badge is repeated three times over one number: in the header of the agent list, in
  `CounterNote` and in `Summary`. The first line of the report is a long caveat about o200k_base, not the
  answer.

### 3. "What did this session actually do?" (Sessions)

- The list has the columns `Started / Vendor / Session / Model / Version / Events`. How the session ended,
  how long it lasted, whether it had errors and subagents, what the context peak was: none of this is
  visible. `Model` takes ~60% of the width.
- In the details the first two rows are metadata (Version, Directory, Log files), followed by 15 chips with
  raw type names (`instruction.loaded`, `agent.returned`…); at 760 px they take 3 rows.
- The important things are scattered: `error` ×2, `mcp__tracker__create_issue → denied`, `Hook
PostToolUse:Edit · decision block · exit 2`, `Context compacted (auto) · 160,000 → 9,000`. There is no
  "what went wrong" summary.
- One action takes 2–3 rows: `tool.call Skill called` → `skill.invoked` → `tool.result Skill → ok`. Turns
  are separated only by a gray `T1/T2` label.
- `Not in the config: instruction src/api/CLAUDE.md, skill deploy-prod` is yellow text without links and
  without an explanation.
- The log line `S1.jsonl:10` is text, not a link.

### 4. "How is this component linked, and is it used?" (Graph)

- In the fixture `14 components · 0 links`: the "graph" is a grid of cards without edges, and there is no
  hint. `Rules` adds only `contains` edges.
- `PreToolUse:^Bash$:0.0` with `0 uses` looks the same as the nodes that are used. What is not used is not
  highlighted and cannot be filtered.
- The details of `code-reviewer` lack what is known about it: the `drift/diverged` finding with
  `reviewer`, its place in the context of `main agent` (≈18 tokens) and the sessions where it was started.
- The blocks `Outgoing (0) none` and `Incoming (0) none` waste space.
- Hook names are internal ids: `PreToolUse:^Bash$:0.0`, `PostToolUse:Edit|W…` (truncated).

### 5. First run without sessions

- Four places offer the import, each with different text: the button in the header, the empty Coverage, the
  `UsageNotice` bar on Graph, the empty Sessions list. That is fine, but:
- the `Import logs` button in the header shows neither progress (the UI does not listen to the
  `trace/progress` notification), nor the result, nor an error: it has its own `useImport()`, and the
  result is lost;
- the empty Coverage is in the right column; on a narrow panel it is below Context and Findings, i.e.
  outside the first screen;
- there is no short "where to start": import the logs, set a budget, look at the drift. The budget snippet
  is hidden inside Context.

## Findings by screen

Format: **ID. Gist.** Evidence (screen, element, file). Heuristic.

### Overview

- **O1. Wrong hierarchy.** The first card, `Context at session start`, requires no action when there are no
  thresholds; `Findings` is second; at 760 px Coverage starts at ~1240 px (`overview-760.png`). File
  `screens/Overview.tsx`. Heuristic: match between the system and the real world, i.e. show first what
  requires action.
- **O2. Findings are not grouped.** 4× `trace/unknown-component`, 3× `drift/missing`, the recommendation is
  repeated word for word. `overview/Findings.tsx` `FindingList`. Heuristic: aesthetic and minimalist design.
- **O3. The level counters look like filters but do not work.** `overview/Findings.tsx`, `actions` of
  `Card`. Heuristics: consistency, user freedom.
- **O4. The vendor is not named in trace messages.** Two rows `skill deploy-prod…` differ only in the link
  `codex 019a0000` / `claude-code S1`. The message text comes from the server.
- **O5. Recommendation with a CLI flag** `(try --user)`. Server, `engine` (trace findings). Heuristic: match to the
  context.
- **O6. `Never used N` is a dead end.** There is no list and no link, although the rows with
  `uses === 0 && observable` are in `coverage/get`, which Graph already loads. It is not explained why there
  is no finding (the `minSessions` threshold). `overview/Coverage.tsx`.
- **O7. Unclear legend labels.** `Not judged, by the config`, `Not observable`, `Meant for one`,
  `No such kind`, `In one only`. The legend rows are not clickable. The phrase `4 components used in sessions
but missing from the config` does not lead to the 4 matching findings. `overview/Coverage.tsx`,
  `overview/Drift.tsx`.
- **O8. The Components table is reference only.** Its rows do not open Graph with a filter by kind and
  vendor. `overview/Components.tsx`.
- **O9. Noise of origin badges.** 10 findings have the same `from logs`/`from config`; where the source is
  the same for a group, the badge should be shown once. `overview/Findings.tsx` `originOf`.
- **O10. The context card repeats the same thing.** `no threshold` and `+1 of unknown size` ×4; with a
  threshold this is the best card, without one it is noise. `overview/Contexts.tsx` `ContextRow`.

### Graph

- **G1. A graph without edges is not explained.** `0 links` in the toolbar; the adapters produce only
  `references` (markdown links) and `contains`. Implicit links (main agent → subagents, skills → main agent,
  hook → tool) are not built. `Graph.tsx`; the edges come from the server, the adapters.
- **G2. What is not used is not highlighted.** `0 uses` is gray text of the same weight as `1 use`; the
  frequency bar at the bottom of the card is not explained anywhere. `graph/FlowView.tsx` `ComponentView`.
- **G3. Internal ids instead of hook names.** `PreToolUse:^Bash$:0.0`, `PostToolUse:Edit|W…`; the `:0.0`
  suffix tells the user nothing. The same ids are in the timeline (`hook PreToolUse:Bash:0.0`).
  `graph/FlowView.tsx`, `graph/Details.tsx`, `sessions/model.ts` `nodeLabel`.
- **G4. The `n/a` labels and the legend are cryptic.** `n/a` on instructions means "the logs do not show
  this"; `uses: from logs ≈ tok: estimate` reads like a formula. `graph/FlowView.tsx` (Panel legend).
- **G5. The details panel has no context.** No findings for the node, no place in the contexts, no
  sessions. `Outgoing (0) none` / `Incoming (0) none` at full height. The main action (open the file) is a
  small link. `graph/Details.tsx`.
- **G6. No filter by usage** (never used / used / not in logs). `Graph.tsx` `FilterSelect`,
  `graph/model.ts` `matches`.
- **G7. Layout.** After the panel opens, the view is not fitted again: the `claude-code` group runs into
  the left edge (`graph-node.png`). At 760 px the legend covers the group header, and the details panel
  takes 45% of the height (`graph-760.png`). `graph/FlowView.tsx`, `Graph.tsx`.
- **G8. The `Rules` and `Usage` checkboxes are ambiguous** (is `Rules` a filter or a display option?).
  `Graph.tsx`.

### Context

- **C1. It is not said what the sum leaves out.** Not a word about the vendor's system prompt and the
  built-in tools; no comparison with the observed first call. `context/Report.tsx` `Summary`.
- **C2. The caveat about counting takes the first line; `estimate` appears three times over one number.**
  `context/Report.tsx` `CounterNote`, `context/AgentList.tsx`.
- **C3. What-if is not discoverable.** The checkbox column has only an `sr-only` header, "Counted", and the
  hint is in `title`. `context/LinesTable.tsx`.
- **C4. `Unknown size` repeats the `tracker` row from the table.** `context/Report.tsx` `UnknownSizes`.
- **C5. An `Origin` column with `from config` in every row.** `context/LinesTable.tsx`.
- **C6. Different labels for kinds.** `instruction` (Context), `Instructions` (Overview), `Instruction`
  (Graph), `mcpServer` (timeline). `context/shared.tsx` `kindLabel`, `overview/Components.tsx`,
  `graph/model.ts`, `sessions/model.ts`.
- **C7. 760 px: the agent list is cut off** in a `max-h-48` block with a grid; the bars of the second row
  are half visible (`context-760.png`). `context/AgentList.tsx`.
- **C8. The threshold snippet is not tied to the data.** `warn: 12000, fail: 20000` with the current ≈195;
  there is no copy button. `context/Report.tsx` `thresholdSnippet`.
- **C9. A context row is not linked to usage.** A skill is always in the context, but whether it was ever
  invoked is unknown, although the data is in `coverage/get`. `context/LinesTable.tsx`.

### Sessions

- **S1. The list does not say what the session was.** No duration (it can be computed from
  `startedAt`/`endedAt`), errors, subagents, context peak, components not in the config.
  `sessions/SessionList.tsx` `COLUMNS`.
- **S2. No search, sorting or filter by date.** `sessions/SessionList.tsx`.
- **S3. The session header starts with metadata, not with the outcome.** `sessions/SessionDetail.tsx`
  `Header`.
- **S4. 15 chips of raw event types.** Three rows at 760 px. `sessions/SessionDetail.tsx`.
- **S5. Timeline noise.** `tool.call`/`tool.result` pairs are linked by `callId` but go in separate rows; 9
  `model.call` rows; turns are not separated. `sessions/Timeline.tsx`.
- **S6. `Not in the config:` without links or an explanation.** `sessions/SessionDetail.tsx`.
- **S7. The log line is not clickable**, although the specification requires every event to lead to a file
  and line. Links to nodes show the raw kind (`mcpServer tracker`). `sessions/Timeline.tsx` `Row`.
- **S8. The compaction label is off the scale.** `compaction 160,000 → 9,000` on a 0–3.5k axis; the chart
  has no points for before and after. `sessions/ContextChart.tsx`.
- **S9. `Input` in the agent table is misleading.** 40 against `Cached 5,700`: this is uncached input.
  `sessions/SessionDetail.tsx` `AgentTree`.
- **S10. "← Sessions" always leads to the list**, even if the user came from a finding on Overview.
  `sessions/SessionDetail.tsx`.

### General

- **X1. No navigation history.** `showNode`, `showSession` and `showContext` change the tab with no way
  back. `store.ts`. Heuristics: user control and freedom.
- **X2. No feedback from `Import logs` and `Reload` in the header.** `trace/progress` is not listened to;
  the result and the error are not shown; each place has its own `useImport()`. `App.tsx` `Header`,
  `api.ts`. Heuristic: visibility of system status.
- **X3. Sources are dead in the browser.** `components.tsx` `SourceLink`: without `transport.open` it is a
  `<span>`. Even the path cannot be copied.
- **X4. Tabs without status.** You cannot tell that Overview has 6 warn and Sessions has 3 sessions without
  opening the tab. `App.tsx`.
- **X5. Keyboard.** No shortcuts for tabs and search. The 1px focus ring (`theme.css` `:focus-visible`) is
  hard to see on dark webview themes.
- **X6. No state in the URL for the browser.** `demo.tsx` reads `?tab&node&session`, `main.tsx` does not;
  reloading the page in `daedalyze ui` loses your place.
- **X7. Plurals and labels.** `≥1 uses`, `1 session(s)`, `1 use`/`2 uses` next to `n/a`.
- **X8. Errors without a hint.** `ErrorView` shows only `message`. For `-32001` (configuration) it does not
  offer to open `.daedalyze/config.yaml`. `components.tsx`.

### Summary by Nielsen's heuristics

| Heuristic                      | Rating | Main findings                                          |
| ------------------------------ | ------ | ------------------------------------------------------ |
| Visibility of status           | weak   | X2, X4, S3                                             |
| Match with the real world      | fair   | O5, O7, G3, G4, S4, S9, C1                             |
| Control and freedom            | weak   | X1, S10, X6                                            |
| Consistency                    | fair   | C6, X7, O3, O9                                         |
| Error prevention               | good   | no confirmations or dangerous actions yet              |
| Recognition rather than recall | fair   | O6, G5, S6                                             |
| Flexibility and efficiency     | fair   | X5, G6, S2, O3                                         |
| Minimalist design              | fair   | O2, O9, O10, S5, C2, C5                                |
| Help with errors               | fair   | X8, O6 (why there is no finding)                       |
| Help and documentation         | fair   | G4, C3; explanations exist in `title`, but not in view |

## Proposed changes

The mark **[server]** means that a change to the server, the protocol or an adapter is needed; these are not
done now, except for trivial ones. The rest is `packages/ui` only. UI texts are in English, as in the
interface.

State of [server] as of 2026-12-22 (after the redesign): the session outcomes (`errors`, `subagents`,
`peakContext`, denials) and the observed context of the first call are there; `sessions/list` filters,
sorts and cuts by date on the server; the text of `trace/unknown-component` is fixed (the number, clear
advice instead of `(try --user)`). Open: `workspace/open`, `text` in `sessions/events`, `eventIndex` in
findings, implicit edges in the adapters (see `PROGRESS.md`, "Technical debt").

### General (shared)

**P1**

1. **Navigation history and "Back" (X1, S10).** In `store.ts` add a stack `history: Place[]`
   (`{tab, nodeId?, session?, context?}`); `showNode`/`showSession`/`showContext` push the current place
   onto the stack, `back()` pops it. In `App.tsx`, to the left of the tabs, a `← Back` button, visible when
   the stack is not empty. `title`: `Back to Overview` (the name of the previous tab). Shortcut `Alt+←`. In
   `SessionDetail` the `← Sessions` button becomes `← Back to Overview` when the stack is not empty and the
   previous tab is not Sessions.
2. **Feedback for import and reload (X2).** One shared import: move `useImport` to `useMutation` with
   `mutationKey: ["trace/import"]` and read the state through `useMutationState` in all places, so that the
   buttons and the result are shared. Subscribe to `trace/progress` in `useWorkspaceChanges` and keep
   `{vendor, done, total}` in zustand. On the right of the header, a status line `role="status"`:
   - during: `Importing claude-code logs… 12 / 40`;
   - after: `Imported 3 sessions · 0 unchanged` (disappears after 6 s), on failures
     `2 sessions failed — details` (expands the list, like `ImportFailures`);
   - error: `Import failed: <message>` with `Retry`;
   - `Reload`: `Reloading…` → `Reloaded · 23 components`.
3. **Sources in the browser (X3).** `components.tsx` `SourceLink`: without `transport.open` render a button
   that copies `file:line` to the clipboard (`navigator.clipboard.writeText`), with the path as its text and
   a `Copy` icon label; after a click, `Copied` for 1.5 s (`aria-live`). `title`:
   `Copy path — this browser cannot open files`. **[server]** a method `workspace/open {file, line}` that
   opens the file in `$EDITOR`/`code -g`; then the browser gets `open`.

**P2**

4. **Status in the tabs (X4).** `App.tsx`: `Overview` + a small counter of errors/warnings (`6`, warn color,
   `aria-label="6 warnings"`); `Sessions` + the number of sessions. The data comes from the already loaded
   `workspace/overview` and `sessions/list`; without data there is no counter.
5. **Uniform kind labels and plurals (C6, X7).** One module `src/labels.ts`: `kindLabel(kind,
{plural?})` (`MCP server`, `Instructions`…), `plural(n, "use")`. Replace
   `context/shared.tsx kindLabel`, `overview/Components.tsx KIND_LABEL`, `graph/model.ts
KIND_LABEL`, `sessions/model.ts nodeLabel`. `≥1 uses` → `≥1 use`.
6. **Readable hook names (G3).** In `labels.ts`, `nodeDisplayName(node)`: for `kind === "hook"`
   `${rawEvent ?? event} · ${matcher || "any tool"}` (`PreToolUse · ^Bash$`), the index `#2` only if two
   hooks have the same event and matcher. The raw id stays in `title` and in the details (`Id`). Apply it in
   FlowView, Details, TableView, the timeline and findings (`nodeLabel`).
7. **A rule for origin badges (O9, C5).** The badge goes in the header of the card or column; in a row, only
   if it differs from the header. Findings: the badge is on the group (see Overview P1, item 2), not on every
   row. LinesTable: remove the `Origin` column, put the badge in the `Tokens` header, and show `from logs` in
   a row only if the row is `observed`.
8. **URL in the browser (X6).** In `main.tsx`, when `transport.host === "browser"`, synchronize `tab`,
   `node`, `session`/`vendor`, `agent` with `location.hash` (`#tab=graph&node=…`), read it at start and on
   `hashchange`. Move the same parsing that `demo.tsx` has to `src/location.ts`.

**P3**

9. **Keyboard (X5).** `Alt+1…4` for tabs (in VS Code digits without a modifier are taken), `/` for search on
   Graph, `Alt+←` for back. The hint is in the `title` of the tabs: `Overview (Alt+1)`. `theme.css`:
   `:focus-visible { outline: 2px solid var(--dz-focus); outline-offset: 2px }`.
10. **Errors with a hint (X8).** `ErrorView`: a second line by `RpcError.code`: `-32001` →
    `The config could not be read.` + `SourceLink` to `.daedalyze/config.yaml`; `-32002` →
    `It may have been removed. Reload to refresh.` + `Reload`.

### Overview

**P1**

1. **New hierarchy (O1, O10).** `Overview.tsx`: at the top, across the full width, a strip of four tiles
   (`src/screens/overview/Health.tsx`, buttons):
   - `Findings`: `0 errors · 6 warnings · 4 info` → scroll to Findings;
   - `Largest context`: `≈209 tokens · codex reviewer` + the threshold state (`no threshold` /
     `within budget` / `over warn`) → Context on this agent;
   - `Coverage`: `90% used · 1 never used` → the never used list (item 3);
   - `Drift`: `80% identical · 2 diverged` → the `drift/*` findings (the filter of item 2).

   Below the strip: the left column has `Findings`, then `Context at session start`; the right one has
   Coverage, Drift, Components. With one column (no `@4xl`) the order is: Health, Findings, Coverage,
   Context, Drift, Components. In `ContextRow` show the `no threshold` line once, in the card header:
   `No thresholds set — Set a budget` (button → Context, where the snippet is).

2. **Groups and filters for findings (O2, O3, O9).** `overview/Findings.tsx`:
   - group by `code` when there are two or more findings: the group header has a human name of the code (a
     map in the UI: `trace/unknown-component` → `Used in sessions, missing from the config`,
     `drift/diverged` → `Differs between vendors`, `drift/missing` → `Only in one vendor`,
     `context/never-loaded` → `Never loaded`, `budget/*` → `Over budget`, otherwise the code itself), the
     counter, the level, the origin badge and the recommendation once; inside, rows with only the message and the
     links. A group is collapsed if it has more than 3 rows (`Show 4 more`);
   - turn the counters `0 error 6 warn 4 info` into `aria-pressed` toggles (all on by default); the filter
     turns on `findings/list` (the full list), like `Show all`;
   - a filter by source: `All sources / Config / Logs / Budgets / Drift` (`f.source`).
3. **Never used: a list with links (O6).** `overview/Coverage.tsx`: under the legend, an expandable list
   `Never used (1)` from `coverage/get` (`rows.filter(r => r.observable && r.uses === 0)`):
   `• codex hook PreToolUse · ^Bash$ — 0 uses in 3 sessions`, the name → `showNode`, the path →
   `SourceLink`. If `coverage.sessions < 5`: the caption `Judged on 3 sessions; a "never used" finding
needs 5.` The number `Never used 1` is a button that expands the list.

**P2**

4. **The vendor in trace findings (O4).** Until the server adds the vendor to `message`: in `FindingItem`, a
   vendor chip before the message if `f.vendor ?? f.sessions?.[0]?.vendor` is known and the message does not
   contain it. **[server]** `trace/unknown-component`: `skill deploy-prod (codex) was used
in 1 session but is not in the config`; the correct number instead of `session(s)`.
5. **Coverage and Drift labels (O7).** `Not judged, by the config` → `Not counted`; `Disabled` →
   `Disabled in config`; `Not observable` → `Not visible in logs` (`title`: `Always-loaded
instructions leave no event in the logs`); `In one only` → `Only in one vendor`; `Meant for one`
   → `Marked single-vendor`; `No such kind` → `No equivalent kind`. The Drift legend rows with non-zero
   values are buttons that filter Findings by `drift/diverged` / `drift/missing`.
   `4 components used in sessions but missing from the config` is a button that filters Findings by
   `trace/unknown-component`.
6. **Recommendation without the CLI (O5).** **[server]** instead of `(try --user)`: `…or it comes from your user
layer (~/.claude), which is not read. Add "layers: [user]" to .daedalyze/config.yaml.`
   (the exact key follows the real configuration).
7. **Jump to the event (O5 step).** The session link in a trace finding opens the session with the timeline
   filtered by the component name (see Sessions P1, item 3: timeline search). **[server]** for an exact jump:
   `sessions[].eventIndex` in the finding.

**P3**

8. **Components leads to Graph (O8).** A kind row → `Graph` with the `kind` filter; a vendor cell → `kind` +
   `vendor` (through `useGraphView.setFilter` and `setTab("graph")`).

### Graph

**P1**

1. **Node details with context (G5).** `graph/Details.tsx`, from top to bottom:
   - under the header, an `Open file` button (`kind="primary"`; in the browser, `Copy path`), with the path
     below in small text;
   - a `Findings (2)` section: the findings from `findings/list` where `nodeId === id` or `related` contains
     `id`, with the level and the message; click → Overview with this finding (or expand the recommendation in
     place);
   - an `In context` section: from `context/list`/`context/get`, the rows that have `nodeId`: `claude-code ·
main agent · ≈18 tokens · name + description` → `showContext`. It is enough to load `context/get` for
     the agents of the node's vendor (there are few of them);
   - when both are zero, collapse `Outgoing`/`Incoming` into one line, `No links in the config`.
2. **Filter and highlight for what is not used (G2, G6).** In the `Graph.tsx` toolbar, a `FilterSelect`
   `Usage`: `Any usage / Used / Never used / Not in logs` (by `GraphNode.usage`). In `ComponentView`, when
   `usage.state === "counted" && uses === 0`, a dashed border and an `unused` badge in the warn color instead
   of `0 uses`. Coverage `Never used` (Overview P1, item 3) can open Graph with `Usage = Never used`.

**P2**

3. **A graph without edges (G1).** If `visible.edges.length === 0`, a notice in the bottom right corner of
   the canvas (where `Laying out…` is): `No links between these components: the files do not reference
each other.` + the buttons `Show rules` and `Open table`. **[server]** implicit edges in the adapters:
   main agent `canDelegate` → the project's agents, `canInvoke` → skills and commands, hook `matches` → the
   tools of an MCP server; without them the graph remains a set of tiles.
4. **Legend (G4).** `graph/FlowView.tsx` Panel: `Badge: uses in sessions (from logs)`, `≈ tok:
tokens, estimate`, `Bottom bar: share of the most used`, `not logged: the logs cannot show
this kind`. At a width < 900 px the legend collapses into a `Legend` button. On a node, `n/a` → `not
logged`.
5. **Layout (G7).** When the details panel opens or closes (`nodeId` goes from `undefined` to a value and
   back), call `fitView` with the same `FIT`, unless the user has moved the view (`moved`). At `< md` the
   details panel is a bottom sheet of height `max-h-[55%]` with a handle and an `Expand` button.
6. **Toolbar labels (G8).** `Rules` → `Show rules`, `Usage` → `Show usage`.

**P3**

7. Extend the toolbar counter `14 components · 0 links` with `· 1 unused` (a button that sets the filter).

### Context

**P1**

1. **What is and is not included (C1).** `context/Report.tsx` `Summary`: under the sum, the line
   `Counts only what your config adds. Not included: the vendor's system prompt and built-in tool
schemas, MCP tool schemas (1 server).` **[server]** an `Observed in sessions` block:
   `First model call: median ≈N · peak N (from logs)`, an aggregate over `ContextSample` for the
   vendor/agent in `context/get` or a separate method; then the user sees the difference between "my
   configuration" and "the real context".
2. **What-if in view (C3).** `context/LinesTable.tsx`: a visible column header `Count`, and above the table
   the line `Uncheck a row to see the total without it.`; when something is unchecked, a permanent notice in
   the report header: `What-if: −152 tokens without 1 component · Reset`.

**P2**

3. **Fewer repeats of `estimate` (C2).** Remove the badge in `AgentList` (keep it in the report header); move
   `CounterNote` below the table in small text, or to the `title` of the `estimate` badge at the sum.
4. **`Unknown size` inside the table (C4).** The row with `?` is already there; the explanation becomes a
   footnote below the table: `? — size unknown: MCP tool schemas come from the running server, which Harness
DevTools never starts.` Remove the `UnknownSizes` card.
5. **A threshold snippet based on the data (C8).** `thresholdSnippet` suggests `warn` = the current sum ×
   1.25, rounded up to 500, `fail` = × 1.5; a `Copy` button on the `pre` block.
6. **A `Used` column (C9).** In `LinesTable`, a `Used in sessions` column from `coverage/get` (`3 uses ·
2 sessions`, `not logged`, `—` without sessions), with a `from logs` badge in the header.
7. **760 px (C7).** At `< md` the agent list is one `Agent` `select` with `optgroup` groups by vendor and the
   sum in the label (`code-reviewer — ≈208`), instead of the cut-off grid.

### Sessions

**P1**

1. **A summary of problems in the session header (S3, S6).** `sessions/SessionDetail.tsx` `Header`: the first
   line has the title, the duration and the outcome: `claude-code S1 · 33s · 2 turns · 1 subagent`. The
   second has problem chips, non-zero ones only:
   - `2 errors` → the filter `types=[error]`;
   - `1 compaction` → `context.compacted`;
   - `2 not in config` → expands the explanation and the links (item 2).

   The metadata (Model, Version, Directory, Log files) goes into a collapsed `Details` block. **[server]**
   `counts` by outcome: `deniedCalls`, `failedTools`, `hookBlocks`, to add the chips `1 denied`,
   `1 blocked by hook` with a filter.

2. **Explain `Not in the config` (S6).** Each name is a button that filters the timeline by it (item 3);
   after the list, a `title`/caption: `Used in this session but absent from the current config:
renamed, removed, or from a layer that is not read.` + a `See finding` link → Overview with the filter
   `trace/unknown-component`.
3. **Timeline search.** A `Filter events` field in the `Timeline` header: filters by `describe(e).text`,
   `detail`, `refs`. On the client it works over the loaded pages, with the note `Searching loaded events
(500 of 12,345)`. **[server]** a `text` parameter in `sessions/events` for long sessions.

**P2**

4. **Event families instead of 15 chips (S4).** Chips: `Prompts`, `Model`, `Tools` (`tool.*`, `mcp.call`),
   `Skills & agents`, `Hooks`, `Context` (`instruction.loaded`, `context.compacted`), `Errors`; the raw types
   go in `title` and in a `More types` dropdown. The colors stay the same (`TYPE_COLOR`).
5. **A compact timeline (S5).** `sessions/Timeline.tsx`: a `Compact` mode (the default) and `All
events`. In Compact:
   - `tool.call` + `tool.result` with the same `callId` are one row, `Read users.ts → ok · 26 B · 1s` (if the
     result is on another page, the row shows `…` until that page is loaded);
   - before the first event of a new `turn`, a separator row `Turn 2 · prompt 124 B`;
   - `model.call` is a muted row or an icon in the time column;
   - the event number and the log line stay in `title`.
6. **A more informative session list (S1).** A `Duration` column from `startedAt`/`endedAt` (client).
   `Version` goes in the `title` of the row. Shrink `Model` to `minmax(0,14rem)`. **[server]** in
   `SessionSummary`: `errors`, `subagents`, `peakContext`, `unbound`; the columns `Errors` (error color
   if > 0), `Peak ctx`, `Agents`.
7. **The compaction label (S8).** `sessions/ContextChart.tsx`: if `compactedFrom` is above the axis, write
   `compaction: 160k → 9k (off scale)` and draw a down arrow at the top edge; or include `compactedFrom` in
   the scale with an `Include pre-compaction size` toggle.
8. **Agent table labels (S9).** `Input` → `Uncached in`, `Cached` → `Cache read`, a `title` on every column;
   a `Total in` column = input + cached + cache write.

**P3**

9. **Sorting and a date filter in the list (S2).** **[server]** `sessions/list` `sort`, `from`, `to`.
10. **The log line as a link (S7).** **[server]**/shell: `open` for absolute paths outside the repository
    (now `FileLocation.file` is a path in the repository); then `S1.jsonl:10` becomes a `SourceLink`. Links to
    nodes in the row go through `nodeDisplayName` (`MCP server tracker`).

### First run (no sessions)

**P2**

1. On Overview, when `coverage.sessions === 0`, the `Coverage` tile in the Health strip becomes a call to
   action: `No sessions yet — Import logs` (the shared import, see shared P1, item 2). The same `Empty` in
   Coverage stays.
2. A `Get started` card at the top of Overview until the steps are done (the flags come from the data, not
   from the store): `1. Import session logs` (sessions > 0), `2. Set a context budget` (there is at least one
   `threshold`; leads to Context with the snippet), `3. Review drift` (if there are ≥ 2 vendors). The
   `Dismiss` button hides the card for the UI session.

## Changes that need the server or the protocol

| #   | What                                                                                                          | Where                      | What for            |
| --- | ------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------- |
| 1   | The vendor in the `message` of `trace/unknown-component` findings, the correct number instead of `session(s)` | engine, trace findings     | O4, X7              |
| 2   | Recommendation without `--user`                                                                               | engine                     | O5                  |
| 3   | `eventIndex` on the session examples in trace findings                                                        | engine, `Finding.sessions` | jump to the event   |
| 4   | `minSessions` in the response of `coverage/get`/`workspace/overview` (trivial)                                | server                     | caption in Coverage |
| 5   | Implicit edges (`canDelegate`, `canInvoke`, `matches`)                                                        | adapters                   | G1                  |
| 6   | Observed context per agent (first call, peak)                                                                 | server, `context/get`      | C1                  |
| 7   | Outcomes in `SessionDetail.counts` (denied, failed, hook block)                                               | server                     | Sessions P1         |
| 8   | `errors`, `subagents`, `peakContext`, `unbound` in `SessionSummary`                                           | store, server              | S1                  |
| 9   | `text` in `sessions/events`; `sort`, `from`, `to` in `sessions/list`                                          | server                     | search, S2          |
| 10  | `workspace/open` for the browser; `open` of absolute log paths in the shell                                   | server, shells/vscode      | X3, S7              |

## Notes for the UI design (black theme with red neon)

- **Red is taken by errors.** If the brand accent is neon red (active tab, focus, primary buttons), the
  `error` level must differ by more than color: the icon and the word `ERROR` are already there (`Level`), add
  a fill or an icon to the row; warn is amber, info is neutral or light blue. The `Import logs` button and an
  error row must not look the same.
- **The specification requires the theme to follow the IDE.** It makes sense to make the black and red
  palette the default values for the browser (`daedalyze ui`) and for the dark theme without `--vscode-*`,
  and in VS Code to change only the accent tokens (`--dz-focus`, `--dz-button`, the active tab), keeping the
  background and text of the IDE.
- Neon is good for 1–2 elements on a screen: the active tab, the focus ring, the selected graph node, the
  Health strip. A glow on every card would destroy the hierarchy from Overview P1.
- The colors of kinds (`KIND_COLOR`) and events (`TYPE_COLOR`) carry meaning: when the palette changes, the
  red `chart-5` (MCP server) must not coincide with the accent or with `error`.
- The focus ring is 2 px, contrast to the background ≥ 3:1 (WCAG 2.2 Focus Appearance).
