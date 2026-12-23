# Implementation log

Interim results by phase of the specification. Each entry says what was done, how it was checked,
the decisions and deviations from the plan, and what is left. New entries are added at the top.

## State as of 2026-12-24

Phase 0 is closed. Phase 1 is closed. Phase 2: steps 1–4 are done; steps 5 and
6 are done in code and checked with a real run on Claude Code (Codex is waiting for a key with quota);
step 7 is done and checked with real calls on Claude Code; steps 8 and 9 are done and checked; step 10
is done. The phase criterion is met on Claude Code (repeatability, cost cap); runs on Codex are
missing. The technical debt listed so far is closed. `pnpm check`: 832 tests,
26 Biome warnings. The code is in a public GitHub repository, branch `main`; releases 0.1.0
and 0.1.1 are published to npm, extension 0.1.1 to the VS Code Marketplace
and Open VSX, plugin 0.1.1 to the JetBrains Marketplace.

### Open checks

The phase 1 criterion (`trace import` and `coverage` on a real workspace) was met on 2026-12-20.
These items cannot be closed by tests in the repository: they need real data, money, accounts
or a manual check. `[maint.]` means the maintainer does it, `[together]` means the maintainer's
decision is needed and the work then continues here.

| #   | Check                                                                                                                                                   | Who      | From               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------ |
| C1  | First real run: Claude Code passed on 2026-12-22 (score 1.00, $0.09, the MCP mock is bound to the harness). Left: Codex, needs an OpenAI key with quota | together | Phase 2, steps 5–6 |
| C2  | `dataset grade` on a real session: a scenario in `.daedalyze/scenarios/` of the maintainer's own repository                                             | maint.   | Phase 2, step 2    |
| C3  | `dataset mine` on real logs: quality of the proposals, secret redaction                                                                                 | maint.   | Phase 2, step 3    |
| C4  | Re-import of Codex 0.166 sessions after the prompt fix: session `01a1a6fb…` should have 3 prompts                                                       | maint.   | Phase 1            |
| C5  | `Ctrl+K` in the VS Code panel reaches the palette and is not intercepted by an editor chord                                                             | maint.   | Phase 1, step 7    |
| C7  | Codex semantics (layers, project trust) compared with an installed Codex, not only with the documentation                                               | together | Phase 0            |
| C8  | The Fix window inside VS Code and a JetBrains IDE: `F`, `Ctrl+Enter`, `Esc`, the queue after writing                                                    | maint.   | M2, step 3         |

### Publishing (needs the maintainer's accounts)

- Open VSX: 0.1.1 is public in the verified namespace `daedalyze`, trusted publishing is set up. Left:
  the first release through it.
- JetBrains Marketplace: 0.1.1 is approved and public, with screenshots; the `JETBRAINS_TOKEN` secret is
  set. Left: the first upload by the release workflow.

### Technical debt (can be done without the maintainer)

- Claude Code: managed settings that are not files, `allowedMcpServers`/`deniedMcpServers`.
- Codex: the user layer except plugins, managed requirements, `.codex/` of intermediate directories.

## Phase 2. Order of work

The phase contents come from the "Roadmap" section of the specification. The order: first what works
without model calls and without executing agents, then the runner, then everything that costs money.

| #   | Step                                                                                                                                                                           | Model  | State                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ------------------------------------------- |
| 1   | Scenario format, datasets in `.daedalyze/scenarios/`, `dataset validate`                                                                                                       | no     | Done                                        |
| 2   | Deterministic graders over the trace: `tool_used`, `tool_order`, `skill_invoked`, `agent_spawned`, `hook_fired`, `instruction_loaded`, `regex`, `file_exists`, `budget`, `not` | no     | Done                                        |
| 3   | `dataset import` (JSONL, CSV) and `dataset mine` (prompts from logs, duplicates, secret redaction, confirmation)                                                               | no     | Done                                        |
| 4   | Runner core: copy of the repository, run plan, cost estimate, `--max-cost`, N runs, results in the store; checked on a fake vendor                                             | no     | Done                                        |
| 5   | Claude Code and Codex drivers in Docker: headless launch, `allow_tools`, closed network, environment allowlist, trust confirmation                                             | yes    | Done; on Codex waiting for a key with quota |
| 6   | MCP mocks: responses from a file or from a recording of a past call                                                                                                            | yes    | Done; on Codex waiting for a key with quota |
| 7   | The `judge` grader (three votes, pinned model) and `dataset generate`                                                                                                          | yes    | Done                                        |
| 8   | Rule checks in `.daedalyze/rules/` and rule statuses                                                                                                                           | partly | Done, checked with a real `suggest`         |
| 9   | Selective ablation: a component is disabled in the copy of the repository                                                                                                      | yes    | Done, checked with a real run               |
| 10  | "Scenario × component" coverage report, vendor comparison; the Tests and Rules screens                                                                                         | no     | Done                                        |

Phase criterion: a repeated run of the same dataset gives rates within the set spread; the cost cap
stops a run; scenarios execute on Claude Code and Codex.

Decisions at the start:

- The code of the phase goes into a new package, `packages/runner` (scenarios, graders, runner,
  ablation), as in the repository layout of the specification. It depends only on `ir` and `adapter-kit`.
- Traces do not store tool arguments (only a digest and paths). On imported logs, a grader with an
  argument pattern (`Bash(npm test *)`) gives "unknown", not "failed". For its own runs the runner
  keeps the arguments in memory while grading and does not save them.
- The development machine has Docker 29, Claude Code 2.1 and Codex 0.166: the sandbox is built on a
  container, as the specification requires. The first real runs (step 5) cost money and start only
  after the maintainer confirms.
- The `script` grader (user code) is postponed until the specification's open question about
  isolation is answered.

## Phase 1. Order of work

The phase contents come from the "Roadmap" section of the specification, in the order listed there:

| #   | Step                                              | State                                      |
| --- | ------------------------------------------------- | ------------------------------------------ |
| 1   | `importTrace` for Claude Code                     | Done, on a synthetic fixture               |
| 2   | `importTrace` for Codex                           | Done, on a synthetic fixture               |
| 3   | Store                                             | Done: `packages/store`, `node:sqlite`      |
| 4   | Binding of the config to traces; `coverage`       | Done: `bindEvents`, `coverage`, CLI        |
| 5   | `budget --base`, `drift`                          | Done                                       |
| 6   | Server                                            | Done: `packages/server`, `daedalyze serve` |
| 7   | VS Code extension and web UI ("Loadout" redesign) | Done except for publishing                 |
| 8   | GitHub Action                                     | Done: `action/`, `daedalyze report`        |

Phase criterion: on a real harness the report shows unused components based on the logs; the
extension is published to the VS Code Marketplace and OpenVSX.

## Phase 0. Order of work

The order from the "Roadmap" section of the specification:

| #   | Step                                                          | State                         |
| --- | ------------------------------------------------------------- | ----------------------------- |
| 1   | `parse` for Claude Code and Codex on a shared test repository | Done (scaffold)               |
| 2   | IR schema and conformance fixtures                            | Done, IR 0.2.0                |
| 3   | Vendor `resolveContext` and the static budget                 | Done                          |
| 4   | Basic lint without model calls                                | Done: 10 rules, SARIF         |
| 5   | The `daedalyze` CLI: `scan`, `lint`, `budget`, `graph`        | Done, without `budget --base` |

Phase criterion: both adapters pass conformance on the shared fixtures; the second adapter did not
require incompatible IR changes; the packages are published to npm.

All five steps of phase 0 are closed. Two things are missing for the phase criterion: publishing to
npm (the packages need a build) and a run on the user's workspace.

---

## 2026-12-24. M6, step 2: the commands in a terminal

- `packages/cli/src/views.ts`: a terminal layout for `scan`, `lint`, `budget` (with `--base`), `drift` and
  `coverage`; `page.ts` holds what the screens share. The plain text of these commands is unchanged and
  goes to files and pipes. `dz ui` shows the compact logo.
- Not styled yet: `coverage --source runs`, `edit`, `live`, `trace`, `run`, `rules`, `runs`, `report`.
- Checked: tests in both layouts (facts, exit codes, JSON, 60 and 80 columns); every screen in a Windows
  pseudoterminal (ConPTY), with `NO_COLOR` too. About 2 s per command from the sources.
- Not checked: terminals of macOS and Linux, and Windows consoles without 256 colours.
- M6 is done.

## 2026-12-24. M6, step 1: the start screen of `dz`

- `packages/cli/src/summary.ts`: `dz` alone in a terminal. `banner.ts` holds the logo (large and compact),
  `style.ts` colours, wrapping and the shares of the bar. `IO.terminal` tells a terminal from a pipe.
- A store that does not exist is replaced by one in memory, so that nothing is created.
- Under `npx` the commands are written as `npx @daedalyze/cli`: there is no `dz` afterwards.
- Checked: tests for two vendors, a healthy repository, none, a pipe, 30 to 80 columns, colours, control
  characters in a config; the coloured output rendered in Chrome.
- Left: a real terminal, README and `docs/CLI.md`, the pull request (step 2). The other commands have no
  colours yet.

## 2026-12-24. The release workflow in jobs with separate rights

- `release.yml` was one job, so dependencies and tests ran with the right to publish. Now `check`, `build` and
  `jetbrains` only read; `npm`, `vscode-marketplaces`, `jetbrains-marketplace` and `github` publish, each with
  its own rights. The table is in `RELEASE.md`.
- `release:publish --packed` publishes ready tarballs and runs on Node.js alone, without `node_modules`.
- The packages are installed and run (`smoke:packages`) before anything is published.
- All actions are pinned by commit, npm by version. The release uses no caches.
- Not checked: the workflow as a whole, it runs only on a tag. An `-rc` tag covers everything except the
  marketplaces.

## 2026-12-24. Plugin on the JetBrains Marketplace

- Plugin 0.1.1 is approved and public: https://plugins.jetbrains.com/plugin/37673-daedalyze. Checked through
  the public API: not hidden, found by the search, the `.zip` downloads.
- The README links to it instead of the build from the sources.

Left: the upload step of the workflow has not run yet; the next release is its first check.

## 2026-12-24. At most 10 test workers; check C6 is closed

- `vitest.config.ts`: `maxWorkers` is at most 10. On a machine with 28 threads the default made 6 to 21
  tests time out at 5 s, and the run took 43 s; with 10 workers all pass in 16 s.
- C6 (the action on a real GitHub repository) is closed by the `harness` job of pull request #19: the
  comment was posted and the findings reached code scanning.

## 2026-12-24. M4, step 3: checked against a real server. M4 is done

- `daedalyze serve` on a copy of `fixtures/basic` with its own home and cache, driven by keyboard in
  headless Chrome at 420 px: import from the block, the queue, dismissing every row, a page reload; and
  a repository with one instruction file.
- Fixed: closing a drawer whose opener is gone (its findings were dismissed in it) lost the focus; it goes
  to the heading of the screen.
- Not checked: the block inside VS Code and a JetBrains IDE (with C8).

## 2026-12-24. M4, step 2: "What matters now" on Context

- `screens/context/Highlights.tsx` above the header of the agent, in place of the short queue that only
  windows below 1180 px showed. The "To fix" tile, the bar and the full queue stay.
- `openQueueAt(codes, level)`: opens the queue (rail or drawer) and focuses the row of the statement.
- Texts: a budget names its agent and vendor, a single unused component its name; several findings of one
  kind are said in one phrase.
- Fixed: `Button` dropped `aria-describedby` without a type error; the not-found page was affected too.
- Checked: tests of the block; the demo in headless Chrome by keyboard at 1400 and 420 px (every button,
  the focus after it, Esc from the drawer); nothing sticks out at 420 px.
- Left: the check against a real server and the pull request (step 3).

## 2026-12-24. M4, step 1: the ranking of "What matters now"

- `packages/server/src/highlights.ts`: `highlights(input)` turns findings, the newest session and rule
  statuses into one to five statements with a target. Pure, exported as `@daedalyze/server/highlights`;
  nothing shows it yet.
- Fixed: a dismissed finding came back after an import, because the key held the counts of its message.
  Kept dismissals are converted on load (`dismissalKey`).
- `Finding.searched`: the sessions a never-used component was looked for in. A new optional field.
- Deviation from the backlog: hooks are judged over all sessions, by `trace/hook-blocks`; the totals of a
  session do not count blocked hook runs.
- Checked: tests for no sessions, a healthy and a troubled harness, unknown sizes and two vendors.
- Left: the block on the Context screen (step 2), the check in a browser (step 3).

## 2026-12-24. CI: one required check, installed packages, the action on this repository

- `ci-ok` in `ci.yml` passes only when every other job does. It is the check to require in the rules of
  `main`; the matrix can change without touching the rules.
- Runs on `main` no longer cancel each other: the merges of #14 and #15 were left without a full run.
- `release:publish --dry-run` packs versions that are already in the registry. It used to skip them, so
  between releases the CI step checked nothing.
- `pnpm smoke:packages`: installs the tarballs into an empty project with npm, imports every package, runs
  both commands and a report on `fixtures/basic`.
- The `harness` job runs `./action` on this repository.
- `action/action.yml`: `setup-node@v7`, `upload-sarif@v4`. Dependabot now watches `/action` too.

The rules of `main` require `ci-ok` since the merge.

## 2026-12-24. M2, step 5: references of custom sources. M2 is done

- New patch operation `relink {id, field, from, to}`. The `custom` adapter takes it for the frontmatter of
  Markdown files and refuses every other change; the vendors' adapters refuse it.
- The adapter says which kinds a field may name (`ext.unresolvedKinds`). The shape of the IR is the same,
  so `IR_SCHEMA_VERSION` stays; three golden files gained the field.
- The fix is `mechanical`: the one name of a fitting kind that is a typo away. Versions (`v1`, `v2`), names
  under four letters and names listed already are not guessed at.
- Only the name is replaced, in its own quotes; comments and line ends stay. The metadata is read again
  and compared, so aliases and entries with several names are refused.
- Checked: tests per notation; the fix applied through the preview, with Windows line ends; `dz lint --fix`
  on a temporary layout with two misspelt names. References in YAML, JSON and TOML files get no fix.

## 2026-12-24. M2, step 4: `dz lint --fix`

- All `mechanical` fixes of lint findings become one patch, shown and confirmed as in `dz edit`
  (`previewAndWrite`, now shared). Fixes that do not go together are left for the next run.
- Findings whose fix needs a decision are counted on stderr. Never-used components are not touched:
  `lint` does not read logs.
- Checked: two nested files at once, the wrong and the right id, JSON, nothing to fix, misuse of options.
- Left: step 5, references of custom sources.

## 2026-12-24. M2, step 3: the preview window

- **Fix** in the Fix queue and on the component page, key `F`: `FixDialog.tsx`, one modal window mounted
  by the App. It sends `edit/apply` only with the id of the preview on screen. A stale preview is made
  again and has to be confirmed again. After removing a component its page goes back.
- The VS Code panel may now call `edit/preview` and `edit/apply`; the JetBrains panel relays every method.
- `visible` (control and direction characters written out) moved from the CLI to the server package;
  the diff in the UI uses it too.
- `test/data/basic.json` was recorded again: it gains `edit/preview` and fields the server has had for a
  while (`eventIndex`, importer 5).
- Checked: DOM tests; the built UI in headless Chrome against a real server on a copy of the fixture,
  keyboard only: a description typed and written, a skill removed, a file changed while the preview was
  open, `Esc`, a 420 px panel. Not checked by hand: the window inside VS Code and a JetBrains IDE.
- The online demo has no finding with a fix in its plain recording; `?sample=dead` has one. Writing in
  the demo answers that it shows sample data.
- Left: steps 4 and 5.

## 2026-12-23. M2, step 2: removal of never-used components, fixes in `findings/list`

- `trace/never-used` says in how many sessions it looked (`searched`). From 20 on, a skill, agent,
  command or MCP server gets a removal as a fix of kind `choice`.
- `fixesFor` (server) asks the adapter whether it accepts each patch, without writing; only accepted
  ones reach `Finding.fixes`. Answers are kept until the harness is loaded again. A new optional
  field, so `PROTOCOL_VERSION` stays.
- Links are followed: a file read by two vendors, directly or through a link, is not removed, and a
  second path to one file is not taken for a second copy of a rule.
- Checked: 20 imported sessions, removal of a skill and of an MCP server through the preview; the
  finding is gone from `findings/list` without a manual reload. With 19 sessions, for hooks and for a
  skill linked into another vendor's directory there is no fix.
- Left: steps 3–5.

## 2026-12-23. M2, step 1: fixes of a duplicated rule and a missing description

- `packages/engine/src/fixes.ts`: `fixer(ir)` gives the fixes of a finding (`FindingFix`: title, kind,
  patch, input), `fixPatch` puts in what the user typed. Works on the findings of any source; nothing
  shows them yet.
- A duplicated rule: a copy can go only if another one of the same vendor covers it. Which directory
  a file speaks for is read from its path: dot directories count as the directory that holds them.
  A file shared by two vendors keeps the rule until both have another copy.
- Checked: unit tests of the conditions; tests that apply each fix to files through the preview, for
  Claude Code and Codex, and check that the finding is gone and no `error` is new.
- Decisions: 20 sessions for offering the removal of a never-used component; `custom` will get one
  narrow write, a name in a reference list of Markdown metadata, because only that adapter reports
  unresolved references.
- Known limit: a rule written twice in one file is one node, so after its removal the finding stays
  with the second copy.
- Left: steps 2–5 (never used and the server, the preview window, `dz lint --fix`, references).

## 2026-12-23. M1, step 5: the preview, `edit/preview`, `edit/apply`, `dz edit`

- `server/src/edit.ts`: a patch becomes a preview with diffs, components, lint and drift findings and the
  budget; `applyEdit` works the patch out again and writes it only if the id is the same.
- `dz edit` asks in a terminal and takes `--confirm <id>` in a script. There is no way to write without
  a preview. Control and direction characters of the shown text are made visible.
- Deviation from the plan: the preview does not copy the repository, which is slow on Windows.
  `withChanges` in `adapter-kit` lays the changes over what the adapters read. The conformance suite
  compares this with a parse after a real write, for every edit of the fixtures.
- The warning about uncommitted files compares the text with the blob of `HEAD`; `git status` is not used,
  because it can start the filters of a foreign repository.
- Moved from `cli` to `server`: `compareFindings`, `budgetDelta` and the git helper.
- VS Code does not pass the two methods on yet; the button and the preview in the UI are M2.
- Not checked: a session of Claude Code or Codex with files written by the tool; Linux and macOS, until CI.

## 2026-12-23. M1, step 4: new components, removal from config.toml

- `create` works in both adapters: instructions, rules, skills, agents, and commands in Claude Code. The name
  of an instruction is its path, as in the IR. A rule goes below the last rule of its instruction. Nothing
  is overwritten: an existing file or name is refused, and so is a name that is not safe as a file name.
- Hooks and MCP servers can be removed from Codex `config.toml`, and MCP servers from `.mcp.json`. A group of
  hooks goes with its last hook. Comments above a removed table stay. What is written in an inline table or
  array is refused.
- The backlog also named agents in `config.toml`. The adapter does not read such agents, only
  `.codex/agents/*.toml`, so there is nothing to remove; reading them is a separate task.
- MCP servers of the local scope are kept in `~/.claude.json`; they are refused as outside the repository.
- `capabilities.write` is true for Claude Code and Codex.
- Left in M1: the preview, the server methods and `dz edit`.

## 2026-12-23. M1, step 3: texts and fields

- `setText` and `setField` work in both adapters. Claude Code: the text of rules, instructions, skills,
  agents and commands; `description`, `model`, the `tools` of an agent, the `paths` of a rules file.
  Codex: the text of rules, instructions, skills and agents, the `description` of skills and agents,
  the `model` of an agent.
- `adapter-kit/src/metadata.ts` edits frontmatter in place: comments, quotes and the style of lists stay.
  `adapter-codex/src/toml.ts` finds TOML statements with a scanner of its own. Every edit is parsed again
  and refused when anything else would read differently.
- Refused with a reason, among others: a comment inside the replaced value, invalid YAML, deleting a
  description the vendor needs, two operations on the same lines, `allowed-tools` as a list of tools
  (it grants permissions).
- `writeConformanceSuite`: parse, write and parse again on every component of the fixtures with a harness
  of the vendor, with LF and CRLF. A value that is already there changes no file.
- A rule gets a new id with a new text, because its id is a digest of the text. In `strict` mode a text
  that no longer reads as a requirement is not a rule any more; the preview will show both.
- Removing `CLAUDE.md` makes Claude Code read `AGENTS.md`: such an ablation compares two instructions.
- Left: `capabilities.write` stays false until `create` works.

## 2026-12-23. M1, step 2: safe writing

- `adapter-kit/src/apply.ts`: `resolveEdits` works out what every file holds before and after,
  `changesDigest` identifies that, `writeChanges` writes all of it or nothing. Nothing in the product
  writes to the real harness yet; ablation uses the same code on its copy.
- Refused: a path that leaves the repository, also through a link; anything of `.git`; a file that is not
  UTF-8; one file under two names; a file that changed after the preview.
- A text behind a link is edited in the target. Deleting a link, or a skill whose directory is a link,
  removes the link only.
- Line endings: new lines take the ending used at their place. JSON edits are narrowed to the lines that
  differ, so the rest of a file with mixed endings stays.
- A failed step undoes the earlier ones. If a file was saved by somebody else in between, it is not
  overwritten, and the error names it. Directories left empty by a deletion are removed, as git does.
- Found and fixed: the copy for runs took absolute links as they were, so in the copy they led to the
  original files, or to the scenarios in `.daedalyze`. On Windows without the right to create symlinks
  a repository with a junction could not be copied at all.
- Left: a power failure in the middle can leave a part of the change; the warning about uncommitted files
  comes with the preview.

## 2026-12-23. M1, step 1: the write contract

- `SPEC.md`, "Editing": the operations of the first version and how a patch reaches the disk.
- `adapter.write` returns the edits or a list of refusals, one per operation, instead of throwing.
  The contract has `setText`, `setField` and `create` next to `remove`; both adapters refuse them so far.
- `FileEdit` can create a file (never over an existing one) and insert lines with an empty range.
- Ablation uses the new result; its behaviour is the same.
- Decision: `setField` uses the names of the IR, not those of the vendor, so that fixes (M2) and
  `dz optimize` (M3) work for every vendor. Hooks and MCP servers are not created by a patch in M1.
- Left in M1: safe writing (digests, rollback, links, line endings); `setText` and `setField`; `create`
  and removal from `config.toml`; the preview, the server methods and `dz edit`.

## 2026-12-23. Extension on Open VSX

- Extension 0.1.1 is public on Open VSX and the namespace `daedalyze` is verified (claim
  EclipseFdn/open-vsx.org#17788). Checked through the public API: `verified: true`, downloadable.
- The maintainer added the trusted publisher; the repository variable `OVSX_PUBLISH` is `true`, there is
  no `OVSX_PAT` secret.
- The README links to Open VSX for Cursor, Windsurf and VSCodium instead of the `.vsix`.

Left: the trusted publishing step has not run yet; the next release is its first check.

## 2026-12-23. Claude Code reads AGENTS.md

- `AGENTS.md` and `.claude/AGENTS.md` are read when there is no `CLAUDE.md`, with imports, nested directories
  and the `instructionFiles` setting of the user and managed settings. Semantics from the documentation, not
  checked in a session; a session of a version before 2.1.277 does not read them.
- Decision: a repository with `AGENTS.md` only is detected for Claude Code, but as `borrowed`. Otherwise every
  Codex repository would get a list of what is "missing" in Claude Code, and `dz run` would start paid runs on
  a second vendor.
- The test of a `CLAUDE.md` that is a link to `AGENTS.md` is skipped on Windows, where file links need rights.

## 2026-12-23. Neutral sources next to vendors: imports, links, copies (I10)

- Trying generated, linked, imported and overlapping harnesses through the CLI showed gaps in the vendor
  adapters: `@path` imports were missing from the Claude Code budget, linked skills and rules were invisible.
- Claude Code: `@path` imports are modelled, links to skills and rules are followed. Codex: links to skill
  folders are followed. Semantics from the documentation, not checked in a session. Links to agents and
  commands of Claude Code are not documented, so they are reported and not read.
- `dead/unreferenced-instructed` spares a source whose copy, file or rules a vendor loads by itself.
- Coverage: a read of a file with several `instructed` components counts for each of them.
- Decision: a file read by a custom source and by a vendor stays two nodes. Merging them would make
  `drift` report the component as missing on one side.
- Budgets of repositories with imports grow, because they were understated before.

## 2026-12-23. README as a front page

- The README shows what the tool does, with screenshots; the reference moved to `CLI.md`, `TESTING.md`,
  `ADAPTERS.md` and `PRIVACY.md`, the fixtures and the other commands to `CONTRIBUTING.md`.
- The images in `docs/assets/screens/` come from the demo UI (made-up data, no real repository). Live
  is marked as not released yet: remove the note with the next release.
- The demo UI is published to GitHub Pages from `main` (`.github/workflows/pages.yml`). In it the browser's
  Back works, and importing logs says that the data is a sample.
- Left: after the first deployment set the repository's homepage to the demo; upload
  `docs/assets/social-preview.png` in the repository settings (GitHub has no API for it).

## 2026-12-23. Custom sources: data formats, hooks and MCP servers (I10)

- Entities in YAML, JSON (with comments) and TOML; `entries` for several in one file; nested fields such as
  `meta.role`; the kinds `hook` and `mcpServer`. The IR did not change.
- Decision: hooks and MCP servers of a custom harness are `load: "never"`. Nothing starts them by itself;
  what takes effect is the vendor file made from them.
- Decision: documents and instructions in a data format stay opaque unless the config maps something in
  them, so existing configs give the same IR (the golden files did not change).
- `linkReferences`: a mention of a file with several `instructed` nodes links to all of them. Running the CLI
  on the new fixture showed the need: agents next to a hook were reported as never pointed at.
- New fixture `custom-data`, guide `custom-harness.md`.
- Left in I10: the scenarios not checked yet (generated files, several vendors, the user layer, drift,
  coverage and ablation), one file read by two adapters, which vendors use a source.

## 2026-12-23. Findings for what a source leaves out (I10)

- New optional adapter method `diagnose`, called also when `detect` finds nothing. The IR did not change.
- Four lint rules: `sources/nothing-matched`, `sources/invalid-metadata`, `sources/unread-link` (warn) and
  `sources/undeclared-directory` (info). They can be configured like the others and reach the CLI, SARIF,
  the report and the Fix queue. Config findings point at the line of the glob.
- `LintFinding.nodeId` is optional now: an empty glob has no node.
- Decision: an undeclared directory is a top-level dot directory or `ai/` with Markdown in `agents`,
  `skills`, `rules` and the like. Directories of known tools and code such as `src/agents` are left out.
- Checked with tests on temporary repositories and through the CLI; the new findings were not looked at in
  the UI by hand.
- Left: broken YAML in the files of Claude Code and Codex is still silent. Next in I10: nested fields,
  YAML, TOML and JSON entities, hooks and MCP servers.

## 2026-12-23. Custom adapter: defects of I10

- `root` and `index.file` outside the repository are a `ConfigError`. `walkLinked` and `leavesRepo` in
  `adapter-kit` check real paths: links inside the repository are followed, links out of it are not read.
- A skill in `<name>/SKILL.md` without `name` is called after its directory. This changes the ids of such
  skills (`SKILL` before).
- Edge lists accept relative paths and objects; an entry that cannot be read is listed in `ext.unresolved`.
- A byte order mark no longer hides the frontmatter. Only the `custom` adapter strips it: how Claude Code
  and Codex treat one is not checked.
- Tests: the fixture `custom-layouts` and temporary repositories for links and paths outside.
- Left in I10: other file formats, hooks and MCP servers, the scenarios not
  checked yet.

## 2026-12-23. Vendor order and a check of custom harnesses

- Decided: a Cursor adapter joins the base set. Order: Codex, custom harnesses, Copilot CLI, Cursor,
  OpenCode (`BACKLOG.md`, I7, I10–I12, N5). The open question in `SPEC.md` is closed.
- The `custom` adapter was run on 20 unusual layouts in temporary repositories. Most gaps are silent: lost
  metadata, wrong names, empty sources; `root: ../shared` reads outside the repository. The results are
  in I10.
- Only documentation changed in this step.

## 2026-12-23. Time limits of tests in CI

- On the Intel macOS machine, 2 of 7 finished runs failed, both on `main`: tests that take 2 s in a good
  run went over the 5 s limit, and the hostile text test of `callText` over its own 2 s.
- `vitest.config.ts`: 20 s for a test in CI, still 5 s locally. `call-text.test.ts`: 10 s instead of 2.

## 2026-12-23. Technical debt: managed layer, Codex plugins, overrides, event search

### What was done

- **Managed layer of Claude Code.** `RepoRef.managedDirs`, `HarnessAdapter.managedDir`, files shown as
  `managed:<vendor>/…`. CLAUDE.md, skills, agents, managed settings with their drop-in directory,
  `managed-mcp.json`, and the policies that switch off components of other layers. Read with `--user`.
- **Codex plugins**: the `[plugins]` tables, installed copies, manifests, skills, MCP servers, hooks.
- **`overrides` edges** in both adapters. A losing node is `load: "never"`, so it leaves the context
  totals, and a logged use binds to the node that loads.
- **`text` in `sessions/events`.** The search on the session page covers the whole session; before, the
  page searched the first 5,000 events itself. The matching is `event-search.ts` of the server, which
  the demo and the UI tests use too.
- **`eventIndex` in trace findings.** A session link in the Fix queue opens the event the finding is about.
- **Files from the browser.** Settings → "Open files in": a link of the chosen editor. By default a click
  still copies the path.

### How it was checked

- New fixtures `managed` and `codex-plugins` with golden files and decoy secrets that must not appear in
  them; the golden files of the other fixtures did not change. `pnpm check`, `pnpm build`,
  `pnpm build:packages`.
- Not checked: a real managed deployment, an installed Codex with plugins (C7), the editor links in a
  browser with the editors installed.

### Decisions

- **No `workspace/open`.** The server would have to start an editor: on Windows that goes through a shell,
  and file names come from a foreign repository. The browser follows the link and asks the user.
- **Codex semantics from its sources**, as the documentation does not say where plugins are installed or
  which version is used.
- **The IR schema did not change**: `overrides`, the `managed` layer and `load: "never"` were in it already.

## 2026-12-23. Repository cleanup

- Removed: `docs/TASKS.md` (the phase 0 tasks, all done) and `docs/design/ux-audit.md` (a one-time
  audit; its open items are in "Technical debt"). Older entries below still name them; the texts are
  in the git history.
- Removed from `docs/assets/`: the favicon, `pluginIcon*` and the 256 px VS Code icon. They were
  byte-for-byte copies of the files in `packages/ui/public/`, `shells/jetbrains` and `shells/vscode/media/`.
- `.gitignore` also covers secrets (`.env`), logs, personal editor and agent settings. Fixtures are
  exempt from these patterns.

## 2026-12-23. CI on macOS runs on an Intel machine

- On 2026-12-22 and 23, 8 of 13 `check (macos-latest)` jobs were cancelled after 15 minutes without
  running a step: GitHub had no free macOS arm64 machine. The code was not the cause.
- `.github/workflows/ci.yml`: `macos-26-intel` instead of `macos-latest`. The cost: CI does not test on
  Apple Silicon. Return to `macos-latest` when GitHub has enough arm64 machines.

## 2026-12-23. Documentation in English

- `docs/SPEC.md`, `docs/PROGRESS.md`, `docs/TASKS.md` and `docs/design/*.md` are translated from Russian;
  the other Markdown files were already in English. The Russian text is in the git history. The open
  checks П1–П7 are now C1–C7.
- Russian stays only where it is data: the words that rule selection matches on.
- The "Stack and repository layout" table in the specification, split in two by a list, is whole again.
- Checked: headings, lists, tables, inline code, numbers and links compared with the originals by a
  script; `pnpm check`.

## 2026-12-23. JetBrains plugin and Open VSX preparation

The JetBrains shell belongs to phase 4; it was done earlier at the maintainer's request. The workflow
builder (blueprints, canvas) has not been started.

### What was done

- `shells/jetbrains/` (Kotlin, IntelliJ Platform Gradle Plugin 2.20.1, IDE 2025.3.1+): a window with the
  web UI on JCEF, an inspection with findings, log import with progress and cancellation, re-reading on
  file changes, settings (theme, user layer, path to Node), server restart after a crash.
- UI: the `jetbrains` host, the `settings` and `palette` messages; the `ide` theme takes the IDE colors
  through the same `--vscode-*` variables.
- The plugin version (`gradle.properties`) changes together with the others; a test checks this.
- Release: the `.vsix` and `.zip` are built before the npm publish and are always attached to the GitHub
  release. Open VSX goes by token or trusted publishing, with `ovsx` pinned in the dependencies; JetBrains
  Marketplace goes by `JETBRAINS_TOKEN`. Re-running a release does not fail on an existing GitHub release.
- CI: the `jetbrains` job (tests, Node download, build, Plugin Verifier).

### How it was checked

- Plugin tests: the protocol, the process on the real server bundle (errors, crash, broken `config.yaml`,
  stop), paths, the inspection in text and Markdown, the Node download.
- Live IDEA 2025.3.1 on Windows: the panel, dark theme colors, import, the palette, opening a file from the
  panel, blocking of external navigation and network, restart of a killed server, a finding disappearing
  after an edit.
- Plugin Verifier: compatible with 2025.3.1 and 2026.3.2.

### Decisions and deviations from the spec

- Instead of a separate engine binary, Node from `PATH` or a downloaded one: a 3.5 MB archive instead of
  a build for each platform. The specification is updated.
- The lower bound is 2025.3.1: since 2026.2 JCEF is a separate plugin, and the module to depend on,
  `com.intellij.modules.jcef`, appeared in this version.

### What is left

- Open VSX account, JetBrains Marketplace approval (`docs/RELEASE.md`), screenshots for the pages.
- Check by hand on macOS and Linux, in the light theme, and `Ctrl+K` from the keyboard.
- The built-in diff will come together with editing (phase 3); there is no native component tree like the
  one in VS Code.

## 2026-12-23. The Daedalyze brand theme instead of Redline

- Redline was reworked and renamed: `redline` → `daedalyze`. The glow, the background hatching, the cut
  corners and the letter-spaced caps are gone; the red, Barlow Condensed, the slant of the logo and the
  component cards on Context stay. Described in `docs/design/daedalyze.md`.
- The row layout (`calm.css`) is now shared by all themes. The whole theme is in `src/brand.css`;
  the "Redline skin" sections in the screens' CSS are removed, and so is the `cut` property of `Panel`.
- The old name `redline` is accepted: a choice saved in the browser, `?theme=`, the VS Code setting.
  It is not in the setting's list of values, so VS Code will underline the old value in settings.json.
- Defaults: `daedalyze` in the web interface, `ide` (the editor's colors) in the IDE extension.
- Not checked: the panel in VS Code itself.

---

## 2026-12-23. The calm look: rows instead of cards

- Review and redesign with the `design-taste-frontend` skill. New file `packages/ui/src/calm.css`:
  Context, the component page, Sessions, Vendors, the agent rail and the fix queue in the `ide`,
  `light` and `dark` themes. The rules are in `docs/design/calm.md`, "Rows instead of cards".
- Markup: column names in Sessions, a keyboard hint under the queue, a square agent emblem (the
  octagon stays in Redline), the list views Details / What-if / Treemap, no word "loadout" in the
  eyebrows and no "Empty slot" in Vendors.
- Fixed: dead weight was blue, like a link; the Sessions text called the blue line red.
- Then the same for the session page and the Usage map (styles only); "Ghost" in the queue and
  on Context is replaced by "Not in config". The timeline grid became visible in the dark theme.
- The structure is left as it is.
- Themes in the spirit of macOS: a new `light` and `dark` palette (also the fallback for `ide`), filled
  buttons and chips, segmented controls with a raised item, a gray pill for the current tab, translucent
  menus and command palette. Redline was not changed. Not checked: high-contrast themes in VS Code itself.

---

## 2026-12-23. Structure: link kinds by color and a new look of the graph

### What was done

- **Links by degree of certainty** (`screens/graph/links.ts`, `relationOf`), color and dash together:
  - `used`: solid orange. Imported sessions went along the link (calls of skills, commands and
    subagents, fired hooks, MCP calls). This includes `used` links that are not in the
    config: the graph did not draw them before, and commands and hooks hung on their own;
  - `set`: solid blue. The config sets it so (loading at start, a reference to a file, plugin contents);
  - `can`: dashed gray with an open arrowhead. The model can invoke or delegate, but sessions
    have not done it yet;
  - a dotted line means the vendor's documentation does not say for sure (it used to be dashed).
- Between two visible nodes there is one line per kind (`ShownLink.strands`), so a collapsed
  group shows both what was invoked and what is possible. The link filter became a legend: the dash and
  the name; without "Used in sessions" a link is shown the way the config describes it.
- **Look of the graph:** a kind icon in the node, a double ring and a number on a group, a filled main
  agent; thin arcs (up to 2.6 px) with a narrow arrowhead gain color toward the target and go around other
  nodes; group regions are smooth shapes without corners or straight sides (`blob`: the support function of
  the hull, smoothed by angle); a dot grid shows pan and zoom; everything else fades smoothly on focus; dots
  run along the used links of the focused node (not with `prefers-reduced-motion`); the tooltip of a line
  says what link it is; when there are many links, the unused ones turn pale.
- **The layout** takes the label widths and the canvas shape into account, moves neighboring groups apart so
  that their regions do not overlap (`partGroups`), and links between vendors barely pull; the view fits the
  regions in full, names included. Selecting an expanded group highlights its contents (everything used to fade).
- The `usage` mode in `hierarchy.ts` and `GraphCanvas.tsx` is removed: the Usage map replaced it.

### How it was checked

- `graph.test.tsx`: link kinds on the `basic` data, the `used` filter, the lines of a collapsed group, the
  tooltip text, labels without overlaps, a region outline without corners, groups that do not overlap, the
  legend as a filter.
- Screenshots: `basic` with logs (light, dark, Redline; focus, group, tooltip) and a synthetic
  harness with 747 items, up to 212 links on screen.

### Decisions

- Three kinds, not a color per type: node colors are already taken by component kinds, and the type is
  visible in the tooltip and in the panel. Orange and blue can be told apart with color blindness, and the
  dash duplicates the color.

## 2026-12-23. The Structure screen (graph) and the Usage map with groups and a heat scale

A graph of the whole harness, not only of its use. The Graph screen of phase 1 was removed in the
"Loadout" redesign: with React Flow and ELK the bundle weighed 2.84 MB, and there were almost no edges
("14 components · 0 links" in the UX audit), because the adapters built only `contains` and `references`.
The first version of this entry (columns by kind in SVG) gave an unreadable mess of links on a real
workspace with hundreds of specification files. So the graph is collapsed into groups. The second version
merged structure and use into one graph with two modes; the usage mode on the graph did not show where the
harness spends tokens and what the sessions invoked. The result: Structure is a graph in the spirit of
Obsidian, and the Usage map is three columns again, but with the same groups and a heat scale.

### What was done

- **The `structure/get` method** (`vendor?`). Agents with their context at start (the main one and the
  subagents), the other components without rules (a file has its number of rules), links. The links of
  agents come from the vendor's context model (`resolveContext` through the budget reports), so
  the vendor semantics stay in the adapter:
  - `loads`: in the agent's context at start, with the part (`full`, `name` for MCP without schemas) and tokens;
  - `canInvoke`: a skill or a command in the list to choose from (`metadata` or `name`);
  - `canDelegate`: a subagent whose description the agent sees.
    Each link has an origin (`computed` or `unknown`: for example, the Claude Code documentation does
    not say whether a subagent sees the list of skills) and a number of uses from the logs. The other
    links are IR edges as they are: `contains` from a plugin, `references`, and for a custom specification
    also `canInvoke`/`canDelegate` between its agents and skills.
  - From the logs: the number of sessions of each agent; agents that are not in the config (`ghost`);
    `used` links for "agent → component" pairs that have uses but no link in the config.
- **The technical debt item "implicit `canDelegate`/`canInvoke` edges in the adapters" is closed in another
  way.** `resolveContext` already computes these links; a copy in the IR would diverge from it. The IR did
  not change.
- **Group hierarchy** (`screens/graph/hierarchy.ts`, shared by both screens): vendor → kind
  (agents, commands, skills, instructions, documents, MCP, hooks, plugins) → folders. The common folder
  prefix of a kind is dropped, a chain of folders with a single subfolder is merged (`a/b`), a folder with
  one file is the file itself, a kind with up to six items has no folders, and the components of a plugin
  are in the group `plugin <name>`. At first, as many groups are expanded (breadth-first from the root) as
  fit into the budget of rows or nodes.
- **The Structure screen** (`#/structure`, `Alt+2`; the old link `tab=graph` leads here):
  - 16 nodes at first; a group expands on a double click, with the arrow in the tree at the left or with the
    button in the panel; the links of a collapsed group are summed into one line per pair of visible nodes;
  - Obsidian look: canvas, a force layout (`screens/graph/sim.ts`: repulsion, springs,
    attraction to the center of the node's own group and, weaker, to the centers of the enclosing groups, no
    overlaps, a deterministic start from the hash of the key), zoom with the wheel, panning, node dragging,
    neighbors highlighted on hover; an expanded group is outlined by a dashed circle with a label;
    the view follows the layout until someone moves it; colors from the `--dz-*` tokens;
  - agents known only from logs are not drawn on the graph;
  - a details panel for a group and for a component, navigation along a link; the group tree at the left and
    the table are the path for the keyboard and screen readers; the canvas is hidden from them; filters:
    layers, link kinds.
- **The Usage map screen** (`#/map`, `Alt+5`): three columns again, agents → components →
  sessions, data from `usage/map` and `structure/get` (the former `context/get` and
  `component/get` calls for each item are not needed):
  - the component column is a tree of groups indented by depth; a group opens and
    closes on a click (`aria-expanded`), with the buttons "Open all" and "Close all"; up to 24 rows at first;
    a closed group is one row that carries the links of everything inside, with the number of items and
    of dead weight;
  - heat scale: blue (least) → green → yellow → red (most),
    logarithmic, separate for the left and the right side; the width grows with the heat too; hot
    links are drawn over cold ones, zero links are gray;
  - "Colour by": Tokens is the tokens that the link brought into contexts over the imported sessions
    (an estimate: tokens at start × the agent's number of sessions, at least one, plus each use of
    a file that is not in the context in full; a subagent call costs its context at
    start), Uses is the number of uses;
  - a row has a value with a color mark, a component has a status (used, DEAD, NEVER, n/a);
    dead weight is dashed; agents known only from logs are labeled "not in config";
  - the arrow keys move across the columns and along the links, hover and focus highlight the links of a node;
    the table has all components with the group path and the value.
- The navigation has seven items again. The shared styles of filters, legend and table are in
  `src/ui/lists.css` (the tests screen uses them too).
- The method was added to the relay of the VS Code extension (`daedalyze.showInGraph` without an item opens
  Structure), to the demo (the `empty` and `dead` modes) and to the snapshot of the UI test data.

### How it was checked

- Server: `views.test.ts` covers the links of agents with uses and origin, the description of items, the
  vendor filter, parameter validation, agents known only from logs and `used` links.
- UI: `graph.test.tsx` covers the order of kinds, the folders of a large harness (300 documents), the initial
  expansion, the summing of links, a layout without overlaps and its determinism; the screen: the tree
  opens and closes groups, the panel of a group and of a component, navigation along a link, `Esc`, the table.
  `map.test.tsx` covers the model (agents, texts and subagents, tokens at start, collapsed sessions,
  statuses), groups and rows, the row that carries the links of a collapsed group, the token estimate
  (`main → code-reviewer`: 18 × 2 at start + 2 calls × 208 = 452), the color scale; the screen: navigation,
  opening and closing of groups, color by tokens and by uses, arrow keys, dead weight and
  the table, filters, the prompt to import. The tests of the UI shell are adjusted to seven items.
- Screenshots through the real server with in-memory stores: `workspace` with `--user`, `basic` with
  imported logs (light and dark themes, both colorings) and a synthetic harness with
  747 items and 707 links (`.ai/` with 600 documents in folders): the graph at start has 16 nodes,
  the map has 24 rows, large groups are collapsed.
- `pnpm check`: 712 tests, 14 old Biome warnings. `action/dist` was not rebuilt:
  the Action does not use the server or the UI.

### Decisions

- Groups by vendor and kind, not by layer: the layer is a filter. Folders follow the file path, with no
  setting.
- Canvas for Structure, not SVG or React Flow: hundreds of nodes without DOM for each one, and the bundle
  does not grow (0.68 MB). The group tree and the table provide accessibility.
- Use is shown in columns, not on the graph: the graph shows neither the flow "agent → component →
  session" nor where the tokens are spent.
- The cost in tokens is an estimate, not a fact: the logs do not say how many tokens a given file brought.
  The scale is logarithmic, otherwise one large file makes the rest blue.
- Hooks have no links to agents: they work outside the model's context; on the map their weight in tokens is 0.

## 2026-12-22. Preparation for publishing 0.1.0

### What was done

- Version 0.1.0 in all packages, the extension, the action and the CLI's `VERSION`. `pnpm release:version`
  (`scripts/set-version.ts`) sets one version everywhere; the test `packages/cli/test/version.test.ts`
  fails if they diverge.
- `repository`, `homepage`, `bugs` in the ten published manifests and in the extension; `keywords`
  in the CLI; `packageManager` in the root.
- READMEs for the nine libraries (the npm page); a link to the repository in the CLI README.
- `pnpm build:packages` copies the root `LICENSE` into each package (the copies are in `.gitignore`):
  npm takes LICENSE only from the package directory. The package list was moved to `scripts/published.ts`.
- `pnpm release:publish` (`scripts/publish-packages.ts`): `pnpm pack` and `npm publish` of the tarball
  in dependency order; versions already published are skipped; `--provenance` in GitHub
  Actions; a version with a suffix goes to the `next` tag.
- `.github/workflows/ci.yml`: `pnpm check` on Ubuntu, Windows and macOS; build, comparison of the
  committed `action/dist` with the sources, `release:publish --dry-run`.
- `.github/workflows/release.yml` on a `vX.Y.Z` tag: check of the tag against the version, check, build,
  npm through trusted publishing, the extension if the secrets are present, the major tag of the action,
  GitHub release. `dependabot.yml` for the versions of actions.
- `docs/RELEASE.md` is rewritten; the action is `@v0`.
- Repository contents for the first version: a README for the user (install from npm, commands
  as `dz …`, status 0.1.0, building from source in the Development section), `CHANGELOG.md`,
  `CONTRIBUTING.md`, `SECURITY.md` (private GitHub reports, the guarantees worth trying to break).

### How it was checked

- `pnpm check`: 73 files, 695 tests.
- The `action/dist` build is deterministic (two builds, one hash), LF, no local paths.
- `pnpm release:publish --dry-run` against the registry: ten tarballs, each with `dist/`, README and
  LICENSE, without `src/`; the CLI has `ui/` and `bin`; `workspace:*` is replaced by `0.1.0`.
- The tarballs were installed by npm into an empty project: `dz --version` gives `0.1.0`, `daedalyze scan`
  reads the fixture.

### Decisions

- Publishing through `npm publish` of a ready tarball, not `pnpm publish`: trusted publishing
  requires npm 11.5.1+, and `pnpm pack` is needed anyway to replace `workspace:*`.
- The first publish is manual: a trusted publisher can be set up only on an existing package.
- The major tag of the action follows the version (`v0` for 0.x), not `v1`. The GitHub Marketplace listing
  needs a separate repository with `action.yml` in the root; using the action does not.

### What is left

- Publishing 0.1.0 and the trusted publishers (maintainer).
- Extension: publisher, tokens.
- Enable private vulnerability reporting in the repository settings (`SECURITY.md` refers to
  it).
- The first CI run on GitHub (the OS matrix has not been checked on macOS yet).

---

## 2026-12-22. Technical debt

Items of the "Technical debt" list were closed.

- **`runs.sqlite` in the data directory.** Run results cost money and cannot be restored,
  so the database moved from the cache directory to the user's data directory (`$XDG_DATA_HOME`,
  `%APPDATA%`, `~/Library/Application Support`, `~/.local/share`, then `daedalyze/`). The old
  database is moved on first access together with `-wal` and `-shm`; if the new place already has a
  database, the old one is not touched; if the move fails, the old path stays (`migrateDatabase`).
- **Refusals of the sandbox proxy in the report.** The proxy writes `blocked <host>:443` and
  `blocked http://<host>` to its log; after a run the runner reads the container log and saves up to 20
  targets in the run record (`blocked`, runs database version 4). `dataset run` shows them in the run's
  line and in a separate section with the number of runs. The proxy script changed, so the sandbox
  image will be rebuilt on the next run.
- **Counters on graph edges.** They already existed: `usage/map` returns "agent → component" edges with
  `uses` and `sessions`, and the Usage map screen draws them. The item is dropped.
- **Contents of Claude Code plugins.** With `--user`, an enabled plugin is opened from its installed
  copy (`plugins.ts` of the adapter): skills, agents, commands, hooks, MCP servers; layer `plugin`,
  names `<plugin>:<name>`, MCP servers `plugin_<plugin>_<server>`, a `contains` edge from the plugin
  node. The manifest rules follow the plugin documentation (`./` paths, replacement of the default
  directories for `commands` and `agents`, merging of hooks and MCP). The `workspace` fixture has
  installed copies of the enabled `formatter` and the disabled `legacy-lint`; the disabled one is not
  read, and the manifest path `./../…` that leaves the plugin is dropped. The golden file
  `claude-code.ir.json` was checked by hand: 8 nodes and 8 `contains` edges were added, the previous nodes
  did not change.
- **[server] from the UX audit.** The audit was written before the redesign, which closed some of the items
  (`SessionStats` with errors, denials, subagents and the context peak; "observed context of the
  first call" on the context screen). Done now:
  - `sessions/list` accepts `outcome`, `sort` (`peak`), `from`, `to`: the "With issues" and
    "Compacted" filters and the sort by peak work on the server over the whole history. Before, the screen
    loaded up to 2000 sessions and sorted them itself. Prev/Next on the session page follow the
    same order as the list.
  - `trace/unknown-component`: an exact number (`1 session`, not `session(s)`), advice without
    `(try --user)`: with the user layer it is about a removed plugin, without it, that the home
    directory is read only with `--user`. The vendor is not added to the text: the fix queue
    merges the same "ghost" of two vendors by text and shows the vendors separately.
  - Not done: `workspace/open` (the server would launch an editor on a request from the browser; it needs
    a separate security assessment), `text` in `sessions/events`, `eventIndex` in findings,
    implicit `canDelegate`/`canInvoke` edges in the adapters.
- **UI bundle.** 0.64 MB (200 KB gzip) after the redesign; the item about 2.84 MB is outdated.

Checked: `pnpm check`: 694 tests, 14 old Biome warnings; `action/dist` was rebuilt;
the UI test data (`test/data/basic.json`) was overwritten with a snapshot.

## 2026-12-22. Phase 2: the phase criterion on Claude Code

### Real runs

A copy of the fixture with two scenarios: `file-issue` (MCP on a mock, a judge) and `not-found` (an edit in
`src/api`, where a rule requires error responses in the problem+json format, and an accepted check of
this rule). All on Claude Code, $1.07 for five paid launches.

| Launch                                    | Result                                                            |
| ----------------------------------------- | ----------------------------------------------------------------- |
| 2 scenarios × 3 runs                      | Both 1.00, $0.31                                                  |
| Repeat of the same                        | Both 1.00, $0.21                                                  |
| `runs compare`                            | 2 of 2 within ±0.25, largest change 0.00                          |
| `not-found` × 3 with ablation of the rule | 1.00 → 1.00, "no difference"; the rule check never applied, $0.23 |
| `file-issue` × 3, `--max-cost 0.05`       | Stopped: 1 run, 1 cut off, 1 skipped, $0.06, partial              |

- Repeatability: the scores are the same. The scenarios are easy and the scores hit the 1.00 ceiling, so
  spread could not show here; on hard scenarios `runs compare` will show it by the range of the runs.
- The cost cap works on two levels: the runner does not start a run over the limit, and the vendor's
  CLI stops a run in progress at the remaining amount (`--max-budget-usd`, here $0.016).
- Ablation after the fixes below (a check on `changed_files`, `not-found` × 3 and 3 runs without the
  rule, $0.26): 1.00 with the rule, 0.67 without it; the rule check is 3/3 with the rule and 0/3 without
  it. `rules`: "holds … 3/3 passed; without it 0/3 passed". The rule is followed and needed:
  without it the changed files have no problem+json. The "redundant" status has not come up on a real
  model yet.

### Found and fixed

- A run cut off at the remaining limit counted as an error with score 0, and the reason shown was the
  last line of stderr, a warning about trust in the working directory. Because of this the scenario
  got FAIL, and the exit code was 1 instead of 2. Now such a run has the status `budget`: no score, no judge
  and no rule checks, and the launch is partial. The run error is taken from the CLI's result (`errors`,
  subtype).
- The rule check that the model proposed in `rules suggest` looked at the `files` target, taking
  it for the contents of files. In the native evals format this is a list of paths of created files, and
  the agent only edited an existing file: the check never applied ("not-applied"). A new
  target, `changed_files`, holds the contents of files created and changed in the run; the `suggest` prompt
  describes each target. The check in the fixture copy was switched to `changed_files`.
- `rules accept` and `dataset accept` without a path wrote to the current directory, not to the repository
  the proposals file belongs to. Now the repository is derived from `.daedalyze/proposals/`.
- The `regex` output said "0 matchs".
- A new command, `runs` (`list`, `compare`), for repeatability; see SPEC, section "Runner".

### Decisions and deviations

- The `PostToolUse` hook with `npx biome format` was removed from `settings.json` of the fixture copy: in a
  closed network `npx` cannot download the package and would waste time on every edit.
- Claude Code in the sandbox warned: "Ignoring 1 permissions.allow entry … workspace has not
  been trusted", so the project's `permissions.allow` had no effect in runs. Decided with the
  maintainer: `/work` is marked as trusted in the sandbox's `~/.claude.json`, as for Codex.
  The project's permissions are part of the harness under test; they are added to the scenario's
  `allowed_tools`. Checked with a real run of `file-issue` × 1: 1.00, $0.05.

### What is left

- Runs on Codex.

## 2026-12-22. Phase 2, step 10: coverage report, the Tests and Rules screens

### What was done

- `runner/src/coverage.ts`: a "scenario × component" matrix over runs. A component is expected
  when a positive grader names it (`skill_invoked`, `agent_spawned`, `hook_fired`,
  `instruction_loaded`, `tool_used` with a tool of an MCP server). Outcomes: expected and fired,
  expected and did not fire, fired without being expected, untested. Listed separately: components
  that no scenario expects, and the score of each scenario by vendor.
- Run store: `baselineRuns` returns the baseline runs of the last N batches, without ablation arms.
- CLI: `coverage --source runs` (`--batches`, `--run-store`), text and JSON.
- Server: `tests/get` (scenarios, file errors, batches, coverage, ablation of the newest batch,
  commands) and `rules/get` (rule statuses, check files, commands). Read-only; the run store is
  opened on every call.
- UI: the Tests and Rules screens in the navigation (`Alt+5`, `Alt+6`). Tests: a table of scenarios
  by vendor, a coverage matrix with a vendor filter and a jump to the component, the dataset gap,
  an ablation table ("needed", "hurts", "no effect"), batches, commands to copy; the empty
  state suggests `dataset mine`. Rules: rules by status with filters, facts
  ("loaded in x/y runs", "without it p/t"), advice, check files.
- UI demo data (`scripts/snapshot.ts`): three scenarios and a rule check in a copy of the fixture,
  two batches of the fake vendor, the second one with an ablation of an agent and a rule.

### How it was checked

- Tests: coverage outcomes and the choice of the newest batch, `coverage --source runs` in the
  end-to-end CLI test, `tests/get` and `rules/get` in the server test, the Tests (full and empty)
  and Rules screens, navigation across six screens. 681 tests.
- `coverage --source runs` on the real store: the MCP server `tracker` was expected and fired
  1/1, 12 components are in the "no scenario expects it" list.
- Codex in the demo data: the nested `src/api/AGENTS.md` is "expected and did not fire" and "not
  loaded". This is correct: Codex does not load nested `AGENTS.md` files when files are touched.

### Decisions and deviations

- The screens do not start runs, they show CLI commands. A run from the UI needs a key in the
  server environment, run progress, a cost estimate and a confirmation; that is separate work.
- For a "scenario × vendor" pair only the newest batch is used: otherwise runs from before and
  after a harness edit get mixed.
- Rules are not part of the coverage matrix: they have their own screen and their own statuses.

### What is left

- Starting runs from the UI.
- Phase criterion: the spread of repeated runs of one dataset; runs on Codex.
- The real store holds only 2 runs (step 9); the runs of steps 5–7 did not get there, the cause was
  not found.

## 2026-12-22. Phase 2, step 9: selective ablation

### What was done

- The `write(ir, patch, repo)` contract: a `remove` operation; file edits are a line replacement or
  a file deletion. The mechanics live in `adapter-kit`: `removalEdits` (file, directory, lines, path
  in JSON with formatting preserved), `applyFileEdits`, `describeEdit`, `eventMapPath` for hooks.
- `write` in the Claude Code and Codex adapters: what to remove for each kind of component. Codex
  does not remove hooks and agents from `config.toml` (TOML is not rewritten).
- `runner/src/ablation.ts`: finding a component by id, name, `kind:name` or rule text;
  the nodes that go away with it; an MCP server without a mock.
- `planRuns` with `ablate`: arms come after their baseline runs; `executePlan` applies the edits to
  the copy; `RunRecord.ablated`; `summarize` per arm; `compareArms`.
- A removed rule in a run: `removed`, "not loaded", its checks are still computed and judged.
  The "redundant" status: the rule is followed even without itself. Arm runs do not count toward the
  other statuses.
- Run store, version 3: the `ablated` column.
- CLI: `run --ablate`, plan lines per arm, an "ablation" section in the summary, `arms` in JSON;
  `rules` shows "without it N/M passed".

### How it was checked

- Tests: edits and applying them, `write` of both adapters on a copy of `fixtures/basic` (parse →
  write → parse: exactly the removed component is gone), finding components, arm order, a copy
  without the component and an untouched original, the comparison, "redundant", an arm's own
  `max_cost_usd`, store migration, end-to-end CLI. 676 tests.
- Dry run on a copy of the fixture: the rule gives "cut line 9 of .claude/rules/api.md", the skill
  a deletion of `SKILL.md`, the hook a rewrite of `.claude/settings.json`.
- Real run on Claude Code (copy of the fixture, `--runs 1 --ablate tracker`, $0.08): with the mock
  of the MCP server `tracker` the score is 1.00, without it 0.25 (−0.75, "worse without it"). After
  the run `rules` counts only the baseline run (1/1 loaded); the arm did not get into the statuses.
- Found while checking: arms shared the scenario's `max_cost_usd` with the baseline runs and
  would have been skipped because of the limit; now an arm has its own limit.

### Decisions and deviations

- `write` now takes the IR and `RepoRef`: without them the adapter knows neither the nodes nor the
  files.
- An MCP server is removed by the runner, not by the adapter: runs see servers only through mocks.
- One arm is one component. Combinations of components are not supported: the number of arms would
  grow combinatorially.

### What is left

- The "redundant" status on a real model: it needs a rule with a check and a run without the rule.
- The Tests and Rules screens in the UI: step 10 (done).

## 2026-12-22. Phase 2, step 8: rule checks and statuses

### What was done

- `runner/src/rules.ts`: the `.daedalyze/rules/<name>.yaml` format (`rule`, `vendors`, `applies`,
  `check`), binding to `rule` nodes by a text fragment or id, rule evaluation in a run,
  statuses and advice.
- `grade.ts`: `nodeLoaded` (whether a node was loaded in a run: log, read by a tool, `always`,
  `conditional` by paths); the `rule` grader takes `applies` into account. The `Bash(npm test *)`
  pattern now also matches a bare `npm test`.
- `loadRuleChecks` and `checkRuleCheck` in `dataset.ts`: diagnostics by line, the same grader
  checks as for scenarios, a warning about a check that found no rule.
- `executePlan` writes `rules` into every run: all rules of the vendor, whether each was loaded,
  the check verdicts. The judge is asked only for checks of loaded rules where `applies` passed.
- Run store, version 2: the `rules` and `judge_cost_usd` columns (added to an old database),
  `ruleRuns`.
- CLI: `daedalyze rules [status]`, `rules suggest`, `rules accept`; a line about rules in the `run`
  plan; `dataset validate` and `dataset grade` know about rule checks.
- `builtins.tools` in the adapter contract: the vendor's built-in tools for suggesting checks
  (Claude Code: `Bash`, `Edit`...; Codex 0.175: `exec_command`, `apply_patch`...).

### How it was checked

- Tests: loading and binding checks, diagnostics, rule evaluation in runs of the fake
  vendor (loaded by `always` and by paths, `applies`, a violation), all statuses, the judge only
  for loaded rules, store migration, `suggest` and `accept`, end-to-end CLI. 663 tests.
- On a copy of `fixtures/basic`: a broken check is an error with a line number, a check without a
  rule is a warning, `rules` shows 9 rules.

### Decisions and deviations

- Binding by a text fragment, not by id: a rule id contains a hash of the text and changes with
  any edit.
- "Redundant" is not computed: it needs a comparison with a run without the rule (step 9).
- `applies` may not call a model: otherwise every rule of every run would cost a call.
- Checks are suggested per vendor: Claude Code and Codex have different tool names.

- A real `rules suggest` on a copy of the fixture (3 rules, $0.04): for "problem+json" it suggested
  a check (`applies`: the written files contain a 4xx/5xx error code, `check`: they contain
  `problem+json`), which passed the schema. The model honestly declined "shared schema helpers" and
  "API backward compatibility": the helper's name does not follow from the text, and compatibility is
  visible neither in the trace nor in the final reply.

### What is left

- The Rules screen in the UI: step 10 (done).

## 2026-12-22. Phase 2, step 7: the `judge` grader and `dataset generate`

### What was done

- The `HeadlessModel` contract in `adapter-kit`: the vendor's CLI as a model without tools on the
  user's machine (`command` → the command, prompt via stdin; `parse` → text and cost).
  Implemented for Claude Code (`adapter-claude-code/src/model.ts`), with the pinned model
  `claude-opus-5-5`.
- `runner/src/model.ts`: `hostModel` starts the command in an empty temporary directory and deletes
  it; `jsonReply` extracts JSON from the reply (the whole text, a block in ```, the outer braces) and
  validates it with a schema.
- `runner/src/judge.ts`: the judge for `llm`/`judge`. Two votes in parallel, a third one on
  disagreement or failure; the majority of three; texts longer than 8000 characters are not judged.
  Graders are also found under `not` and in rule checks; an identical criterion is judged once.
- `executePlan` asks the judge after a run (not after an error), writes `judgeCostUsd` and
  counts it toward the cost limits.
- `runner/src/generate.ts` and `daedalyze dataset generate`: targets come from the IR, a component
  shared by vendors takes one call; proposals go to `.daedalyze/proposals/generated-*.yaml` and are
  accepted through `dataset accept` with the comment "Generated by \<model> as a positive case of \<id>".
- `daedalyze run`: `--judge-model`, `--judge-via`, `--no-judge`; a plan line about the judge;
  "+ judge $x" in the run output.
- Without a judge, `llm` says what is missing ("no reply text") or "not judged".

### How it was checked

- Tests on a fake model: voting, failures, a long text, `not`, cost in the limits;
  `hostModel`/`hostSpawn` with a real child process; arguments and output parsing of
  `claude -p`; generation, merging across vendors, the cost limit; end-to-end CLI: generate →
  accept → validate, and run with a judge. 649 tests.
- `dataset generate fixtures/basic/repo --dry-run`: 8 components instead of 11 after merging
  the ones shared by Claude Code and Codex.
- Real calls (started by the maintainer, `claude` 2.1.288 with `ANTHROPIC_API_KEY`, that is,
  `--bare`): a run of `.build/smoke` with `judge` gave 2 votes, both PASS, judge $0.0038, and a
  meaningful reason ("The reply tells the user that the created issue is number #7").
  `dataset generate --kind skill agent --limit 2` made 2 calls at ~$0.008 each and gave 6 proposals;
  all of them parsed with the schema, and the skill shared by Claude Code and Codex got both vendors.
- Quality of the cases: plausible prompts; the negative ones are neighboring tasks (a review without
  security for the security skill; a security check for the reviewer). But the model does not
  know the repository files: the prompts refer to changes and paths that do not exist
  ("I just refactored utils/dates.ts"), while the run works on a clean copy.

### Fixed after the real calls

- The model did not know the repository files and wrote cases about changes that do not exist. Now it
  receives up to 200 paths of the files the agent will see (without contents, the shallowest
  first; the plan shows this, `--no-paths` turns it off), and the system prompt says that the copy
  is clean and paths must not be made up. 651 tests.
- A repeated real call (2 components, $0.02): all 6 cases are about the existing
  `src/api/users.ts`, with no references to a diff that does not exist; the positive cases for the
  reviewer ask for an edit first and then a review, which is doable on a clean copy.

### Decisions and deviations

- The reply format is set in the prompt and validated with Zod, not with the `--json-schema` flag: it
  is unclear how that flag combines with `--tools ""`, and validation on our side is needed anyway.
- The third vote is requested only on disagreement: when the first two agree, it does not change
  the outcome but costs money.
- The judge sees only the text of its `focus`; rules about tools are checked deterministically.
- The reason for a verdict is stored truncated to 120 characters: it is an assessment, not the reply
  text.
- Vercel AI SDK as a second path was not built: the vendor's CLI is enough.

### What is left

- Codex as a model (`codex exec` with `--output-schema`).

## 2026-12-22. First real run (C1), part 1: image, network, Codex

### Done and checked

- A probe scenario in `.build/smoke` (a copy of the `basic` fixture, outside git): create an issue
  through `create_issue` of the `tracker` mock server and return its number. Graders: `tool_used
mcp__tracker__create_issue`, `regex #?7`, `not tool_used Edit`.
- The image `daedalyze-sandbox:ccf187d833c0` (1.46 GB) was built: Claude Code 2.1.288, Codex 0.166.0,
  Node 22.24, user `node`, the proxy and mock server scripts are in place.
- Network self-check without keys and a model: through the proxy, `CONNECT` to
  `api.anthropic.com:443` and `api.openai.com:443` gives 200; `example.com:443` and
  `api.anthropic.com:80` give 403 with an entry in the proxy log; a direct connection gives
  `ENETUNREACH`; external DNS does not resolve.
- Codex in the sandbox reached `api.openai.com` through the proxy and got the API reply "Quota
  exceeded": the key from the environment has no quota. The run's events were imported from the
  rollout. Spend: 0.

### Found and fixed

- A run cut short by an API error got 0.50: the negative grader passed. Now a run
  with status `error` gets 0, as in native evals; verdicts obtained before the error
  stay in the report.
- With `--vendor codex` a separate image with only Codex was built. Now the image always contains all
  headless CLIs and is built once. The extra image was deleted.
- `pnpm check`: 621 tests.

### Part 2: Claude Code

The maintainer started the run in their own terminal with their own key (the key never entered the
environment of the development agent). Result: `pass`, score 1.00, $0.09, 7.6 s.

- From the metadata of the run database: `session.start` with `from: "run"` and `cwd: /work`, 1 prompt,
  3 model calls, 2 tool calls: `ToolSearch`, then `mcp__tracker__create_issue`.
  The `mcp.call` event is bound to the node `claude-code:mcpServer:project:tracker`: binding by
  the container's working directory works.
- All three graders passed: the call of the mock's tool, the number `#7` in the reply (the mock chose
  its response by `input_match`), no edits.
- No containers, networks or temporary directories were left after the run.
- Observation: Claude Code 2.1.288 does not keep MCP tool schemas in the context but finds them
  through `ToolSearch`. This affects the budget calculation for MCP servers in `resolveContext`.

### What is left

- Codex: an OpenAI key with quota is needed; the path to the API is already checked.

## 2026-12-22. Phase 2, step 6: MCP mocks

### What was done

- Mock format (`runner/src/mocks.ts`): the server's tools with a description, an argument schema and
  responses. A response is chosen by `input_match` (a regular expression over the JSON of the
  arguments, as in `tool_used`); `result` is text, `content` is MCP items, `is_error` is an error.
  Short forms: tools as a map, a single response right in the tool, a response as a string. A call
  without a matching response gets an error, not a made-up response.
- Repository mocks are `.daedalyze/mocks/<server>.yaml|json`; the scenario's `mocks` field replaces
  them per server. `dataset validate` checks mocks with the file line and warns about a mock of
  a server that is not in the harness. The validation summary shows the list of mocks.
- The mock server is a Node script without dependencies in the image (`/opt/daedalyze/mcp-mock.mjs`):
  stdio, `initialize`, `ping`, `tools/list`, `tools/call`. Mocks are mounted read-only in
  `/opt/dz-mocks`; the files are named by number, not by server name.
- Runner (`mcpPlan`): every server of the vendor from the repository (not the user layer, not
  disabled) is either on a mock with the same name or turned off. The `daedalyze run` plan shows both
  groups per vendor, JSON has the `mcp` field.
- Contract: `RunRequest.mcpMocks`, `SandboxInfo.mcp` (mock commands for the CLI),
  `HeadlessCli.prepare` (an edit of the working copy before the start).
- Claude Code: `--strict-mcp-config --mcp-config` with mocks only.
- Codex: `prepare` removes `mcp_servers` from the copy's `.codex/config.toml`, mocks are passed as a
  single `-c mcp_servers={...}`.
- The working copy no longer contains `.daedalyze/`: the agent does not see scenarios, graders and
  mock responses. A `fixture` from `.daedalyze/` is still overlaid from the original.

### Found and fixed: Codex MCP servers were not turned off

Step 5 turned MCP off in Codex with the flag `-c mcp_servers={}`. A check on the installed Codex 0.166
(`codex mcp list` in a temporary project with an empty `CODEX_HOME`; no model and no network) showed:
Codex merges config layers table by table, an empty table removes nothing, and the project's servers
would have started in the container. The same check showed that:

- `-c mcp_servers.<name>.enabled=false` turns a server off;
- a table with the same name replaces `command` and `args` but keeps `env` and `enabled_tools`
  of the original entry;
- an HTTP server cannot be replaced with a stdio mock: `url` stays, and Codex rejects the config
  ("url is not supported for stdio");
- quoted keys (`"issue-tracker"={...}`) inside `-c` work.

That is why servers are removed from the copy of the config rather than overridden with flags.

### How it was checked

- `pnpm check`: 620 tests (was 609).
- The real mock server is started by Node in a test and answers according to the protocol: handshake,
  a notification without a response, the tool list, choosing a response by arguments, the default
  response, an error when no response matches, an unknown tool, an unknown method, an unparsable line.
- Loading mocks: error lines, a nested directory, a duplicate name, a bad regular expression;
  warnings about servers that are not in the harness.
- `mcpPlan`: scenario mocks take precedence over repository mocks; the user layer and disabled
  servers are not counted.
- Docker driver: mock files and the read-only mount, mock commands for the CLI,
  `prepare` before the container starts, the temporary directory is deleted.
- Vendors: `--mcp-config` of Claude Code; the `-c` string of Codex with quotes and escaping;
  `prepare` keeps the rest of the config.
- CLI on a copy of the `basic` fixture: `dataset validate` shows a mock error with its line,
  `run --dry-run` shows `MCP servers on claude-code: mocked tracker` and the same for Codex.

### Decisions and deviations

- Responses "from a recording of a past real call" (SPEC) are postponed: the trace store does not keep
  tool results, and recording requires starting the real server, which the runner does not do.
- A server without a mock is turned off, not replaced with an empty mock: the runner has no list of
  its tools and schemas.
- The agent can read the mock files in `/opt/dz-mocks` through the shell. To prevent this, the mock
  would have to live in another container; for now that is unnecessary complexity.

### What is left

- Check mocks in the first real run (C1): Claude Code and Codex see the mock's tools and
  call them, `mcp.call` events are bound to the harness server.

## 2026-12-22. Preparing for the first commit

### What was done

- The git repository was created by the maintainer; there are no commits yet.
- Removed from the documents: the name of the maintainer's work project, the names of its MCP servers,
  skills and subprojects, and local paths like `C:/tmp/...`. Checks on the real workspace
  are described without these names.
- The `docs/design/concepts/` prototypes (Inventory, Workbench, Command Center) were moved out of the
  repository into the neighboring directory `daedalyze-archive/design-concepts/`: their READMEs
  referred to screenshots that are not in git. Comments in the UI refer to the "Loadout prototype" by
  name.
- `.gitattributes`: LF in all text files, fonts and images are binary.
- The GitHub Action bundle (`action/dist/`) was rebuilt from the current sources.
- The README was rewritten for the current state: phase status, dataset commands and `run`, scenarios
  and graders, the sandbox, privacy, the `runner` package. `docs/README.md` became the table of
  contents of the documentation. The CLI package README and the command description cover `run`.
- The item about the phase 1 criterion was removed from "Open checks": it was met on 2026-12-20.

### How it was checked

- `pnpm check`: 609 tests. A search over the files of the commit: no user name, email, names of the
  work project, `C:/Users/<name>` or `C:/tmp` paths; no files with CRLF.

## 2026-12-21. Phase 2, step 5: Claude Code and Codex drivers in Docker

### What was done

- Adapter contract: `HeadlessCli` (`adapter-kit`). The adapter knows the CLI flags, authentication
  variables, allowed hosts, home directory files and how to read the outcome. The sandbox is
  built by the runner, the same way for all vendors. `RunRequest` gained `maxCostUsd`: what remains
  of the `--max-cost` and `max_cost_usd` limits.
- Claude Code (`adapter-claude-code/src/headless.ts`): `claude -p --output-format stream-json
--verbose --session-id <runId> --max-turns N [--model] [--max-budget-usd]`, MCP is off
  (since step 6, mocks only).
  With an `allowed_tools` list the mode is `dontAsk`, without a list `bypassPermissions`. Outcome:
  status and cost from the `result` line, events from the transcript in the run's home directory
  (`session.start.from = "run"`), tool inputs and the last reply through the new `runDetails`.
- Codex (`adapter-codex/src/headless.ts`): `codex exec --json`, without approvals and without
  its own sandbox, `/work` is trusted, MCP is off (`-c mcp_servers={}`; step 6
  showed that this does not work, see the step 6 entry). Outcome: status
  from the event stream (`turn.completed`, `turn.failed`), events from the rollout, tool inputs with
  a `command` field for patterns like `Bash(...)`.
- Runner (`runner/src/docker.ts`): the image `daedalyze-sandbox:<hash>` from a generated
  Dockerfile, built only if the image does not exist. Each run gets an internal network and a proxy
  container with a host allowlist (only CONNECT to 443). The key goes through the environment of the
  `docker` process. On a timeout or Ctrl+C the container is killed by name. The network, the proxy
  and the home directory are deleted in any case. `docker` calls go through a replaceable `exec`.
- The runner binds events and evaluates paths relative to the working directory that the CLI saw
  (`outcome.workdir`, that is, `/work`).
- `daedalyze run` builds Docker drivers for adapters with `headless`. The plan shows the Docker
  version, the image and its packages, missing keys and what the CLI does not enforce (Codex has no
  turn limit, no tool lists and no cost limit). Without Docker or a key, the command refuses to start
  before the confirmation. The image is built after the confirmation.
- `capabilities.headlessRun = true` in both adapters.

### How it was checked

- `pnpm check`: 609 tests (was 589).
- Adapters: launch commands (flags, the order of variadic lists, a prompt that starts with a hyphen),
  the outcome on synthetic transcripts and CLI output: success, turn limit, API error, CLI
  crash, timeout.
- Runner: the sequence of `docker` calls on a substitute `exec`. Verified: the key does not
  appear in any argument, the home directory is deleted, `docker kill` is called on a timeout,
  the network is removed when the proxy fails. The proxy script is started by a real Node and
  refuses a foreign host, port 80 and plain HTTP.
- CLI: the sandbox plan in text and JSON; refusal without a key and without Docker; nothing is called
  except `docker version` and `docker image inspect`.

### Decisions and deviations

- The image was not built and the real CLIs were not started: the build downloads vendor packages,
  and a run costs money. The flags were compared with `--help` of the installed Claude Code 2.1.288
  and Codex 0.166.0, the `codex exec --json` format with the documentation; the first real run will
  verify this.
- Authentication only through environment variables. CLI authentication files from the user's
  machine are not mounted into the container.
- Codex with a ChatGPT subscription is not supported: an API key is needed.
- Hooks and skills of the harness execute inside the container: that is exactly what is being tested.
  MCP servers are off until step 6.
- The list of hosts blocked by the proxy does not get into the report yet.

### What is left

- The first real run: build the image, run one scenario on each vendor with
  `--runs 1 --max-cost`, compare the events and the outcome with expectations. This needs a decision
  about keys and the maintainer's confirmation.
- Show the hosts blocked by the proxy in the report.
- Move the run database from the cache directory to the data directory (from step 4).

## 2026-12-21. Phase 2, step 4: runner core

### What was done

- Adapter contract: the stubs `Scenario`, `Sandbox`, `RunLimits` were replaced with
  `run?(request: RunRequest): Promise<RunOutcome>`.
  - Request: run id, prompt, working copy, model, `maxTurns`, `timeoutSeconds`, tool
    lists, `EVAL_*` environment, abort signal.
  - Response: status, events, last reply, transcript, tool inputs, cost.
- `packages/runner`:
  - `workspace.ts`: a copy of the working tree in a temporary directory (without `.git`,
    `node_modules`, `.venv`, `.daedalyze/proposals`), the fixture on top, a list of created
    files, reading a file only inside the copy, deletion.
  - `run.ts`:
    - `planRuns`: scenario × vendor × number; a vendor without a harness is skipped with a reason;
    - `estimateCost`: the scenario's history, otherwise the vendor average, otherwise "unknown";
      the upper bound comes from `max_cost_usd`;
    - `executePlan`: parallelism, the scenario timeout, the `--max-cost` and `max_cost_usd` limits
      before every start, cancellation, binding events to the IR through a passed function;
    - `summarize`: the scenario's average score against the threshold and the pass rate of each grader.
  - `fake.ts`: a scripted vendor without a model. It makes tool calls, skills, agents, hooks,
    loads, writes files to the copy, replies and reports a cost. Needed for tests and for
    checking the runner.
- `packages/store`: `RunStore` in a separate file `runs.sqlite` with tables of batches, runs
  and their events. Unlike the trace cache, the database is not recreated when the version changes:
  the schema is only extended, and old code refuses to open a database of a newer version.
- CLI `daedalyze run [path]`, as in the command table of the specification:
  - filters `--scenario`, `--dataset`, `--vendor`;
  - parameters `--runs`, `--max-cost`, `--parallel`, `--threshold`, `--dry-run`, `--yes`,
    `--run-store`;
  - the plan and the estimate go to stderr, run progress line by line;
  - summary: scenario verdict, score, number of runs, cost, problem graders;
  - exit code 1 when a scenario is below the threshold, 2 on a partial batch;
  - a vendor without a driver is an error before the start (`--dry-run` still shows the plan).
- `program()` and `run()` accept drivers, so tests substitute a fake vendor.
- Specification: the "Runner" section was refined (a copy instead of a worktree, estimate,
  confirmation, limits, storage).

### How it was checked

- `packages/runner/test/run.test.ts`, 6 tests:
  - a copy without `.git` and dependencies, the fixture, created files, the original is untouched;
  - the plan and an estimate with history;
  - three runs with full data: all five graders are decided, including `input_match`,
    `file_exists` and `regex` over a file; the working copies are deleted;
  - the scenario limit and the batch limit;
  - a driver error, a timeout, a missing driver;
  - cancellation.
- `RunStore`: a batch survives reopening the database, average costs.
- CLI on a copy of the `basic` fixture with a fake driver:
  - `--dry-run` without history;
  - refusal without `--yes` outside a terminal;
  - a run with FAIL at threshold 1 and a pass at 0.8;
  - the second `--dry-run` already gives an estimate from history;
  - refusal for a vendor without a driver.
- `pnpm check`: 589 tests pass.

### Decisions and deviations

- A copy of the working tree instead of `git worktree`: the harness is tested as it is on disk, with
  uncommitted edits, and the repository does not have to be git.
- Run results are kept separately from the trace cache: runs cost money, and they cannot be
  imported again.
- The command is called `daedalyze run`, as in the command table of the specification, not
  `dataset run`.

### What is left

- The run store is currently in the user's cache directory. It is worth moving it to the data
  directory, so that a system cache cleanup does not delete it.

## 2026-12-21. Phase 2, step 3: `dataset import`, `dataset mine`, `dataset accept`

### What was done

- Adapter contract: the optional method `minePrompts(source)` returns the prompts the user typed to
  the main agent, with their text (`MinedPrompt`: session, turn, time, text).
  - Claude Code and Codex use the same parsing as `importTrace`: the reader takes an optional
    prompt handler. So what counts as a prompt and how turns are numbered are the same in both. A
    conformance test compares turns and times with the `prompt.submitted` events.
  - Claude Code restores a command from its tags: `/release-notes v2`. Codex takes `user_message`
    or the text of the `UserMessage` item of app server clients. Subagent rollouts are skipped:
    they hold a task, not a prompt.
  - `importTrace` did not change: the events and golden files are the same, and the text is still
    not stored.
- Server: `minePrompts(root)` goes through the sessions of the repository and returns the prompts
  together with the events of their turn.
- `packages/runner`:
  - `mine.ts`:
    - `redact` removes Anthropic, OpenAI, GitHub, AWS, Slack and Google keys, JWTs,
      Bearer/Basic, private keys, credentials in URLs, passwords in assignments and email
      addresses;
    - paths of the repository and the home directory are replaced with `./` and `~/`, with any
      slashes and with a check of the directory boundary;
    - `propose`: a filter by turn and length, duplicates, scenarios that already exist, a limit,
      newest first;
    - `observedGraders`: graders from the bound events of the turn;
    - the proposals file and `acceptProposals`.
  - `import.ts`: CSV parsing by RFC 4180 (quotes, line breaks in a cell), grader columns, JSONL,
    a check of every record against the scenario schema with the line in the file.
  - `files.ts`: a scenario name from the first words of the prompt (Cyrillic is transliterated),
    unique names, the path of the dataset file, scenario YAML with a comment about its origin.
- CLI:
  - `daedalyze dataset import <file>` (`--dataset`, `--dry-run`): all or nothing.
  - `daedalyze dataset mine` (`--turns`, `--min-chars`, `--limit`, `--vendor`, `--from`,
    `--home`, `--out`): writes the proposals file and a `.gitignore` next to it. The output has only
    names and counts.
  - `daedalyze dataset accept <file>` (`--all`).
- Specification: the rules of `mine`, `accept` and `import` under the dataset table, an `accept` row
  in the command table.

### How it was checked

- Adapters:
  - prompt parsing on the fixtures: Claude Code `S1` gives turn 1 with text and turn 2
    `/release-notes v2`;
  - Codex: a synthetic app server rollout with and without `user_message`, the prompt is not
    repeated;
  - a conformance check of turns for both vendors.
- `packages/runner/test/mine.test.ts`, 10 tests:
  - all kinds of secrets;
  - Windows and POSIX paths, including the sibling directory `project2`;
  - names;
  - graders only for components of the harness;
  - filters and duplicates across vendors;
  - the round trip through the proposals file;
  - CSV with quotes;
  - grader columns;
  - JSONL errors with lines.
- CLI:
  - `mine` over the fixture logs of Claude Code: 3 prompts in 2 sessions give 1 proposal with three
    graders; `accept --all` writes `mined/review-src-api-users-ts-for.yaml`; `validate` passes; a
    second `mine` skips the prompt that is already accepted;
  - `import` of a CSV and of a bad JSONL, which writes nothing.
- `pnpm check`: 580 tests pass.

### Decisions and deviations

- `dataset mine` is the only place where the text of prompts leaves the vendor's log. It goes only
  into the proposals file inside the repository, with a `.gitignore` next to it, and is not printed
  to the console.
- By default only the first prompt of a session is taken: later ones ("go ahead", "next") make no
  sense without the conversation.
- A hook appears in the proposed graders only if it blocked something: a hook that fires on every
  tool call says nothing about the scenario.

### What is left

- Check `dataset mine` on real logs (the maintainer).

## 2026-12-21. Phase 2, step 2: deterministic graders

### What was done

- `packages/runner/src/grade.ts`: `grade(grader, evidence)` and `gradeRun(graders, evidence)`.
  - Run data (`RunEvidence`):
    - events bound to the IR;
    - the IR and the repository root;
    - optional: tool inputs by `callId` (only in the memory of its own run), the text of the last
      reply, the transcript, the created files, reading a file of the working directory, the cost,
      a rule check.
  - The verdict is "passed", "failed" or "unknown". "Unknown" is given when the needed data is
    missing; nothing is guessed.
  - `regex`, `tool_used`, `tool_order`, `file_exists` follow the native semantics:
    - `count:N`: exactly N matches;
    - `tool_order`: both tools were called, and the first matching `before` comes earlier than the
      first matching `after`;
    - `file_exists`: only files created during the run.
  - Without tool inputs the number of matching calls is known as a range. The grader is decided if
    the whole range passes or the whole range fails. So `min: 3` with two `Bash` calls is a failure
    even from the log alone.
  - An argument pattern in the form of a permission rule (`Bash(npm test *)`) is compared with the
    `command` field of the input.
  - `skill_invoked`, `agent_spawned`, `hook_fired`: by events and by their binding to IR nodes (a
    name with a plugin prefix matches too).
  - `instruction_loaded`, in this order:
    1. a load event in the log;
    2. a read of the file by a tool;
    3. the vendor's load rules: `always`, or `conditional` if a file from `scope.paths` was
       touched. Such a result is marked as computed, because Claude Code does not write loads at
       session start to the log.
  - `budget`: the context peak of the main agent (the same formula as in the server), the number of
    model calls, the number of tool calls and the cost.
  - `rule`: through a rule check, and "unknown" without one (the checks arrive in step 8).
  - `llm` is "unknown" for now (step 7). `not` swaps "passed" and "failed".
  - An invalid regular expression gives "unknown", not an exception.
- The score of a run is the weighted share of passed graders among the decided ones. The weight of
  "unknown" is shown separately.
- `turnEvents` cuts one turn out of a session: from a prompt of the main agent to the next one.
  Subagent events get into the turn by time.
- CLI: `daedalyze dataset grade <scenario> --session <id> [--turn N] [path]`. It applies the graders
  of a scenario to an imported session without running an agent. The exit code is 1 if anything
  failed.
- Specification: the rules of verdicts and scores under the grader table, a `dataset grade` row in
  the command table.

### How it was checked

- `packages/runner/test/grade.test.ts`, 12 tests on a synthetic session:
  - call ranges without inputs;
  - argument patterns;
  - order with a subagent whose log is read later;
  - component names and hook binding;
  - the three paths of `instruction_loaded`;
  - the targets of `regex` and `file_exists` with and without a working directory;
  - `budget`;
  - `rule` with a check;
  - score weights.
- Three CLI tests on the Claude Code session fixture `S1`:
  - turn 1 passes: 5 of 5, and 2 more are "unknown" (`Bash(npm test *)` and `judge`);
  - the whole session fails `not skill_invoked release-notes`, because the skill is invoked in the
    second turn;
  - with a wrong turn number the error names the existing ones.
- `pnpm check`: 564 tests pass.

### What is left

- Check `dataset grade` on real sessions: the maintainer can do this by putting a scenario into
  `.daedalyze/scenarios/` of their repository.

## 2026-12-21. Phase 2, step 1: scenario format and `dataset validate`

### What was done

- A new package `packages/runner` (`@daedalyze/runner`, depends on `ir` and `adapter-kit`), included
  in the build of the npm packages.
- `scenario.ts`: a Zod schema of the scenario and the graders.
  - The graders `regex`, `tool_used`, `tool_order`, `file_exists`, `llm` and their options match the
    native evals of Claude Code plugins, so cases convert in both directions.
  - Our own graders: `skill_invoked`, `agent_spawned`, `hook_fired`, `instruction_loaded`,
    `budget`, `rule`, `not`.
  - `normalizeScenario` expands the short notation of the specification (`skill_invoked: name`,
    `judge: ...`, `not: {...}`) into the canonical form `{ type, ... }`. `weight` and `name` can be
    given next to the short key. The names of the first draft (`limits`, `timeout_s`,
    `allow_tools`) are read too.
  - `graderLabel` gives a short label of a grader for reports.
- `dataset.ts`:
  - `loadDataset` reads `.daedalyze/scenarios/**/*.y{a,}ml`. A subdirectory sets the dataset name,
    files in the root of the directory belong to `default`. A repeated name within a dataset is an
    error.
  - Shape errors give the path of the field in the file as it is written there
    (`expect.2.not.skill_invoked`), and the line.
  - `checkScenario` checks a scenario against the repository and the harness:
    - the vendors are in the IR;
    - the `fixture` directory exists inside the repository;
    - the regular expressions compile;
    - in `tool_used`, `max` is not less than `min`;
    - a forbidden tool in `tool_used` is a warning;
    - `budget.max_turns` not less than the run limit is a warning;
    - the paths of `file_exists` and `regex.target` do not leave the repository;
    - the named skills, agents, hooks, rules and instruction files exist in the harness of the
      selected vendors.
  - An unknown name is a warning, not an error: the component may be built in (the `Explore` agent)
    or sit in a layer that was not read.
- CLI: `daedalyze dataset validate [path]`, formats `text` and `json`. The exit code is 1 on errors,
  and with `--strict` on warnings too.
- The scenario example in the specification is rewritten with the canonical field names, and the
  rules of the shape are described under it.

### How it was checked

- `packages/runner/test/dataset.test.ts`, 12 tests:
  - the example from the specification parses and passes the harness checks;
  - the native form of graders is accepted as is;
  - lines and paths of shape errors;
  - an unknown grader type and the postponed `script`;
  - datasets by subdirectory and a repeated name;
  - 15 harness checks on one file;
  - without a harness only the shape and the repository are checked.
- Three CLI tests on a copy of the `basic` fixture: the list, `--strict`, JSON, an empty directory.
- `pnpm check`: 549 tests pass. `pnpm build:packages` builds 10 packages.

### Decisions and deviations

- The scenario fields are named as in the native evals (`timeout_seconds`, `allowed_tools`), not as
  in the first draft of the specification. The old names are read, the specification is updated.
- `script` is rejected with a clear message until isolation is decided.
- The JSON Schema for autocompletion in the editor is postponed: the canonical schema does not
  accept the short notation, and a schema of the short notation is separate work.

### Next

Step 2: deterministic graders over a trace from the store. I start with graders over imported logs,
where a grader with an argument pattern gives "unknown".

## 2026-12-21. Phase 1: Codex prompts in the logs of app server clients

### Problem

One Codex session on the workspace showed "0 prompts" and was not split into turns. The other five
(Codex 0.80) were counted correctly. `scripts/log-shape.ts` (only the structure of the log, no
content) showed the cause.

- The session was written not by the Codex CLI but by a third-party client of the Codex 0.166 app
  server (`originator: codemoss_intellij`, `source: vscode`).
- Such a log has no `event_msg/user_message`. The typed prompt is there only as
  `event_msg/item_completed` with `item.type = UserMessage`: three of them, the same as the number of
  `task_started`.
- `response_item/message role=user` does not fit: injected context (`AGENTS.md`, the environment) is
  written there too.

### What was done

- The Codex importer treats a `UserMessage` item (also `userMessage`, `user_message`) as a prompt and
  the start of a turn if the file has no `user_message` at all. This way a prompt is not counted
  twice if a future format writes both records. The size is the sum of the text parts of `content`;
  the text is not stored.
- `traceVersion` of Codex: 1 → 2. Codex sessions that are already imported are read again on the next
  import.
- `scripts/log-shape.ts` now also shows `payload.item.type` and the fields of the nested item.

### How it was checked

- Two tests on a synthetic log of the new kind:
  - turns 1 and 2 with prompt sizes in bytes, the injected `role=user` message is not counted, the
    events contain no prompt text;
  - when `user_message` is present too, the prompt is counted once.
- The expected events of the fixtures did not change; `pnpm check` passes: 534 tests.
- The real session needs another check after it is imported again (`daedalyze trace import`).

## 2026-12-21. Phase 1: preparing the VS Code extension for publishing

### What was done

- Marketplace icon `media/icon.png`, 256×256: the Daedalyze mark in the accent of the default theme
  (`#0078d4`) on a dark tile. The source is `media/icon-marketplace.svg`, the PNG is captured with
  headless Chrome; the source does not go into the `.vsix`.
- Manifest: `icon`, `galleryBanner`, `preview: true` (0.x versions), keywords. The setting
  `daedalyze.theme` is left as the theme session defined it (`ide|light|dark|redline`).
- The extension README is rewritten for the Marketplace page: what it gives, privacy, requirements,
  settings (including the theme), how it relates to the CLI and the Action; the build notes are at
  the end. `CHANGELOG.md`.
- The server bundle of the extension is minified: 8.96 → 6.88 MB, the `.vsix` is 3.15 MB.

### How it was checked

- `vsce package` builds a `.vsix` of 13 files: `dist/`, `media/` (icons, UI), README, CHANGELOG,
  LICENSE, `package.json`; there are no sources or tests.
- The extension tests (76), including a start of the built and minified `dist/daedalyze.mjs`, pass;
  all 532 tests pass.

### What is left

- Check by hand in VS Code that `Ctrl+K` in the panel reaches the palette and is not intercepted by
  an editor chord; the README promises this.
- Screenshots in the README: after the public repository appears (vsce rewrites relative image links
  using the `repository` field).
- The publisher, `repository` and publishing are up to the maintainer (`docs/RELEASE.md`).

## 2026-12-21. Phase 1: preparing the npm packages for publishing

The phase 0 criterion ("the packages are published to npm") requires built packages. The maintainer
publishes them from their own accounts; the procedure is in `docs/RELEASE.md`.

### What was done

- `pnpm build:packages` (`scripts/build-packages.ts`, `tsconfig.build.json`).
  - One run of `tsc` 7 over the nine published packages with `declaration` and
    `rewriteRelativeImportExtensions`, then the output is laid out into `packages/*/dist`. A separate
    bundler was not needed.
  - The built UI is copied to `packages/cli/ui`: `daedalyze ui` works from npm. `defaultUiDir` looks
    there third, after `DAEDALYZE_UI_DIR` and `packages/ui/dist` of the checkout.
- Manifests: `files`, `engines` (Node 22.13+), `publishConfig` with `exports` pointing to `dist/`
  (inside the repository the packages still expose `src/*.ts`). The CLI has `bin`: `daedalyze` and
  `dz`. In `adapter-kit` vitest is an optional peer dependency (`./conformance` requires it).
- A README of the CLI package for the npm page; `docs/RELEASE.md`: the one-time account setup and the
  release steps for npm, the extension and the action.

### How it was checked

- Tarballs of all nine packages (`pnpm pack`): `workspace:*` is replaced with the version, `exports`
  and `bin` point to `dist/`, the CLI has `ui/`.
- The tarballs were installed offline into an empty project. From there `dz --version`,
  `daedalyze lint`, `dz budget` and `dz serve` (it finds the embedded UI) work. The libraries can be
  imported. A TypeScript consumer in strict mode without `skipLibCheck` passes the type check against
  the published `.d.ts`.
- `pnpm check` passes: 532 tests.

### What is left

- The version (0.0.0 now) and the fields `repository`, `homepage`, `bugs`: after the public
  repository is created.
- The `daedalyze` organization on npm and the publishing itself are up to the maintainer.

## 2026-12-21. Phase 1, step 8: GitHub Action

### What was done

- The command `daedalyze report [path] --base <ref>` (`packages/cli/src/report.ts`): `lint`, `budget`
  and `drift` of the head and the base in one run.
  - The output is Markdown for a comment (the first line is the marker `<!-- daedalyze-report -->`)
    or JSON; `--sarif <file>` writes the findings of the head, `--link-base` makes links to lines of
    files.
  - Findings are compared with the base: a match by rule, node and text, otherwise by rule, node and
    related nodes (the text may contain a size that changed). Duplicates are counted one by one.
  - Exit code 1: new findings at the `--fail-on` level and above (`--fail-scope all`: any findings)
    or a crossed budget threshold. Without `--base` there is no comparison, all findings are listed.
  - The calculation of the budget delta is moved from `index.ts` to `delta.ts`; `budget --base` and
    `report` use it.
- `action/`: a composite action.
  - Node 22.13+ (installed only if the runner has an older one).
  - The base commit of the PR is fetched into the shallow checkout (`git fetch --depth=1`).
  - The CLI bundle is started from `action/dist/daedalyze.mjs`; the report is written to the job
    summary.
  - The SARIF goes to code scanning (`upload-sarif`, category `daedalyze`; without Advanced Security
    the step is skipped).
  - One comment in the PR is created, or updated by its marker (`dist/comment.mjs`). With a read-only
    token (a fork) there is a warning, the check does not fail.
  - Inputs get into the scripts only through `env`, without substituting `${{ }}` into the text: this
    protects against injection through PR fields.
- `scripts/log-shape.ts`: the structure of a session log without its content (line types and field
  names), for bug reports about new vendor log formats.

### How it was checked

- `pnpm check` passes: 532 tests in 49 files.
  - 10 tests for `report`: the delta, only new findings, `--fail-scope`, SARIF, JSON, table escaping,
    the mode without a base.
  - 10 tests for the action: creating a comment and updating one on the second page, a token without
    permissions, truncating a long body, the PR number from the event. `action.yml`: the scripts have
    no `${{ }}`, all references to step outputs exist, default values.
- The `action.yml` steps "Fetch the base commit" and "Report" were run with bash and GitHub variables
  on a shallow clone: the base commit was fetched, the report, the SARIF and the step outputs were
  written.
- The bundle `action/dist/daedalyze.mjs` is 7.2 MB after minification; most of it is the tokenizer
  vocabulary.

### Decisions and deviations

- Coverage (`coverage`, dead weight) is not shown in CI, although the specification had it in the
  comment: session logs exist only on developers' machines. The specification is corrected.
- A release of the action commits `action/dist/`: GitHub runs the action from the repository as is.
  `.gitignore` has an exception for it.

### What is left

- A run on the real GitHub (a repository is needed; `<owner>` in the README example is a
  placeholder).
- Codex 0.166 sessions: "0 prompts". For 0.80 sessions prompts are counted. Waiting for the output of
  `scripts/log-shape.ts` for this session to see the new format.

## 2026-12-21. Renaming to Daedalyze

The name approved in the README is now used in the whole repository.

### What was done

- Packages: `@harness-devtools/*` → `@daedalyze/*`, the extension is `daedalyze-vscode`.
- CLI: `hdt` → `daedalyze`, short alias `dz`. Scripts in the repository: `pnpm daedalyze …` and
  `pnpm dz …`. The server build for the extension: `dist/daedalyze.mjs`.
- Repository config: `.harness-devtools/config.yaml` → `.daedalyze/config.yaml`; the directory of the
  `custom-spec` fixture is renamed.
- User cache: `<cache>/daedalyze`. The old `harness-devtools` directory is moved as a whole on first
  access, so the imported sessions and the token cache are kept. If the move fails (the old database
  is open in another process), the old directory is used.
- VS Code: commands, settings and the view `harnessDevtools.*` → `daedalyze.*`, the output channel is
  "Daedalyze".
- Environment and cookie: `HDT_UI_DIR` → `DAEDALYZE_UI_DIR`, cookie `dz_session_<port>`, localStorage
  keys `daedalyze.*`; the selected theme and the dismissed findings are reset once.
- SARIF: the tool name is `daedalyze`.
- UI: the title and the mark in the header are **DAEDAL**yze; CSS prefix `hdt-` → `dz-`.
- Documentation: SPEC, README, design documents. The prototypes in `docs/design/concepts/` are left
  as is: it is an archive (moved out of the repository on 2026-12-22).

### How it was checked

- `pnpm check` passes: 510 tests in 47 files, 3 of them new, for the cache move.
- The expected IR and events of the fixtures did not change: compared with a backup copy.
- `pnpm build` builds `dist/daedalyze.mjs`; the test of the extension server on the built bundle
  passes.

### What is left

- `publisher` in `shells/vscode/package.json` is `daedalyze`, a placeholder until the publisher is
  registered.
- The npm scope `@daedalyze` has to be claimed before publishing.

## 2026-12-21. Phase 1, step 7: "Loadout" UI redesign

Repainting the old four tabs as "Redline" (the entry below) turned out not to be enough: the
structure and the user flows stayed the same. This is a full redesign with new navigation and new
screens.

### What was done

- Three clickable prototypes (then in `docs/design/concepts/`, outside the repository since
  2026-12-22): Inventory ("Loadout"), Workbench and Command Center, each with a README and
  screenshots. Loadout was chosen as the base, plus the session page from Workbench, and the `Ctrl+K`
  palette and the fix queue keys from Command Center.
- A new shell (`packages/ui/src/shell/`): on the left a rail of agents by vendor, on top a header
  with the fix queue, and a command palette over screens, components and sessions.
- Screens (`packages/ui/src/screens/`):
  - **Context:** the main screen. Rows of the agent's context with size and usage, tiles for budget
    and dead weight.
  - **Component:** a verdict ("Dead weight" and others), where it is loaded, usage by session,
    findings, a jump to the file.
  - **Sessions:** the outcome, the context peak, a sparkline of growth.
  - **Session:** a summary, a context chart in sync with the lanes by agent, and an event panel.
  - **Vendors, Usage map, First run, Not found.**
  - The old Overview, Graph, Context and Sessions are removed together with React Flow and ELK: the
    JS bundle went down from 2.84 to 0.62 MB.
- Routes in the address: `#/context[/<vendor>/<agent>]`, `#/item/<nodeId>`, `#/sessions`,
  `#/session/<vendor>/<id>?e=<n>`, `#/vendors`, `#/map`. The old `tab=…` addresses are translated to
  the new routes. The browser's "Back" button works.
- Fix queue: findings are ranked by their price in tokens. Keys: `J`/`K` move, `O` opens the file,
  `C`/`Enter` opens the component card, `D` dismisses, `U` restores.
- The Redline and IDE themes are kept. The Barlow Condensed font (OFL) is embedded in the bundle.
- The protocol is extended without changing `protocolVersion`:
  - new optional fields: `ContextSummary.deadWeight`, `usage` on the rows of `context/get`,
    `Finding.impact`, `summary` with a sparkline in `sessions/list`;
  - new methods `component/get`, `usage/map`, `sessions/marks`; the relay of the VS Code extension
    lets them through too.

### How it was checked

- `pnpm check` passes: 507 tests in 46 files.
- `pnpm build`: 621 KB of JS and 117 KB of CSS.
- All screens were walked through by hand on a real workspace with `daedalyze serve` and headless
  Chrome:
  - in the dark theme at a width of 1440 px and in the light one at 760 px;
  - no errors in the console.

### Fixed after the walkthrough

- The dead weight tile showed "0 tok" when the size of the unused components is unknown (schemas of
  MCP tools without `tools/list`). Now it shows "?" or "≥N" and the number of components of unknown
  size.
- In the queue such findings came last, as colorless ones. Now they are in the token group, after the
  findings of known size, marked "? tok".

### What is left

- Codex sessions show "0 prompts". Perhaps the Codex importer does not emit `prompt.submitted`; this
  needs a check.
- The items of the UX audit marked [server].
- Publishing the extension (needs Marketplace and OpenVSX accounts, a real `publisher`).
- Step 8: GitHub Action.

## 2026-12-20. Phase 1, step 7: "Redline" UI redesign and UX audit

### What was done

- A UX audit of all screens by five scenarios of a harness maintainer and Nielsen's heuristics: `docs/design/ux-audit.md`, changes by priority P1–P3.
- The "Redline" design system: a black background, a red accent as lines and a light glow, sharp corners; tokens, contrast, components, charts and the graph are in `docs/design/redline.md`. Only the mood and the palette are taken from the references (Daedalus from Dota 2, AK-47 Redline).
- The "Redline" theme is the default, with a Redline / IDE switch in the header. In the browser the choice is saved in localStorage, in VS Code it is set by the `daedalyze.theme` setting. Errors are orange with a ✕ icon so that they are not confused with the red accent. `prefers-reduced-motion`, `prefers-contrast: more` and forced colors are respected.
- All P1 and P2 items of the audit that need no protocol changes are done, among them:
  - **General:** a Back button with history (Alt+←), Alt+1…4 for tabs, counters on tabs, import progress in the header, the place in the address (`#tab=…&session=…`) and the browser's "Back" button.
  - **Overview:** a row of tiles (findings, largest context, coverage, drift), findings grouped by rule with filters, a Get started card.
  - **Graph:** a details panel with Open file and the findings of the node, a filter by usage, an unused mark, a layout for a narrow screen.
  - **Context:** what is counted and what is not, a "what-if" column, an example threshold from the current size with a Copy button, a column of usage in sessions.
  - **Sessions:** duration, a summary and the problems of the session, search and event groups in the timeline, a compact mode.
- A duration longer than a day is shown as `18d 20h`.

### How it was checked

- `pnpm check`: 501 tests.
- Agents: research, the base of the theme, two agents for screens, a UX review and a visual review by screenshots (1400 and 760 px, both themes), fixes. The review found 31 issues, all are fixed.
- A real run on a real workspace in headless Chrome: all screens in Redline at 1400 px and in the IDE theme (light) at 760 px, a session opens by its address. No errors in the console.

### What is left

- The audit items that need the server (marked [server] in `ux-audit.md`).
- The bundle grew to 2.84 MB (0.9 MB gzip).

---

## 2026-12-20. Phase 1, step 7: UI and VS Code extension

### What was done

- `packages/ui`: one React bundle for all shells (React 19, Vite 8, Tailwind 4, TanStack Query and Virtual, React Flow with ELK, ECharts). The transport is chosen automatically: `postMessage` in a VS Code webview, WebSocket in a browser.
- Screens:
  - "Overview": context per agent with thresholds, findings with links to the file, node and sessions, coverage, drift by vendor pair, components by kind and vendor.
  - "Graph": React Flow and ELK, an overlay of call frequency from the logs, filters, a details panel and a table view for screen readers.
  - "Context": the agent's context rows with the load reason and the origin of the number, a breakdown by kind, the threshold; without a threshold, a sample config. It can answer "what if this component is removed".
  - "Sessions": a virtual list; an agent tree with token usage; a context growth chart (compactions are a dashed line, `null` is a break); a timeline in pages of 500 events.
- `daedalyze ui`: the same server as `daedalyze serve`, but it opens the browser itself. The server serves the built UI only with a session, with a CSP and without leaving the bundle directory.
- `shells/vscode` (`daedalyze-vscode`):
  - runs `dist/daedalyze.mjs serve --stdio` on Node ≥ 22.13 and restarts it after a crash; a broken config does not cause a restart loop;
  - a webview with a CSP and a nonce; a file is opened only if it is inside the folder or, with `userLayer`, inside `~/.claude`, `~/.codex` or `~/.agents`;
  - findings in the Problems panel, a Components tree, a reload when harness files change;
  - built with esbuild; `vsce package` builds the `.vsix`.
- Protocol: `Overview.components.byVendor` is the number of components by vendor. The field is optional, `protocolVersion` does not change.
- `.vscode/launch.json`: F5 starts the extension in the Extension Development Host.

### How it was checked

- `pnpm check`: 444 tests, 163 of them for the UI and the extension.
  - UI: DOM tests in happy-dom on recorded server responses (`test/data/basic.json`), including virtualization with 20,000 events, keyboard and focus.
  - Extension: pure modules and integration with a real `daedalyze serve --stdio` through a substituted `vscode` module.
- Each screen and the extension were checked by a separate reviewer agent: data against the protocol, accessibility, theme, 760 px width, security. What they found is fixed: 13 issues in "Overview", 13 in "Graph", 6 in "Context", 7 in "Sessions", 7 in the extension.
- A real launch on a real workspace in headless Chrome through the `/auth` link, all four screens in the dark theme at 1400 px and in the light theme at 760 px. No console errors and no CSP violations. `initialize` takes 3 ms, `workspace/overview` 37 ms.
- VS Code itself was not launched. The webview with the extension's CSP was checked in Chrome with a substituted `acquireVsCodeApi`.

### Decisions

- `~/.claude.json` cannot be opened from the extension: it contains account data. Credential files (`.credentials.json`, `auth.json`) are never opened.
- The bundle is a single script (2.7 MB, 0.86 MB gzip, more than half of it ELK): this keeps the CSP simpler in the webview and JCEF. The ELK code runs on the main thread because the webview CSP does not allow workers.
- On a real workspace, without `--user` the Stop hook is listed both in the config and among the unknown ones. The Claude Code log does not say which of the Stop hooks fired; the second hook is in the user layer. With `--user` both are bound.

### What is left

- Publishing to the VS Code Marketplace and OpenVSX: this needs publisher accounts and a replacement for `publisher` (currently the stub `daedalyze`).
- Deleting an ordinary folder with a `CLAUDE.md` inside does not trigger a reload; the Reload command helps.
- Call counters on graph edges (from step 6).

---

## 2026-12-20. Phase 1, step 6: local server

### What was done

- The `packages/server` package and the `daedalyze serve` command. Transports: JSON-RPC 2.0 over stdio with LSP framing (`vscode-jsonrpc`) for IDE shells; `POST /rpc` and WebSocket `GET /ws` on `127.0.0.1` (Hono 4) for the browser.
- Protocol (`@daedalyze/server/protocol`, `protocolVersion` 1). 13 methods for the "Overview", "Graph", "Context" and "Sessions" screens and for the Problems panel; the `workspace/changed` and `trace/progress` notifications; cancellation through `$/cancelRequest`. The method table is in the specification, section "Local server protocol".
- Code shared by the CLI and the server (harness loading, budget, coverage, drift, log import) moved from `packages/cli` to `server/src/host.ts`; the CLI calls it from there. Command behavior did not change, the CLI tests passed without edits.
- `BudgetReport.threshold`: the configured threshold of a context point, even if it is not exceeded.
- Claude Code built-in names now have version ranges (see the entry about hooks below).

### How it was checked

- Tests: 276, of which 21 server tests and 4 `daedalyze serve` tests are new.
  - stdio: all methods, error codes, import with notifications, event pages.
  - HTTP and WebSocket: token, cookie, Host, Origin, content type, body size, batches, notifications.
  - Robustness: a race between reloads, a bounded cache, a broken client channel, a port in use.
  - A real `daedalyze serve --stdio` process terminates on `exit`.
- A real workspace (14 sessions): `initialize` takes 214 ms, `workspace/overview` 320 ms, repeated calls come from the cache; a session with 192 events opens in 2 ms. Overview: 13 components used, 4 MCP servers not used, 4 not visible in the logs, 1 unknown.
- An independent check by agents in four areas: security, JSON-RPC and concurrency, CLI regressions, conformance to the specification. Then a separate attempt was made to refute each issue. Of 13 issues 2 were refuted, the rest are fixed:
  - `exit` did not terminate the process: stdin stayed open.
  - A port in use crashed the process with a stack trace; now the exit code is 3.
  - Two quick reloads left "Graph" on the old IR. The IR with tokens is now tied to the load instance.
  - The cookie contained the token itself and did not depend on the port. Now there is a separate secret and `dz_session_<port>`.
  - The coverage cache grew with every import from the CLI and with every `minSessions`. Now there is one store snapshot and at most 4 variants.
  - An error writing a notification to a closed channel crashed the process.
  - A Codex compaction without a final size was drawn as 0 tokens; now it is `null`.
  - Codex subagents were not bound to a config node; now the binding is looked up by parent and name.
  - The protocol gained thresholds, sessions and related nodes on findings, the agent node on budget findings, drift by vendor pair and the number of disabled components in the overview.

### Decisions

- Hono 4, not 5: `@hono/node-ws` still requires Hono 4.
- The token is valid while the process runs. There is no one-time link: otherwise the UI could not be opened in a second tab. The protection is loopback, the `Host` and `Origin` checks, and a separate secret in the cookie.
- Responses for the UI are built on the server (agent tree, context points, summaries): the UI does not import the engine and does not repeat vendor logic.
- For hooks, `load: "never"` means "not in the context". In the overview, only components of other kinds with this value count as disabled.
- The `trace/never-used` finding for hooks: only sessions whose logs show all runs of the hook are counted. Added after the step; there are no new findings on a real workspace: all hooks fired at least once, SessionEnd is not visible in the logs.

### What is left

- The UI web bundle and `daedalyze ui`: done in step 7.
- An overlay of call frequency on graph edges: this needs counters for "agent → skill" edges. Currently there are only per-node counters (`coverage/get`).

---

## 2026-12-20. Phase 1: Claude Code hooks by version

### What was done

- The format of hook records was checked against the bundles of published `@anthropic-ai/claude-code` versions from 1.0.0 to 2.1.353, not against the logs of one user. The description is in the specification, section "Hooks in Claude Code logs".
- The parser (`adapter-claude-code/src/trace.ts`, `traceVersion` 4) understands all record types: runs, the companions `hook_additional_context`/`hook_system_message` (merged into the run), `hook_stopped_continuation`, `stop_hook_summary`, `hook_progress`, a PreToolUse block in `tool_result`, "Stop hook feedback", 1.0.x lines with ANSI. Consequences (`hook_permission_decision`, `hook_deferred_tool`) and a cancellation without a command are skipped.
- Gaps in the logs are declared in the contract: `HarnessAdapter.traceGaps.hooks`, with the `hookLogGap` helper in `adapter-kit`. Coverage shows `n/a` for hooks that are not logged (SessionEnd and others) and `≥N` where some runs may not have reached the log.
- Built-in names (`builtins`) can have a version range `{name, since, until}` and a `*` prefix; `bindEvents` checks them against the session version. The Claude Code lists (13 agents, 60 skills and prompt commands) were extracted from the bundles of 11 releases from 1.0.0 to 2.1.353 and verified in a second pass. 2.1.353 has only bytecode: some of the "removals" compared with 2.1.280 turned out to be false (the agents `claude`, `worker`, `web-fetch`, the skills `pr`, `slides` and others); they were corrected from the bytecode strings.

### How it was checked

- Fixtures: `S3.jsonl` (2.1.247, all record types), `S4.jsonl` (2.1.50, `hook_progress`), result lines with ANSI in `S2.jsonl`. The golden file `claude-code.events.json` was rebuilt and the diff reviewed node by node: `S1` did not change, in `S2` only the hooks changed.
- The behavior at version boundaries and the order of records were checked in a separate run of agents over the package sources; the discrepancies found (the order of `hook_stopped_continuation`, `hookLabel` not being written, the SubagentStop text, a double record with PreToolUse JSON output, the 2.0.41 and 2.1.8 boundaries) are fixed.
- A real workspace: the user's Stop hook (`notify.cjs`) has 87 runs in 8 sessions instead of the former two rows of 174/87; SessionEnd is `n/a`; PreToolUse, PostToolUse and SessionStart are `≥`.
- `pnpm check`: 250 tests.

### Decisions

- Hooks are counted by runs, not by records: companions and consequences do not create separate events, otherwise one run is counted twice.
- If the log of a version is silent about a hook, this is not "never used" but "not visible". Hence `n/a` and `≥`, not 0.

### Deviations

- Corruption was found and fixed in `docs/SPEC.md`: when the section about `drift` was inserted, the replacement string contained `` $` `` and duplicated the first half of the document inside a table. The contents of both copies matched, the duplicate was removed.

### What is left

- MCP servers from plugins are not parsed yet.

---

## 2026-12-20. Phase 1, step 5: `drift` and `budget --base`

### What was done

- **`daedalyze drift`** (`engine/src/drift.ts`, `cli/src/drift.ts`). It matches the components of each vendor pair by family; the matching rules and the format of the `drift` section are in SPEC, "Drift between harnesses". New in the contract: `HarnessAdapter.kinds` (the kinds a vendor can express), used for the status "the vendor has no counterpart".
- **`daedalyze budget --base <ref>`** (`cli/src/git.ts`). The base version is extracted without a checkout, the budget calculation moved to `budgetReports`, the delta is `budgetDelta`. Text: a total per vendor and agent and the rows of the components that changed; JSON: `reports` and `delta`.

### How it was checked

- `basic`: 8 matches; `CLAUDE.md`/`AGENTS.md` (0.96) and the agents `code-reviewer`/`reviewer` (found by text, 0.92) differ; `.claude/rules/api.md` is matched with `src/api/AGENTS.md` by directory; only Claude Code has the backward compatibility rule, the `release-notes` command and the `PostToolUse` hook.
- A real workspace: there are no Codex components, `drift` reports that there is nothing to compare.
- `budget --base` on a temporary git repository: an added skill and a changed `CLAUDE.md` are visible for the main agent and for a subagent; CRLF in the working copy against LF in the commit gives no false delta (a false +2 tokens per file before the fix); a launch from a subdirectory; an unknown ref and a directory without git give code 3.
- Security: in the repository's `.git/config`, a test sets `core.fsmonitor` and a smudge filter, both of which write a marker file; after `budget --base` there is no marker. It was checked by hand that the same `core.fsmonitor` fires on a plain `git status`, so the test is not vacuous.
- `pnpm check`: 242 tests.

### Decisions

- The `skill` family combines `skill` and `command`: a Claude Code command and a Codex skill do the same thing.
- Similarity is the Dice coefficient over sets of words: no dependencies, robust to reordered items. The 0.6 threshold is configurable.
- `drift` does not fail the build by default: differences are warn, absence is info. For CI there is `--fail-on warn`.

### What is left

- A pull request comment with the budget delta: in the GitHub Action (step 8).
- Synchronizing a component into another vendor's format: together with editing (phase 2).

---

## 2026-12-20. Phase 1: `coverage` improvements after the check

### What was done

- **Importer version on a session.** `HarnessAdapter.traceVersion`; the store writes it to `sessions.importer` and considers a session current only if both the files and the version match. An import fix no longer requires a `STORE_VERSION` bump (it was last raised, to 4, for the new column).
- **Hook labels.** The table shows `Stop → python hook_dispatch.py stop (local)` instead of `Stop:*:0.0`: the event, the matcher, the command with file names instead of paths. The column is as wide as the longest name, at most 80 characters.
- **Hint about `--user`.** If there are "not in config" components and the user layer is not loaded, the report suggests `--user`.
- **MCP from `~/.claude.json`.** `readHomeJsonPart` in `adapter-kit` and parsing in the Claude Code adapter (SPEC, "Launch directory, nested directories and the user layer", difference 5). Secret values are replaced; a test file contains the account email and has tokens in `env`, `headers`, arguments and the URL; the test checks that none of them are in the IR.
- **Disabled `.mcp.json` servers.** `disabledMcpjsonServers` from the settings and from `~/.claude.json` gives `load: "never"`, and `trace/never-used` is not reported for such a server.

### Check on a real workspace

- The missing MCP server was found: an MCP server of the local scope (HTTP, without `env`), 3 calls in 1 session. In the IR it has only `type` and `url` without the query.
- The four unused `.mcp.json` servers are not disabled in any layer: the `trace/never-used` findings stand.
- One skill is still "not in config".
- `pnpm check`: 228 tests.

### What is left

- The contents of Claude Code plugins (skills, agents, hooks, MCP) are not parsed.

---

## 2026-12-20. Phase 1: first check on a real harness

The user ran `daedalyze trace import` and `daedalyze coverage` on a real workspace: 8 Claude Code sessions and 6 Codex sessions. The contents of the logs were not opened; the analysis used the store metadata (vendor, `cwd`, number of events) and the output of `coverage`.

### Found and fixed

| Problem                                                                                                      | Cause                                                                                                                                                                                                                                                                                                              | Fix                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 14 sessions imported, 6 in the report, none from Claude Code                                                 | Recent Claude Code logs start with service lines (permission mode, snapshots) that have a `sessionId` but no `cwd`. The session search took the header by `sessionId` and `cwd`, while `importTrace` took it by `sessionId` alone, so sessions were saved without a `cwd` and the repository filter discarded them | The header is the first line with both `sessionId` and `cwd`. A test with a service line first. `STORE_VERSION` = 2: otherwise old records with an empty `cwd` would count as current, since the source files did not change                           |
| An empty table without an explanation                                                                        | Codex has sessions, but the config has no Codex components                                                                                                                                                                                                                                                         | `CoverageReport.vendorsWithoutComponents` and a line about it in the report text                                                                                                                                                                       |
| `dataviz` is "not in config"                                                                                 | A built-in Claude Code skill was missing from `builtins`                                                                                                                                                                                                                                                           | Added `dataviz`, `run`, `plugin-authoring`, `workflow-authoring`                                                                                                                                                                                       |
| `claude_ai_Gmail` is "not in config"                                                                         | A claude.ai account connector, it is not in any file                                                                                                                                                                                                                                                               | `VendorBuiltins.mcpServers` and a prefix with `*`; for Claude Code it is `claude_ai_*`                                                                                                                                                                 |
| The project's `Stop` hook has 174 runs and the user's `Stop` has 87, although its command is not in the logs | Claude Code records a hook run twice: an attachment with the command (`hook_success`) and, right after it, an attachment with the added context or message, without a command. The second was counted as a separate run and, having no command, was bound to all hooks of the event                                | An attachment without a command is merged into the previous run of the same event (the same `toolUseID`; for `SessionStart` the ids differ), and its decision (`modify`, `block`) moves to the run. Fixture S1 gained such a line. `STORE_VERSION` = 3 |
| Two `Stop:*:0.0` rows in the table                                                                           | Identical names from different layers                                                                                                                                                                                                                                                                              | `CoverageRow.layer`; the report text shows the layer on non-project rows                                                                                                                                                                               |

### Result

- The phase criterion is met on real logs: `trace/never-used` for the four MCP servers from `.mcp.json` that were not called in any of the 8 sessions.
- The binding works: hooks (`SessionStart`, `Stop`, `PreToolUse`/`PostToolUse`), two MCP servers of the project, nested `CLAUDE.md` files of subprojects, the skills of one of the subprojects.
- With `--user`, the user-layer skill is found in the config. One skill and one MCP server remain: they are neither in the project nor in the user layer (probably deleted, or they came from a plugin).
- After the hook fix: the project's `Stop` has 87 runs in 8 sessions, `SessionStart` has 22. The user's `Stop` and `SessionEnd` hooks (one command in `~/.claude/settings.json`) never appear in the logs: either they were added after these sessions, or Claude Code does not log their runs. To be checked on a fresh session.
- `pnpm check`: 226 tests.

### What is left

- ~~Without `--user`, user-layer skills end up in "not in config".~~ A hint was added.
- ~~Hook names in the table are node ids.~~ Done.
- ~~An importer version on every session.~~ Done (`traceVersion`).
- The adapter does not parse MCP servers of Claude Code plugins yet.

---

## 2026-12-20. Phase 1, step 2: Codex log import

### What was done

- **Rollout file format.** Compiled from the `openai/codex` sources for versions 0.20–0.180 and from the ccusage guide. The table is in SPEC, "Codex session logs". Local logs were not opened.
- **`adapter-kit/src/jsonl.ts`.** Shared import helpers: `readJsonLines` and `firstJsonLine` (they can read `.zst` through the zstd built into Node), `digestOf`, `utf8Size`, `isPathUnder`. The Claude Code parser was moved to them; its golden events file did not change.
- **`adapter-codex/src/trace.ts`.**
  - Discovery: a walk of `~/.codex/sessions`, the first line of each rollout, selection by `cwd`. Child rollouts of any depth are grouped under the root session.
  - Parsing:
    - prompts from `user_message`;
    - usage from `token_usage_record` or `token_count`, repeats are discarded;
    - tools of three generations (`shell`, `shell_command`, `exec_command`, `local_shell_call`, `custom_tool_call`);
    - paths from shell readers and `apply_patch`, skills from reads of `SKILL.md` and from `skills.read`;
    - MCP in three formats, denials and exit codes, `spawn_agent` and child rollouts, compaction, interrupted turns.
  - Files older than v0.33 are skipped.
- **The shared `source` check** in `traceConformanceSuite` reads `.zst`.

### How it was checked

- `pnpm check` is green: 224 tests.
  - 15 Codex tests: 6 shared ones; turns, usage, paths, statuses, a subagent, a compressed file; shell and patch parsing; discovery with the false prefix `app-old` and nested subagents.
  - Binding Codex events to the Codex part of `basic`: the skill `security-checklist` by reading `SKILL.md`, the agent `reviewer`, the MCP server `tracker`, `AGENTS.md` read by a child agent; the unknown one is `deploy-prod`.

### Decisions and deviations

- **Paths only for simple readers.** Shell parsing is a heuristic: no substitutions, variables or scripts. Search (`rg`, `grep`) and builds give no paths, so that reading a directory does not look like reading a component.
- **For Codex, `model.call.inputTokens` is the uncached input.** Codex `input_tokens` includes the cache, Claude's does not. The schema keeps the cache separately, so the cache is subtracted.
- **For Codex, `context.compacted.tokensBefore` is the input of the last request before the compaction.** The log does not contain the number itself. This is an estimate, but the event's `origin` stays `observed`; the `origin` field applies to the whole event.
- **The adapter does not declare built-in Codex agents and skills:** no list of them was found in the documentation.

---

## 2026-12-20. Phase 1, steps 1, 3, 4: Claude Code log import, store, binding, `coverage`

### What was done

- **Log format.** Compiled from public sources: the documentation, the claude-code-log code, ccusage discussions and Claude Code issues. The result is a table in SPEC, "Claude Code session logs". The user's real logs were not opened.
- **Event schema, IR 0.3.0.** A reference to the log line, paths of file tools, sizes in bytes instead of text, fields for linking subagents, hooks and calls. The full list is in SPEC, "Fields added in IR 0.3.0". `session.start.source` was renamed to `from`. The schemas were regenerated; the IR golden files changed only in `schemaVersion`.
- **Adapter contract.** `TraceSource` has `files` (the main log and the subagent logs). New optional `traceSources(repo, {from})` and `builtins`, the vendor's built-in agents and skills.
- **`adapter-kit/conformance`, `traceConformanceSuite`.** Events pass the schema; a session has exactly one start and one end; `source` points to an existing line; a tool result comes after the call; no line from the fixture's list of private text gets into the events; the output equals the golden file `expected/<adapter>.events.json`.
- **`adapter-claude-code/src/trace.ts`.**
  - Session discovery: directories in `~/.claude/projects` whose name equals the encoded repository root or starts with it, then selection by `cwd` from the log.
  - Parsing: `usage` counted once per response, prompts and turns, user commands (the sign is an `isMeta` line right after), skills, subagents in all three layouts, MCP, denials, hooks, `nested_memory`, compaction, API errors, lines repeated after a resume.
- **`packages/store`.** `TraceStore` on `node:sqlite`, without dependencies. Sessions and events are stored by the key (vendor, session id); a repeated import replaces the session; `isCurrent` skips unchanged logs by size and `mtime`. The file is `<user cache>/daedalyze/store.sqlite`. It is a cache: when the schema version changes, it is recreated.
- **`engine/src/trace.ts`.**
  - `bindEvents`: by name within a vendor, by path for any vendor (the rules are in SPEC, "Binding events to the IR").
  - `coverage`: rows by component, unknown components, the findings `trace/never-used`, `trace/unknown-component`, `trace/subagent-return` (threshold `budgets.subagent_return_tokens`), `trace/hook-blocks`.
- **CLI.**
  - Commands: `daedalyze trace import [path] [--from] [--home] [--vendor]`, `daedalyze trace list`, `daedalyze trace show <id>`, `daedalyze coverage`. The shared option is `--store <file>`.
  - A partially failed import gives code 2, the `error` threshold in coverage gives code 1.
  - `bin.ts` hides the experimental warning of `node:sqlite`.

### How it was checked

- `pnpm check` is green: 208 tests.
  - 14 Claude Code import tests: 6 shared and 8 of its own, including session discovery with a false match of the prefix `app` / `app-old`.
  - 5 store tests, 9 binding and coverage tests, 5 end-to-end CLI tests.
- An end-to-end run on a copy of `basic` with the fixture logs rewritten for it:
  - 2 sessions imported, on the repeated import 2 unchanged;
  - coverage: `release-notes` in 2 sessions; the unknown components are the skill `deploy-prod`, the nested `src/api/CLAUDE.md` and the hook `PostToolUse:MultiEdit`, which is not in the matcher `Edit|Write`;
  - a subagent returned 97 tokens with a threshold of 90: `error`.

### Decisions and deviations

- **Built-in Claude Code commands are not identified by a list.** `release-notes` is both a built-in command and a command in the fixture. A sign from the log itself is more reliable: a harness command adds its body as a separate `isMeta` line, a local built-in one does not.
- **Not everything is visible in the logs.** The loading of instructions at start and of path-scoped rules is not reflected in Claude Code logs. In coverage such nodes are marked `n/a` and do not count as "never used". Only `instructed` files are observable: they are read with a file tool.
- **Tool result tokens are not counted at import.** The text is no longer there, so the exact `resultBytes` is stored; tokens per turn are visible in `model.call`.
- **`agent.returned.totalTokens` is not filled from `toolUseResult.totalTokens`.** According to the documentation, that is only the subagent's last request. The total is counted from its `model.call` events in `agentPath`.
- **The store uses `node:sqlite`.** The specification's open question "SQLite driver for the npm package and the binary" is closed for npm; the Bun binary will need a `bun:sqlite` adapter behind the same interface.
- **Not done from "Findings from trace binding":** the share of MCP tools used (needs the server's tool list), repeated reads of a file, compaction frequency. Export to OTLP is not done either.

### What is left for this step

- A run on a real workspace: `pnpm dz trace import <repo>`, then `pnpm dz coverage <repo>`. This is the phase's completion criterion. I did not open the logs of the current session in `~/.claude/projects`.

---

## 2026-12-20. Step 5: the `daedalyze` CLI

### What was done

- The `packages/cli` package on `commander`: `run(argv, io)` returns the exit code, `bin.ts` sets it. The root has a `pnpm dz` script.
- `harness.ts`, `loadHarness`: finds the root, reads `.daedalyze/config.yaml`, calls `detect` and `parse` of all adapters (Claude Code, Codex, `custom`), merges the IR and adds `references` edges.
- Shared command options: `[path]`, `--launch <dir>`, `--user`, `--home <dir>`, `--format`. The user layer is read only with `--user`.
- `daedalyze scan`: an inventory by adapter, kind and load mode with a token estimate, the harness roots, the number of edges by type. `--tokens local|api|off`, `--format text|json`.
- `daedalyze lint`: `--format text|json|sarif`, `--fail-on error|warn|info|never` (`error` by default); this is the "threshold" from the exit code table.
- `daedalyze budget`: each vendor separately, through its `resolveContext`; by default the main agent and all agents, otherwise `--vendor` and `--agent`. Thresholds come from `budgets` in the config; exceeding `fail` gives code 1. `custom` is not part of the budget: its components are loaded only when instructed.
- `daedalyze graph`: `--format json|dot|mermaid`, `--rules`. The export is in `engine/src/graph.ts`: one cluster per vendor, dashed lines for `instructed`, dotted arrows for `references`.
- The JSON of all commands contains `formatVersion: 1` (the specification requires versioned output).
- The token count cache is in the user's cache directory, outside the repository (`$XDG_CACHE_HOME`, `%LOCALAPPDATA%` or `~/.cache`, then `daedalyze/tokens.json`), as SPEC says. `--no-cache` disables it.
- Exit codes as in SPEC: 0, 1 (`error` findings, a failed budget), 3 (a configuration error, a wrong option or path, no API key, a counting API error). Code 2 will appear with `daedalyze run`.

### How it was checked

- `pnpm check` is green: 174 tests. `packages/cli/test` has 16 tests of `run()` on the fixtures `basic`, `custom-spec`, `workspace`. `engine/test/graph.test.ts` covers DOT and Mermaid escaping. The cache tests write to a temporary directory through `XDG_CACHE_HOME`.
- A manual run:
  - `daedalyze scan fixtures/basic/repo`: Claude Code 13 nodes, Codex 10.
  - `daedalyze lint fixtures/custom-spec/repo`: 5 warnings, code 0; with `--fail-on warn`, code 1.
  - `daedalyze budget fixtures/basic/repo` matches the table of step 3b (195, 208, 176, 209).
  - The error branch of `--tokens api` was checked without a network: `ANTHROPIC_BASE_URL` pointed to a closed local port, code 3.

### Decisions and deviations

- **`--tokens api` only with an explicit flag.** File texts go to Anthropic; by default the count is local, and the report marks it as approximate.
- **`budget --base <ref>` is not done:** it needs git history, and the working copy is not in git. Postponed.
- **`lint --deep`** belongs to semantic rules with a model call. This is not phase 0.
- **`scripts/scan.ts` is kept** as a debug dump: it prints orphans and unresolved links in more detail than `daedalyze scan`.

---

## 2026-12-20. Step 3b: vendors' `resolveContext`

### What was done

- Before the implementation, the behavior was checked against the vendor documentation (Claude Code: sub-agents, skills, memory, mcp, context-window; Codex: agents-md, subagents, build-skills, config, mcp) and, where the Codex documentation is silent, against the `openai/codex` sources. The result is a table in SPEC, "Context composition by vendor".
- `adapter-kit`: `LoadedItem` gained `part: "name"` and `truncate`; `origin: "unknown"` is used for assumptions.
- `adapter-claude-code/src/context.ts`: the main agent and subagents (`agent`), `disable-model-invocation`, preloading of an agent's `skills` (up to 32), `omitClaudeMd`, deferred MCP schemas and `alwaysLoad`, a skill description limit of 1536 characters.
- `adapter-codex`: parsing calculates the shared `project_doc_max_bytes` budget of the `AGENTS.md` chain. The default is 32 KiB; the key is read from the `.codex/config.toml` of every directory from the root to the launch directory, the nearest one wins. The file that crosses the budget gets `ext.truncatedToBytes`, the following ones get `load: "never"` with `ext.notLoaded: "size-budget"`. `resolveContext` applies the truncation; skills are listed by name and path, MCP by name.
- `engine`: `nodeText` understands `part: "name"` (`null` for an MCP server), `truncateText` applies the vendor's limit, the budget counts the truncated text.
- The `basic` fixture: the agent `code-reviewer` has `skills: [security-checklist]`, the command `release-notes` has `disable-model-invocation: true`. The golden file changed only in `raw` and in the line ranges of these files.

### How it was checked

- `pnpm check` is green: 155 tests. Context tests of both vendors for the main agent and a subagent; the Codex budget with `project_doc_max_bytes = 100` (the root file is truncated to 100 bytes, the nested one is dropped); an unknown agent gives an empty context.
- Budget at start, `fixtures/basic`, local estimate:

  | Vendor      | Agent           | Tokens | By kind                             | Unknown       |
  | ----------- | --------------- | ------ | ----------------------------------- | ------------- |
  | Claude Code | main            | 195    | instruction 152, skill 25, agent 18 | MCP `tracker` |
  | Claude Code | `code-reviewer` | 208    | instruction 152, skill 34, agent 22 | MCP `tracker` |
  | Codex       | main            | 176    | instruction 144, agent 17, skill 15 | MCP `tracker` |
  | Codex       | `reviewer`      | 209    | instruction 144, agent 50, skill 15 | MCP `tracker` |

  The command `release-notes` left the Claude Code context (−14 tokens compared with step 3a) because of `disable-model-invocation`.

### Decisions and deviations

- **Corrected from the documentation:** Codex settings are read from the `.codex/config.toml` of every directory on the launch path, not only of the launch directory. The other `config.toml` keys (hooks, MCP) are still read only from the launch directory for now; this is recorded in SPEC.
- **The skill list of a Claude Code subagent** is not documented. It is included with `origin: "unknown"` so that the report shows this assumption instead of hiding it.
- **A Codex agent is counted by its whole TOML file**, not only by `developer_instructions`. This is a slight overestimate: the engine does not know the vendor's fields.
- **Skill list budgets** (1% and 2% of the context window) are not modeled: they need the model's window size. That is a separate parameter of the future CLI (`--model`).

---

## 2026-12-20. Step 4: basic lint without model calls

### What was done

`packages/engine/src/lint.ts`: a rule registry, `lint(ir, config)`, the `lint` section of the config; `sarif.ts`: `toSarif(findings)` to SARIF 2.1.0. A finding has a stable code, a level (`error`, `warn`, `info`), a file and line range, a message, a recommendation, a node id and related nodes.

| Code                             | Level | What it catches                                                                                                                                  |
| -------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `security/remote-script-hook`    | error | A hook downloads and executes a script (`curl … \| sh`, `bash <(curl …)`, `iwr … \| iex`)                                                        |
| `security/secret-in-config`      | error | A literal secret in the config of an MCP server or hook (provider key formats, a long value under a key like `*_TOKEN`); `${VAR}` does not count |
| `triggers/missing-description`   | warn  | A skill, agent or command has no description                                                                                                     |
| `triggers/short-description`     | info  | A description shorter than `minWords` words (4 by default)                                                                                       |
| `triggers/duplicate-description` | warn  | Identical descriptions on two components of the same vendor and kind                                                                             |
| `context/duplicate-rule`         | info  | The same rule text in several files of one vendor                                                                                                |
| `context/never-loaded`           | info  | An instruction that the vendor will not load from this launch directory (`ext.notLoaded`)                                                        |
| `dead/unreferenced-instructed`   | warn  | An `instructed` node that nothing references                                                                                                     |
| `references/unresolved`          | warn  | A declared link names a component that does not exist (`ext.unresolved`)                                                                         |
| `references/deprecated-target`   | warn  | An active component calls a `deprecated` agent or delegates to it                                                                                |

Configuration in `.daedalyze/config.yaml`:

```yaml
lint:
  rules:
    context/never-loaded: off
    triggers/short-description: { level: warn, options: { minWords: 6 } }
```

An unknown rule code or a wrong level is a `ConfigError`.

### How it was checked

- `pnpm check` is green: 146 tests. The rules are tested on synthetic nodes and on the golden IR of the fixtures; there are tests of the configuration and of SARIF.
- A run on the merged IR (all adapters found + `linkReferences`):
  - `basic`: 1 finding, `info context/never-loaded` for `src/api/AGENTS.md` (Codex, below the launch directory).
  - `custom-spec`: 5 findings: 3 `references/unresolved` (`glossary`, `human`, `rollback-plan`) and 2 `dead/unreferenced-instructed` (`legacy-reviewer`, the `security` policy).
  - `workspace`: no findings.

### Decisions and deviations from the spec

- **Rules that lack data in the IR are not implemented:**
  - a hook matcher does not match any tool: this needs the vendor's tool list; it is vendor semantics and belongs in the adapter;
  - all tools of an MCP server are denied, unrestricted shell permission: the adapters do not build `permission` nodes yet;
  - a hook blocks a tool that an agent needs;
  - MCP tool schemas are heavier than the threshold: this needs `tools/list`.
- **Rules that need a model** (descriptions overlapping in meaning, contradicting rules, unverifiable wording) stay in the `--deep` set.
- **Lint does not catch identical rules across vendors** (`CLAUDE.md` and `AGENTS.md` in `basic`): that is the `daedalyze drift` report of phase 1.
- **"Nothing references the component"** applies only to `instructed` nodes. The model chooses vendor skills and agents by description, so the absence of references to them does not mean they are dead.

---

## 2026-12-20. Step 3a: token counting and static budget

### What was done

A new package `packages/engine` (it depends only on `ir` and `adapter-kit` and does not import adapters):

- `tokens.ts`:
  - `localCounter()` is a local estimate, js-tiktoken `o200k_base`, `method: "local"`.
  - `anthropicCounter()` is an exact count through `messages.countTokens` of the official SDK `@anthropic-ai/sdk`, default model `claude-opus-5-5`, `method: "api"`. The overhead of the message wrapper is measured once and subtracted. The SDK takes credentials from the environment (`ANTHROPIC_API_KEY` or an `ant auth login` profile).
  - `CachedCounter` is a cache by counter id and SHA-256 of the text, a file in `.daedalyze/cache/` (which is in `.gitignore`).
- `content.ts`: `nodeText` is the text a node puts into the context. The metadata of a skill, agent and command is `name: description`; a Markdown body goes without frontmatter; MCP servers give `null` (tool schemas are not known statically); hooks, permissions and plugins do not go into the context.
- `budget.ts`:
  - `computeBudget(ir, resolveContext, point, …)`: context rows with tokens, the total, a breakdown by kind, a list of nodes of unknown size.
  - A check of the thresholds `budgets.always_loaded_tokens` and `budgets.per_agent.<agent>.always_loaded_tokens` from the config (Zod, errors are `ConfigError`).
  - `withTokens(ir)` fills the `tokens` field of nodes.

### How it was checked

- `pnpm check` is green: 136 tests. The counters (including the API counter with a fake client), the cache with saving to a file, `nodeText`, the budget and the thresholds are tested on the golden IR of `fixtures/basic`, without importing adapters.
- Local estimate of the context at start (Claude Code, the shared `resolveContext`):

  | Fixture                      | Launch directory | Tokens | By kind                                         | Unknown      |
  | ---------------------------- | ---------------- | ------ | ----------------------------------------------- | ------------ |
  | `basic`                      | `.`              | 209    | instruction 152, skill 25, agent 18, command 14 | 1 MCP server |
  | `workspace` (+ `user` layer) | `.`              | 63     | instruction 37, skill 26                        | 0            |
  | `workspace` (+ `user` layer) | `shop-api`       | 104    | instruction 50, skill 40, agent 14              | 0            |

### Decisions and deviations from the spec

- **js-tiktoken for Claude only as a rough estimate.** It is an OpenAI tokenizer: for Codex it is almost exact, for Claude it undercounts by about 15–20% on prose and by more on code and non-English text. The number keeps the `local` mark; decisions about a Claude budget need the API mode.
- **Counting through the API only on explicit request.** It sends the contents of harness files to the provider; under the local-first principle this happens only with a flag. In the CLI this will be `--tokens api`.
- **The token cache is a JSON file for now**, in `.daedalyze/cache/`, not SQLite as in the spec: the store (`store`) is part of phase 1.
- **The MCP schema threshold (`mcp_schema_tokens_per_server`) is not checked statically:** the size of the schemas is known only from `tools/list`. Such servers go to `unknown` in the report.

### What is left in step 3

- The vendors' `resolveContext`: done in step 3b.

---

## 2026-12-20. Tasks after the first run on a real harness (`docs/TASKS.md`)

### What was done

| Task                                  | Result                                                                                                                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. IR 0.2.0                           | The `document` node, the `references` edge, the `instructed` mode, `AgentNode.status`, `SkillNode.triggers`; `scope` moved to the common fields; `instructedBy` in `adapter-kit`        |
| 2. Workspace roots and the user layer | `discoverRoots`, `RepoRef.launchDir`/`homeDir`, launch directory semantics for Claude Code and Codex, the Claude Code `user` layer, protection of forbidden files in the home directory |
| 3. The `custom` adapter               | The `adapter-custom` package, a Zod config schema, `linkReferences` in `adapter-kit`                                                                                                    |
| 4. Rule selection                     | `ext.ruleConfidence` and `ext.ruleSignal`, the `strict`/`all` modes, extensible markers, `readConfig` and `ConfigError` in `adapter-kit`                                                |
| After the tasks, step 2               | `scripts/scan.ts`: three adapters, `mergeIR`, `linkReferences`, roots, `ext.unresolved`, `instructed` nodes without incoming references                                                 |

### How it was checked

- `pnpm check` is green: typecheck, Biome, 128 tests in 10 files (before this work, 41 tests in 4 files).
- Fixtures and golden files:
  - `basic`: both vendors; the golden files changed only as expected (the schema version, `ext` of rules, the nested Codex `AGENTS.md` became `never`).
  - `workspace` is new: two nested projects, a fake `home/` with decoy files; a test checks that their contents do not get into the IR.
  - `custom-spec` is new: a synthetic `.ai/` (3 agents, 4 skills, 2 policies, 3 documents, `_index.yaml`) and a `CLAUDE.md` with "Always read" and a routing table.
- The repository is not under git: before each `pnpm test:update` the golden files were copied, and the diff was checked with a script that ignores key order.
- `scripts/scan.ts` on `fixtures/custom-spec/repo`: 22 nodes, 29 edges, 13 of them `references`; 3 unresolved links (`glossary`, `human`, `rollback-plan`); 4 `instructed` nodes without incoming references.
- `scripts/scan.ts` on `fixtures/workspace/repo --launch shop-api --user`: the nested `CLAUDE.md` files and the `shop-api` skill became `always`/`on-invoke`, the `shop-api` agent and hook appeared, the neighboring `shop-web` is excluded.

### Decisions and deviations from the plan

- **Rule selection.** The markers from the plan alone made `strict` discard almost all real requirements (they are written in the imperative mood without markers). A second signal was added: an imperative verb at the start of an item. Description: SPEC, "Rule selection".
- **Load semantics** were checked against the vendor documentation as of 2026-12-20; the differences from the plan are recorded in SPEC, section "Launch directory, nested directories and the user layer". The main points: Claude Code loads the configuration of the launch directory's ancestors; for nested directories, only `CLAUDE.md`, rules and skills are loaded conditionally; `settings.json` is read only from the launch directory; Codex loads nothing below the cwd.
- **`scope` in the common fields** within the same unreleased version 0.2.0: a nested skill can be conditional too.
- **The conformance suite** accepts `vendors`, `layers`, `launchDir` and a fake `home/`; the check for a non-empty context at start applies only if the IR has `always` or `on-invoke` nodes.

### What is left

- Steps 1 and 3 after the tasks: put the config into `.daedalyze/config.yaml` of the real workspace and repeat the run (`pnpm tsx scripts/scan.ts <workspace> --user`). Expected: about 22 agents, 45 skills, 6 policies, documents, 4 nested skills, nodes of the `user` layer.
- The Codex user layer, `.codex/` of intermediate directories, project trust.
- Claude Code: the managed layer, plugin contents, MCP from `~/.claude.json`, `@path` imports, `CLAUDE_CONFIG_DIR`, `overrides` edges.
- The Codex part of the documentation check is based on `learn.chatgpt.com` and the `openai/codex` sources; recheck it on an installed Codex.

---

## 2026-12-21. Calm UI design by default (`docs/design/calm.md`)

### What was done

- The themes `ide` (default), `light`, `dark`, `redline` instead of `redline` / `ide`. The calm look has one palette, through `light-dark()`; `ide` takes the `--vscode-*` variables, `light` and `dark` do not use them.
- `theme.css`: the base is the calm look (the IDE font, normal case, 4/6 px corner radii, bordered cards, segmented controls in a tray, pill counters, a shadow only on popups). Redline moved to the "Redline skin" section: cut corners, condensed caps, glow.
- Screen CSS: the same "Redline skin" section at the end of each file; Loadout cards without gradients, the component kind is a 3 px stripe. Labels of the session chart and of the limit marks are no longer written in caps in the markup.
- Header: the theme segmented control was replaced by a settings menu (an icon): the workspace path, the token counting method, four themes, in VS Code a link to `daedalyze.theme`, Import logs and Reload. Reload in the header is an icon.
- Command palette: "Theme: …" for the four themes.
- VS Code: `daedalyze.theme` is `ide | light | dark | redline`, `ide` by default; the dependency on the editor's high-contrast theme was removed (`ide` takes its colors anyway).

### How it was checked

- `pnpm check` is green: 532 tests in 49 files. There are 15 Biome warnings (there were 14), all `noDescendingSpecificity`; the one new warning is in `session.css`, the skin rule `.ss-stat b` after `.ss-stat[data-tone="accent"] b`, and their properties differ.
- Demo screenshots: Context in `dark`, `light`, `redline`, 420×800 `dark`; the palette in `light`; Session in `light`. Redline looks the same as before the changes.

### What is left

- There is no screenshot of the open settings menu: the demo has no flag that opens it.
- The `▲1` badge on Loadout cards is still a square yellow plate.

### Responsive layout (the same day)

- `scripts/shot.ts --overflow`: after the screenshot it prints the elements that extend past the right edge of the window, except blocks with intentional horizontal scrolling.
- A run of 8 screens × 360×800, 420×700, 520×800, 640×800, 760×900, 900×420 (theme `dark`): nothing extends past the edge; 1440×900 is unchanged. At narrow widths the Usage map scrolls inside its own frame, as intended.
- The `@media` rules that reduced the huge Redline headings at narrow widths enlarged the calm ones (22 → 28–34 px): they moved to the Redline skin (`loadout.css`, `firstrun.css`, `session.css`, `vendors.css`).
- The session's "Key moments" are chips with rounded corners and a colored dot (in Redline, the former thick edge); "To fix" in the queue bar no longer capitalizes every word.
- `pnpm check` is green, 532 tests; 14 Biome warnings, as before the theme work.

## 2026-12-23. New logo mark and README header

- The brand sources are in `docs/assets/`: the mark for light and dark backgrounds, monochrome, the tile, the favicon, `pluginIcon*` for the future JetBrains plugin, the README header (`readme-header-*.svg`, text converted to outlines).
- Web UI: a favicon (`packages/ui/public/`) instead of an empty one, the new mark in the header, in brand colors in all themes.
- VS Code: the Marketplace icon, a monochrome activity bar icon, separate tab icons for the light and dark themes; `icon-marketplace.svg` was removed, the source is `docs/assets/app-tile.svg`.

## 2026-12-23. Check before 0.1.1

- Every command from the README was run on a temporary copy of `fixtures/basic` with a separate store; `run` and the commands that call a model were run only with `--dry-run`. The YAML examples from the README pass `dataset validate`.
- Fixed: when two processes opened a new store at the same time, it failed with `database is locked` or `duplicate column name`. The database setup is in `packages/store/src/open.ts`.
- Documentation: `dataset generate` and `rules suggest` also call a model; the Codex user layer is not read; run results are in the data directory, not in the cache.

## 2026-12-23. Live, step 1: running sessions and the event stream

Described in the specification: "Live: watching a session" and "Running Claude Code sessions".

### What was done

- `adapter-kit`: `liveSessions` and `followTrace` in the contract; `JsonlTail` reads appended JSONL lines; the conformance suite compares following a growing log with the import.
- Claude Code: `SessionReader` is split into `LogReader` (one file, reading can go on later) and `SessionLinks` (subagents and the calls that started them). Import and following share the code. The list of running sessions comes from `~/.claude/sessions/<pid>.json`, the fallback is recently changed logs.
- Server: `live/list` and `live/events` (a cursor and a wait for news), the same methods in the relay of the VS Code extension.
- CLI: `daedalyze live` with `--list`, `--session`, `--new`, `--all`, `--format json`.

### How it was checked

- `importTrace` before and after the refactoring gives byte-identical output on 7 closed sessions of this repository (9,468 events), so `traceVersion` was not raised. `followTrace` gives the same events on them.
- `daedalyze live` followed a real running session and showed its calls.
- The tests found a bug: after the last session closed, an empty registry counted as missing, and the session was listed as running for 2 more minutes. Fixed.

### Decisions

- A request that waits instead of a subscription: it works over HTTP too, and there is nothing to clean up after a client leaves.
- When following, `agentId` of `agent.spawned` is known earlier than on import (from `.meta.json`, not from the agent's result).

### What is left

- The registry was checked only on Windows, not on macOS and Linux. Sessions of `claude -p` were not checked in it.

## 2026-12-23. Live, step 2: the screen

### What was done

- `packages/ui/src/screens/live/`: the list of running sessions, the wait for a new one, the screen of one session. Addresses: `#/live`, `#/live/new`, `#/live/<vendor>/<id>`; the last navigation entry, Alt+8.
- `model.ts` (events → nodes, links, calls, context parts, feed), `feed.ts` (the waiting request, retry after a failure), `stage.ts` (schedule of animations), `LiveCanvas.tsx` (the canvas). The first three have no DOM and are covered by tests.
- Drawing shared by the canvases moved from `GraphCanvas.tsx` to `graph/draw.ts`; the layout is the same `Simulation`.
- The demo plays a made-up session (`demoLive.ts`); `scripts/shot.ts` got `--motion` and `--after`.

### Decisions

- The price of a call comes from the growth of the context between model replies, not only from bytes. On 7 real sessions (276 cases with one result between replies) the growth was never negative, and the median is 2–3 bytes per token, so the usual "4 bytes per token" would understate the price by about half.
- Reading the file of a component goes to the node of the component, not to `Read`.
- The ring around an agent shows the shares of its context. How full it is, is not shown: the log does not have the window size.
- Up to 10 unused components of each kind are drawn, the rest are counted in the caption.

### How it was checked

- The screen followed a real running session. It showed that images have no size in the log and that long paths on nodes cannot be told apart; both fixed.
- The canvas draws about 20 frames per second while the model thinks or a call runs, and none for an idle session.
- Screenshots in the themes `light`, `dark`, `daedalyze` at 420, 800 and 1400 px; nothing extends past the edge at 420 and 800 px.

## 2026-12-23. Live: text of commands on request

### What was done

- `followTrace(source, { texts: true })` gives the text of a call next to its event; `live/events` got `texts`, the answer `events[].text`.
- `server/src/call-text.ts` removes secrets, e-mail addresses and the user's paths (also as Git Bash writes them, `/c/Users/…`), one line of up to 300 characters. It builds on `redact` from `dataset mine` and adds forms of the command line: `X_TOKEN=`, `--password`, `curl -u`, `Authorization:`, URL parameters.
- The "Show commands" button on the Live screen: the command on a line of its own under the call. Off by default.

### Decisions

- The text travels next to the event, not inside: the IR schema did not change, and there is nothing that could write it to the store.
- The server follows a session with and without texts separately, so texts are in memory only while somebody asks for them.
- When switched off, the text disappears from the screen at once, without waiting for the server.

### How it was checked

- 6 running sessions of this repository: no text without `texts`, 365 with it, and no home directory paths in them.
- A test: a hostile text of 100,000 characters and more is processed without hanging.

### What is left

- `daedalyze live` in the terminal has no text of commands.

## 2026-12-23. Workflow agents in Claude Code sessions

Found on the Live screen: 16 agents worked in a session, and none of them was on the graph.

### Cause

Claude Code writes the logs of agents of the `Workflow` tool to `<session>/subagents/workflows/<run id>/`, and the adapter read only `subagents/`. Neither following nor the import saw them. In one session of this repository 3.4 of 5.8 million written tokens were lost this way.

### What was done

- The logs are found and placed under the agent that called `Workflow`: `runId` from the result of the call is the directory name.
- Such an agent has no call of its own, so `agent.spawned` is taken from the start of its log, without `callId`; `agent.returned` when its result appears in `journal.jsonl`. Only agent ids are read from the journal.
- `traceVersion` 5: old sessions are read again on the next import. New fixture S5; the earlier events of the golden file did not change.
- Live: every group of subagents has its own node, color and names of the runs around it; a phase of a workflow is a group. Name and group travel next to `agent.spawned` (`run`), not inside the event.
- The palette `--dz-agent-1…8` was chosen with a validator: neighboring colors can be told apart with color blindness too, the last pair only together with its label.

### How it was checked

- A copy of a real session with 40 workflow agents at two moments: both phases, all names and colors are visible.

### What is left

- Imported sessions have no names: the agents are called `workflow-subagent` there.

## 2026-12-23. Live, step 3: replay of sessions

### What was done

- `live/events` got `past`: it also gives a session that has ended, from the log or, without one, from the import. `followTrace` got `ended`.
- `ui/src/screens/live/player.ts`: `Player` stands between the feed and the screen. At the edge it hands on the events of the feed as they are; otherwise it keeps its own model up to the chosen moment and its own clock.
- The bar under the canvas: play and pause, steps through prompts, failures, denials and compactions, a slider with marks, the time of the log, speed 1–100×, "Live".
- Entry points: "Replay" on the session page and the five latest imported sessions on the Live screen.
- Commands can now be switched on for an ended session too.
- Layout of large sessions: the force of a spring is divided by the number of links of the node, links of agents at rest are paler, overlapping labels give way to more important ones.

### Decisions

- Waits longer than 3 seconds are cut short on the bar, the time next to it is real.
- Rewinding builds the model again, without snapshots: at most 34 ms on the largest session.

### How it was checked

- A session of this repository, 18,669 events, a log of 118 MB: loaded in 1.4 s, seeking to any place takes up to 34 ms, at 100× the browser draws about 165 frames per second without a task longer than 50 ms.
- Tests of the player: shortened waits, playing to the end, seeking, leaving the edge of a running session and coming back, keeping the place when commands are switched on.

### What is left

- Not checked by hand in the VS Code panel.
- Codex: running sessions are step 4. Past Codex sessions are played from the import, without the text of commands.

## 2026-12-23. Live: hints

### What was done

- `ui/src/screens/live/hints.ts`: seven rules over calls, hooks and compactions, described in the specification under "Live: watching a session". The model feeds them while it folds events, so the hints always belong to the moment shown, also after rewinding.
- The "Hints" tab next to the feed, marks on the playback bar, a jump from a hint to its moment.
- `main` with the JetBrains plugin and the English documentation is merged; the Live sections are translated.

### Decisions

- The thresholds were set on the Claude Code sessions of this repository. The first version gave 60 hints for the largest session, most of them wrong: 10,000 tokens are a third of the context of any fresh subagent, and screenshots that a script had written again counted as read twice. Now a heavy result needs 20,000 tokens, and a repeated read needs a result of the same size.

### How it was checked

- 15 sessions of this repository: 12 have no hints, the others 1, 7 and 8 (the last one has 6,337 calls). All but one are reads of large files, each 22–56% of the context; the other is a tool denied 7 times.
- The rules that did not fire on real sessions (read again, same failure, stuck, hook blocks, context full again) are covered only by tests.

### What is left

- The thresholds are constants; `.daedalyze/config.yaml` cannot change them.
- Hints are not shown in `daedalyze live` or on the session page.

## 2026-12-23. Live: room before a compaction; check of the action bundle

### What was done

- `live/limits`: at what size the contexts of each model were compacted, from the imported sessions. The Live screen and `daedalyze live` subtract the current context from it.
- `pnpm check` ends with `check:action`, which builds the bundle of the GitHub Action in memory and compares it with `action/dist`. Before, only CI noticed a stale bundle.

### Decisions

- The limit is learned and not taken from a table of window sizes: it depends on the vendor's version and settings, and a table would go out of date.
- The median, because single compactions come much earlier: 21 of 25 in the sessions of this repository were at 367,000–378,000 tokens, the others at 225,000–329,000.
- Compactions the user asked for do not count.

### How it was checked

- Sessions of this repository: 369,242 tokens for one model (7 compactions) and 368,488 for the other (17). The first answer takes 19 ms, the next one 2 ms.

### What is left

- The number of requests left is a plain average; how well it predicts was not measured.
- Without imported sessions, and without a compaction in the session itself, the room is unknown.

## 2026-12-23. Live: notices

### What was done

- "Notify me" on the Live screen: a running session waits for the user, ended in the middle of its work, or, if it is open on the screen, may be stuck. Off by default. Browser notifications in `daedalyze ui`, messages of the editor in VS Code.
- `live/list` takes `cursor` and `waitMs` and answers when the list changes, like `live/events`.
- The `focus` message with the route `live` and a session opens that session on the Live screen; before, it opened its page.

### Decisions

- The page waits for the server instead of polling: browsers slow down the timers of pages in the background, where notices matter most.
- No session title in a notice: it may retell a prompt, and the notification centre of the system keeps it.

### How it was checked

- `daedalyze ui` in headless Chrome with a session file made for the test: the notice came 0.75 s after the status changed, with another screen open; its click led to the session; the end of the session gave the second notice.

### What is left

- The VS Code message and the "stuck" notice are covered by tests only; how the system shows a browser notification was not looked at.
- Waiting for a permission is not visible in the log; it needs hooks the user opts in to (step 4).
- The page cannot tell that the user is looking at the terminal of the session: the notice comes then too.
- The JetBrains plugin shows no notices, and the switch is hidden there.

## 2026-12-23. VS Code: no stale components after a server failure

- The Components view drops an answer of `workspace/ir` that arrives after the server failed. Before, it filled the emptied tree again and removed the error message. The Problems panel already had this guard.
- Noticed through a failure of `extension.test.ts` on the slow macOS machine of CI. The order of events is reproduced in `components.test.ts`; that it was the cause in CI is concluded from the code.

## 2026-12-23. Live: step 4 specified

- Correction: that a session waits for a permission can be seen without hooks. Claude Code has the status `waiting` with a reason, documented for `claude agents --json` and present in the registry file Live reads; the adapter turns it into `unknown`. The entry on the notices above says otherwise.
- Step 4 of Live is split: 4a the status `waiting`, 4b Codex, 4c hooks. The hooks are only a proposal: after 4a they add nothing but the start of a call.
- Read: the Claude Code pages on hooks and agent view, and the program text of 2.1.288. Not seen: a registry file of a session that waits for a permission. No code was changed.

## 2026-12-23. Live: waiting for a permission or an answer (step 4a)

- The status `waiting` with a reason goes from the registry of Claude Code to the list, the state line, the graph, `daedalyze live` and the notices.
- The notice of an ended turn now only says "waits for you": in VS Code the same status may stand for an open permission dialog.
- Checked with registry files made for the tests, by the words in the vendor's documentation, then by hand on a real session in a terminal: works. Not checked: sessions of the VS Code extension, which may write `idle` while a permission dialog is open.
