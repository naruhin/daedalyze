# Feature backlog

Proposed features by priority, each with a short specification. [`SPEC.md`](SPEC.md) stays the source
of truth for behaviour, [`PROGRESS.md`](PROGRESS.md) for what is done. Written on 2026-12-23.

**The aim of the next stage** (since 2026-12-25): prove that the parts of a harness work. "Does this skill change
anything?" should take one command and give an answer that can be trusted and shown to others. The stage before closed
the loop "find a problem → fix it → show that nothing got worse".

**Since 2026-12-26 also:** Design and Launch, two of the six words of the README, get features of their own. The table
under [Six words](#six-words) says what stands behind each word.

## How to use this list

- **Must have**: without it the loop does not close, or a new user does not see the value.
- **Important**: clear value, but the product works without it.
- **Nice to have**: take it when the tiers above are done or users ask for it.
- **Size** is relative: S is one package, M is several packages, L needs steps of its own.
- **Spec** says whether `SPEC.md` covers the feature. For "partly" and "new", amend `SPEC.md` first.
- A finished task gets state "Done" here and an entry in [`progress/`](progress/README.md).

Every task also has to meet the common conditions: `pnpm check` is green, tests cover the new
behaviour, vendor semantics stay in the adapters, and no prompt or result text enters the store.

## Overview

| ID  | Feature                               | Priority     | Size | Spec                 | Depends on | State       |
| --- | ------------------------------------- | ------------ | ---- | -------------------- | ---------- | ----------- |
| M1  | Safe writing to the harness           | Must have    | L    | Partly (Editing)     | —          | Done        |
| M2  | Fixes from the Fix queue              | Must have    | M    | Partly (Editing)     | M1         | Done        |
| M3  | `dz optimize`                         | Must have    | L    | Specified            | M1         | Done        |
| M4  | "What matters now" on the home screen | Must have    | M    | Specified            | —          | Done        |
| M5  | Session names people can tell apart   | Must have    | M    | Specified            | —          | Done        |
| M6  | Summary from `dz` without arguments   | Must have    | S    | Specified            | M4         | Done        |
| M7  | `dz prove <component>`                | Must have    | L    | Specified            | —          | Done        |
| M8  | Result card                           | Must have    | S    | Specified            | M7         | Done        |
| I1  | Transfer between vendors              | Important    | L    | Partly (phase 3)     | M1         | Done        |
| I2  | Compaction forecast                   | Important    | M    | Specified            | —          | Done        |
| I3  | Session notifications                 | Important    | M    | Specified            | I2 in part | Done        |
| I4  | Hints outside the Live screen         | Important    | M    | Specified            | —          | Done        |
| I5  | Automatic refresh in the browser      | Important    | M    | Specified            | —          | Done        |
| I6  | More security lint rules              | Important    | M    | Partly (Static lint) | —          | Done        |
| I7  | Codex on a par with Claude Code       | Important    | L    | Partly               | —          | In progress |
| I8  | Test runs from the UI                 | Important    | L    | Specified            | I9         | Done        |
| I9  | `dz doctor`                           | Important    | S    | Specified            | —          | Done        |
| I10 | Custom harnesses in any layout        | Important    | L    | Partly (`custom`)    | —          | Done        |
| I11 | Copilot CLI adapter                   | Important    | L    | Yes                  | M1         | In progress |
| I12 | Cursor adapter                        | Important    | L    | Specified            | M1         | In progress |
| I13 | Grok adapter                          | Important    | L    | New                  | M1         | Deferred    |
| I14 | Comparing models                      | Important    | M    | Specified            | —          | Done        |
| I15 | Scenarios in CI by a label            | Important    | M    | Specified            | —          | Done        |
| I16 | Usage counted for the whole team      | Important    | M    | Specified            | —          | Done        |
| I17 | Team policy                           | Important    | L    | Specified            | —          | Done        |
| I18 | Comparing two machines                | Important    | M    | Specified            | I9         | Done        |
| I19 | Checking the result with code         | Important    | L    | Specified            | —          | Done        |
| D1  | `dz new`: creating components         | Important    | M    | Specified            | M1         | Done        |
| D2  | `dz init` and blueprints              | Important    | L    | Partly (Blueprints)  | D1, I1     | Done        |
| D3  | Creating hooks and MCP servers        | Important    | M    | Specified            | D1         | Done        |
| D4  | Workflows on the Structure screen     | Important    | L    | Specified            | D3         | Done        |
| L1  | `dz launch`                           | Important    | M    | Specified            | I9         | Done        |
| L2  | A trial session                       | Important    | M    | Specified            | L1         | Done        |
| N1  | Trends over time                      | Nice to have | M    | Specified            | —          | Done        |
| N2  | Automatic import of new logs          | Nice to have | S    | New                  | —          | Done        |
| N3  | Explanations of terms in place        | Nice to have | S    | Specified            | —          | Done        |
| N4  | Token counts with a sense of scale    | Nice to have | S    | Specified            | —          | Done        |
| N5  | OpenCode adapter                      | Nice to have | L    | Yes                  | M1         | Done        |
| N6  | Several repositories in one table     | Nice to have | M    | Specified            | —          | Done        |

**Suggested order** (since 2026-12-26): nothing that can start at once is left. I7 and I11 wait for keys, the check of I12 for an account; they can be done whenever there are some.

**For teams** (added on 2026-12-25): I16, I17, I18 and N6 answer questions one developer or one repository cannot
answer alone. None needs a server, an account or telemetry; what goes to a colleague is a file that people pass on themselves.
Not planned: rankings of developers and costs by person. A tool that watches people gets no data from them.

**Not now:** the component library, I13 (Grok) and new looks of Live. The workflow canvas is planned again since
2026-12-26, with a first part in D4.

### Six words

The README promises six things. Every one needs a command that does it.

| Word    | What it means here                                                                 | Done                                                                                    | Open |
| ------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---- |
| Design  | Make a harness, or a part of it, that does not exist yet                           | `dz new`, `dz init`, `dz handoff`, Structure                                            | —    |
| Analyze | What is loaded, what it costs, what is used                                        | `scan`, `budget`, `lint`, `policy`, `coverage`, `usage`, `trends`, `report`, `overview` | —    |
| Evolve  | Change it, and know that it got better                                             | `optimize`, `edit`, `lint --fix`, `prove`, `run --model`, Tests                         | —    |
| Debug   | See what happened in a session, and why                                            | Live, replay, hints, `doctor`, also against another machine                             | —    |
| Adapt   | The same harness for another vendor                                                | `drift`, `transfer`, adapters, custom sources                                           | —    |
| Launch  | Bring it to work: check it, start a session with it, release a change of it safely | `launch`, also as a trial; `report`, the Action                                         | —    |

Launch is not hosting or deployment of agents: that stays a non-goal of `SPEC.md`.

**Order of vendors:** I7 (Codex) → I10 (custom harnesses) → I11 (Copilot CLI) → I12 (Cursor) → I13 (Grok)
→ N5 (OpenCode). New adapters were deferred on 2026-12-25; N5 was taken up on 2026-12-27, I13 still waits.

---

## Must have

### M1. Safe writing to the harness

**Problem.** `adapter.write` knows one operation, `remove`, and its edits are applied only to a copy of
the repository, for ablation. Nothing can change the real harness.

**Scope**

- New patch operations: replace the text of a component, set or delete a metadata field, create a
  component. An adapter refuses, with a reason, what it cannot express.
- A preview: the file diff, new and resolved lint findings, and the change of the context budget.
- Applying a previewed change to the working tree, from the server and the CLI.
- Fill the gaps of `remove`: hooks and MCP servers in Codex `config.toml`.

**Requirements**

- Nothing is written without a preview and a confirmation of that exact preview.
- If a file changed after the preview, the write is refused and a new preview is offered.
- Only project and local layers are written. Paths that leave the repository, also through symlinks,
  are refused.
- Comments, formatting and line endings outside the edited part stay as they were.
- A change to several files is applied as a whole or not at all.
- The user is warned when an affected file has uncommitted changes; undo is done with git.

**Done when**

- Parse → write → parse gives no unintended difference on all fixtures for both vendors.
- Tests cover a stale preview, a path outside the repository, CRLF files and a failure halfway.

**Out of scope.** Editor forms for every entity, the component library, the canvas.

### M2. Fixes from the Fix queue

**Problem.** A finding explains what is wrong and recommends a fix, but the user has to make it.

**Scope**

- A finding may carry one or more fixes: a title, a patch, and whether the fix is mechanical or needs
  the user's input.
- First fixes: remove a component that is never used, remove a duplicated rule, add a missing
  description (the user types it), repair an unresolved reference when there is one clear candidate.
- A **Fix** button in the queue and on the component page, opening the preview of M1.
- `dz lint --fix`: shows the diff of the mechanical fixes and asks before writing.

**Requirements**

- "Never used" is offered as a removal only with enough imported sessions; the preview states how many.
- Without a safe fix there is no button, only the recommendation as today.
- After writing, the queue refreshes and the finding disappears without a manual reload.

**Done when**

- Each of the first fixes has a test that applies it and checks that its finding is gone and no new
  finding of level `error` appears.
- The whole flow works from the keyboard, in the browser and in the IDE shells.

### M3. `dz optimize`

**Problem.** The what-if switches on the Context screen show what one component costs. The user still
has to decide which ones to change, and cannot see whether the behaviour suffers.

**Scope**

- `dz optimize [path]` prints a plan ranked by tokens saved per session start. Proposals: remove what
  is never used, load instructions conditionally where the vendor supports it, move long instructions
  that are rarely needed into a skill.
- Each proposal has its saving, its evidence, its risk and the resulting patch.
- `--apply` goes through the preview of M1. `--verify` runs the scenarios before and after in the
  sandbox and compares the scores.
- `--format json`, versioned by `formatVersion`.

**Requirements**

- The plan needs no model and no network. `--verify` shows a cost estimate and asks, like `dz run`.
- Facts and estimates are told apart with the existing origins `observed` and `computed`.
- Components that logs cannot prove unused (gaps in hook logs, few sessions) are listed as unknown,
  never proposed for removal.
- The total takes overlapping proposals into account.

**Done when**

- On a fixture with known dead weight the plan names exactly those components, and the promised saving
  equals the difference `dz budget` reports after applying it.
- `--verify` reports a lower score as a regression with exit code 1.

### M4. "What matters now" on the home screen

**Problem.** The UI has eight main screens and a Fix queue ordered by technical tiers. A new user does
not know where to start.

**Scope**

- Three to five statements at the top of the Context screen, in plain language, each with one action.
  Examples: "4 skills were never used in 32 sessions and cost 6,100 tokens at every start", "A hook
  blocked 7 calls in the last session".
- Sources: findings, dead weight, drift, recent sessions, rule statuses.
- The ranking is a pure function in shared code, so that M6 gives the same result.

**Requirements**

- It summarises the Fix queue and does not become a second one: each statement leads to the queue,
  a component, a session or a rule.
- No sessions imported: the first statement offers the import. Nothing wrong: it says so.
- A dismissed finding does not come back as a statement.

**Done when**

- Tests cover the ranking for an empty, a healthy and a troubled harness.
- The block fits at 420 px without horizontal scrolling and is readable by a screen reader.

### M5. Session names people can tell apart

**Problem.** A session is titled by vendor, start time, branch and model. Sessions of one day look the
same. Prompt text is not stored on purpose, so it cannot be the title.

**Scope**

- A generated name from stored facts: the area of the changed files, the most used skill, the number of
  subagents, the duration. Example: "Edits in `packages/ui` · 3 subagents · 42 min".
- The user can rename and pin a session. Pinned sessions come first.
- The names appear in Sessions, on the session page, in the palette, in Live and in `dz trace list`.

**Requirements**

- Names come from paths and counts only, never from prompts, replies or tool inputs.
- Vendor, time, branch and model remain visible as a second line.
- Custom names and pins live in the user data directory: `store.sqlite` is a cache that can be deleted.

**Done when**

- Tests cover sessions with edits, with reads only, without file paths and with one prompt.
- Custom names survive deleting the cache and importing again.

### M6. Summary from `dz` without arguments

**Problem.** `dz` alone prints the help, which says nothing about the user's repository.

**Scope**

- In a repository with a harness: vendors, component counts, tokens at start of the main agent per
  vendor, up to three statements from M4 and one suggested next command.
- Without a harness: what was looked for, and how to start.

**Requirements**

- It only reads: no import, no network, no model.
- `dz --help` is unchanged. When the output is not a terminal, `dz` keeps printing the help, so scripts
  do not break.

**Done when**

- Tests cover a repository with two vendors, one without a harness, and output to a pipe.

### M7. `dz prove`

**State.** Step 1 is done: generated cases have a criterion for the result, and the comparison leaves out whether the
component was used. Step 2 is done: the verdict ([SPEC](SPEC.md#verdict)), shown by `dz run --ablate`, `dz optimize --verify` and the
Tests screen. Step 3 is done: the command ([SPEC](SPEC.md#dz-prove)). Real runs on six public skills are done too
([results](RESULTS.md)).

**Problem.** To learn whether a skill helps, the user has to write or generate cases, accept them and run
`dz run --ablate`. The answer is weak even then (checked in the code on 2026-12-25):

- Generated cases for skills and agents have one grader, `skill_invoked` or `agent_spawned` (`expectOf` in
  `runner/src/generate.ts`). Without the component a positive case always fails and a negative one always passes, so the
  comparison proves nothing. Only cases for rules have a criterion for the result.
- `armText` in `cli/src/dataset-run.ts` calls every difference other than zero "worse" or "better without it", also when it
  is noise.

**Scope**

- `dz prove <component> [path]` takes the scenarios of the dataset that fit the component. If there are none, it has a
  model write cases with a criterion for the result.
- It shows the cases, the plan and the cost estimate, and after a confirmation runs them with and without the component.
- It prints the verdict, the spread, the number of runs, the cost and how often the component was used.
- Options as in `dz run`: `--runs`, `--max-cost`, `--dry-run`, `--yes`, `--format json`.

| Verdict         | When                                                                |
| --------------- | ------------------------------------------------------------------- |
| Helps           | Without the component the result is worse by more than the spread   |
| Harms           | Without the component the result is better by more than the spread  |
| No difference   | Enough runs, and the difference is within the spread                |
| Not used        | The runs with the component were made, but the agent did not use it |
| Not enough data | Too few runs, or the cost limit stopped them                        |

**Requirements**

- `skill_invoked` and `agent_spawned` of the component under test are left out of the comparison and shown apart, as the
  share of runs that used it.
- "No difference" is not "useless": the output says that only these cases were tested.
- "Not used" is a verdict of its own: then the description needs work, not the delete key. It exists only where the
  vendor logs the use; instructions and rules are in the context without a trace of it.
- Nothing runs and nothing is sent to a model without a confirmation. Generating cases is a cost of its own and is asked
  about first.
- The repository is not changed. Cases enter the dataset only when the user accepts them.

**Steps**

1. A criterion for the result in generated cases of skills and agents; the grader of the call no longer counts in an
   ablation. This makes `dz run --ablate` honest at once.
2. The verdict as a pure function over the scores of both arms, used by `dz run --ablate` and `dz optimize --verify` too.
3. The command: picking the cases, one confirmation for the plan, the output.

**Decided before step 2** (2026-12-25)

- Runs by default: 5 per case and arm, at least 3 cases. With 4 runs per arm even a complete difference is barely more than
  chance.
- Spread: a permutation test within each case, two-sided, at 0.05. It needs no assumption about the scores and works for
  small numbers. Below a difference of 0.1 the verdict stays "No difference", whatever the test says.

**Done when**

- On a fixture with a useful, a useless and a harmful component and the fake vendor, the command gives the three right verdicts,
  and the same ones when repeated. With a real model a verdict near the threshold can change; the output shows how near it is.
- A component that was never called gets "Not used".

### M8. Result card

**State.** Done ([SPEC](SPEC.md#dz-prove)); the README has the card of a real run.

**Problem.** The result stays in the terminal; it can be shared only as a screenshot.

**Scope**

- `dz prove ... --card result.svg`, and `--format markdown` for pull requests, READMEs and posts.
- On the card: component, verdict, scores with and without it, spread, number of runs, cost, model, version of the vendor
  CLI, date. At the bottom the command that repeats the test.

**Requirements**

- No prompts, replies or file paths on the card. The name of the component comes from the repository and is escaped.
- The number of runs and the spread cannot be hidden.
- The file is written on this machine and sent nowhere.
- It is readable in the light and the dark theme of GitHub. `scripts/terminal-shots.ts` already draws SVG that keeps its
  columns in any font.

**Done when.** The card shows in a README on GitHub, and the command on it starts the same test.

---

## Important

### I1. Transfer between vendors

**Problem.** `dz drift` finds what differs between vendors, but the user has to carry it over by hand.

**State.** Done: `dz transfer` and the buttons of the Vendors screen, since 2026-12-27 also for hooks and MCP servers.

**Scope**

- "Copy to Codex / Claude Code" for skills, rules and instructions, on the Vendors screen and in the
  CLI. Agents and MCP servers come second.
- The preview of M1, plus a list of what has no equivalent in the target vendor.

**Requirements**

- Losses are always named before writing; a field is never dropped silently.
- An existing component is not overwritten without showing the diff against it.
- Each adapter maps to and from the IR; no adapter knows another vendor.

**Done when.** After a transfer without losses, `dz drift` no longer reports the component.

### I2. Compaction forecast

**Problem.** Live shows the size of the context, but not how close it is to a compaction.

**State.** Done. The Live screen and `dz live` show the room before a compaction; the error is measured on real
sessions ([entry](progress/2026-12-25-compaction-error.md)).

**Scope**

- An estimate of the tokens left for the main agent, on the Live screen and in `dz live`.
- The threshold is learned from past compactions of the same vendor and model.

**Requirements**

- The log does not hold the window size, so the value is marked as an estimate and shows how many
  compactions it is based on.
- With too few compactions nothing is shown instead of a guess.
- Compactions started by the user do not count toward the threshold, where the log tells them apart.

**Done when.** The error is measured on real sessions and recorded in `progress/` before the
feature is on by default.

### I3. Session notifications

**Problem.** The user has to keep the Live screen open to notice that a session needs them.

**State.** Done. **Notify me** works in the browser, in VS Code and in JetBrains, with a switch per event. Not yet seen in
a running JetBrains IDE (check C8 in [`PROGRESS.md`](PROGRESS.md)).

**Scope**

- Notifications "finished its turn", "ended" and, with I2, "close to a compaction".
- Browser notifications and the native ones of VS Code and JetBrains.

**Requirements**

- Off by default, switched on per event type.
- The text has the vendor, the short id of the session and the event. Not its name: names given by a vendor may retell
  a prompt, and the notification centre of the system keeps what it showed.
- At most one notification per event; none while that session is on screen.
- "Waits for a permission" is not in this task. Claude Code writes it as a status of the session: Live
  step 4a.

**Done when.** Tests cover the change from busy to idle, the end of a session and repeated status
reads without a second notification.

### I4. Hints outside the Live screen

**Problem.** Hints (files read again, repeated failures, heavy results) exist only on the Live screen.

**Scope**

- Move the hint rules out of the UI into a shared package without DOM dependencies.
- Show them on the session page, in `dz live` and in `dz trace show`.
- Thresholds in `.daedalyze/config.yaml`; today's constants are the defaults.

**Done when.** The same session gives the same hints in all places, and a wrong threshold in the config
is reported with its path.

### I5. Automatic refresh in the browser

**Problem.** The VS Code and JetBrains shells watch the harness files. In the browser the user has to
press Reload.

**Scope**

- `dz ui` and `dz serve` watch the files the adapters read and send `workspace/changed`.
- A short note after a change: "CLAUDE.md changed, +320 tokens at start".

**Requirements**

- Only harness files are watched, not the whole repository. Bursts of changes are merged.
- The selected agent, filters and scroll position survive a refresh.
- `--no-watch` switches it off. If watching fails, Reload keeps working and the UI says so.
- The shells do not reload twice.

**Done when.** Tests cover a change, a new file, a deletion and an editor that saves by renaming.

### I6. More security lint rules

**Problem.** Lint already finds hooks that run remote scripts and secrets in the config. Other risky
settings go unnoticed.

**Scope**

- Unrestricted shell permissions.
- MCP servers started from a package without a pinned version.
- MCP servers reached over plain HTTP at an address that is not local.
- Hooks that run a script missing from the repository.

**Requirements**

- Stable codes under `security/`, a level, a file and line, and a recommendation.
- They work offline, can be switched off in the config and appear in SARIF.
- Secrets never appear in a message.

**Done when.** Each rule has a positive and a negative test for every vendor it applies to, and a run
over real harnesses shows that false positives are rare.

### I7. Codex on a par with Claude Code

**Problem.** The tool promises any vendor, but several features work fully only with Claude Code.

**Steps**

1. Real scenario runs on Codex (open check C1; needs a key with quota).
2. The Codex user layer beyond plugins, `.codex/` of intermediate directories, managed requirements.
3. Live for running Codex sessions (Live step 4b).

Steps 2 and 3 are done; step 1 waits for a key.

**Requirements**

- Semantics are checked against an installed Codex (open check C7), not only the documentation.
- What Codex cannot provide is named in the UI and the CLI, not shown as zero.

**Done when.** `ADAPTERS.md` has no Codex gap that is not a limit of Codex itself, and phase 2 meets its
criterion on both vendors.

### I8. Test runs from the UI

**Problem.** The Tests and Rules screens show commands to copy; the user has to go to a terminal.

**Scope**

- Start chosen scenarios from the Tests screen, with the plan, the cost estimate and a cost limit.
- Progress by scenario, cancelling, and results on the same screen.

**Requirements**

- Nothing starts without a confirmation that shows the estimate and the limit.
- Keys come from the server's environment. The UI never asks for, shows or stores them; when one is
  missing it says which variable to set.
- Cancelling stops the containers; finished runs are kept.
- One batch at a time per repository. Reloading the page does not lose the running batch.

**Done when.** The flow is tested with the fake vendor, including a cancel, the cost limit and a lost
connection.

**State.** Done on 2026-12-26: "Runs from the UI" in `SPEC.md`. Checked with the fake vendor, in Chrome and Opera GX, and with
real runs on Claude Code.

### I9. `dz doctor`

**Problem.** A first `dz run` can fail for reasons outside the harness: Docker, keys, versions.

**Scope**

- Checks: Node version, Docker, credentials for each vendor, vendor CLIs, session logs, store access,
  validity of `.daedalyze/config.yaml`.
- Each line: ok, warning or problem, and what to do about it. `--format json`.

**Requirements**

- It changes nothing, uses no network and never prints the value of a key.
- What only `dz run` needs is a warning, not a problem.

**Done when.** Every check has a test for its failure and its advice.

### I10. Custom harnesses in any layout

**Problem.** A team on any vendor can have a harness of its own: a neutral directory such as `.ai/`, its
own file formats, a generator that writes the vendor files. The `custom` adapter covers one family of
layouts, Markdown files with frontmatter in one directory. Outside it, the adapter often returns a
wrong or empty result without saying so.

**What a check of the adapter on 2026-12-23 showed** (temporary repositories, `detect` and `parse`):

| Scenario                                                       | Result of the check                                               | State    |
| -------------------------------------------------------------- | ----------------------------------------------------------------- | -------- |
| No `custom` entry in the config                                | Nothing is found, and nothing hints that a config is needed       | Reported |
| `skills/foo/SKILL.md` without `name`                           | The skill is called `SKILL`; with two of them, `skills/foo/SKILL` | Fixed    |
| An edge to such a skill by its directory name (`foo`)          | Unresolved                                                        | Fixed    |
| Agents in YAML, TOML or JSON files                             | A node named after the file; `name` and `description` are lost    | Fixed    |
| Several entities in one file (`agents.yaml` with a list)       | One node for the whole file                                       | Fixed    |
| Hooks and MCP servers in the team's own files                  | Cannot be described, the config is rejected                       | Fixed    |
| A nested frontmatter field (`meta.role`)                       | Ignored silently                                                  | Fixed    |
| Broken YAML in the frontmatter                                 | Ignored silently, the fields are empty                            | Reported |
| A file with a BOM                                              | The frontmatter is not read                                       | Fixed    |
| A glob that matches nothing (a typo)                           | The source is empty, without a warning                            | Reported |
| An entity directory that is a symlink or junction              | One node for the directory, its files are not read                | Fixed    |
| `root: ../shared`                                              | Files outside the repository are read                             | Fixed    |
| An edge as a path relative to the file (`../docs/d.md`)        | Unresolved                                                        | Fixed    |
| An edge list of objects (`[{ name: s }]`)                      | Dropped, not even listed as unresolved                            | Fixed    |
| `root: .claude`, the same files as a vendor adapter            | Two nodes for one file, one per vendor                            | Fixed    |
| A hook prints a neutral file (`cat .ai/policies/style.md`)     | Called unused, with the advice to delete it                       | Fixed    |
| An instruction names a file in plain text, or its directory    | The same wrong advice                                             | Fixed    |
| The agent reads a neutral file with `cat` in Claude Code       | The read is not counted                                           | Fixed    |
| A second `.ai/` in a package of a monorepo, not in the config  | No hint                                                           | Reported |
| A component of the source that no session opened               | Missing from coverage                                             | Fixed    |
| Budget of a custom source                                      | Not counted, and nothing says so                                  | Fixed    |
| A shared harness in `~/.ai`                                    | Cannot be described                                               | Fixed    |
| Files of a tool without an adapter (`.cursor/rules`)           | Called unused, with the advice to delete them                     | Fixed    |
| Several `.ai/` directories in a monorepo, one source with `**` | Works, names are told apart by path                               | —        |

**Steps**

1. Turn the table into fixtures and tests, one per row, and add the scenarios not checked yet:
   - vendor files generated from a neutral source, by copying or by a script;
   - a neutral file pulled in by the vendor's own means: an `@` import, a hook, a symlink;
   - a custom harness next to each supported vendor, and next to several at once;
   - a user-level custom harness in the home directory, and a launch from a nested directory;
   - budget, lint, drift, coverage and ablation on custom nodes, not only `parse`.
     State on 2026-12-23. Checked and covered by tests: copies generated into vendor directories, linked
     directories, `@` imports, one file read by two adapters, several vendors at once, budget, lint, drift.
     A source next to its vendor copies stays a vendor of its own: `dz drift` compares them, and `dz lint` no
     longer calls the original unused. Left: content brought in by a hook, the user layer, a launch from a
     nested directory, coverage on real logs. Ablation of custom components is refused with a reason.
     State on 2026-12-25. Also done: content brought in by a hook, launch from a nested directory, files shared with
     a vendor, coverage of components no session opened, a harness in the home directory.
2. Done on 2026-12-23. Fix the defects: names from the directory for `SKILL.md`, BOM, linked directories,
   relative paths and objects in edge lists, a `root` that leaves the repository.
   Also done: what is lost silently is a finding (`sources/*`): empty globs, broken YAML, links that are
   not followed, undeclared directories.
3. Done on 2026-12-23. Extend the format: YAML, TOML and JSON entities, several entities per file, nested fields, hooks and
   MCP servers.
4. Done on 2026-12-25. Say which vendors use a source (`usedBy`) and how its files reach them: by a link, or printed by a
   hook. `dz budget` shows both for every vendor.
5. Done on 2026-12-24. `dz doctor` (I9) proposes a `custom` entry when it sees a likely directory without one.
6. Done on 2026-12-25. A harness in the home directory (`root: ~/.ai`), only when the config names it and the user
   layer is read.
7. Done on 2026-12-25. An example config for each supported layout, in `custom-harness-examples.md`, checked by tests.

**Requirements**

- Nothing fails silently: an empty glob, unreadable metadata and an unresolved name give a finding with
  the file and the reason.
- A file that belongs to a vendor and to a custom source is counted once.
- Files are only read. A generator or a script of the harness is never executed.
- Links and `root` do not lead outside the repository, except for an explicitly declared user layer.
- What cannot be described, such as a harness written in code (LangGraph, an agent SDK), is named in the
  documentation as a limit.
- Existing configs keep working unchanged.

**Done when.** Every scenario above has a fixture and either gives the right IR or a finding that says
what is not supported; the documentation has an example config for each supported layout.

### I11. Copilot CLI adapter

**Problem.** Copilot is among the most used coding agents, and the tool does not read its harness.

**Steps**

1. `detect`, `parse` and `resolveContext`: instructions, agents, skills, `.github/hooks/*.json`, MCP. Done for the
   files of a repository, compared with the real CLI 1.0.129.
2. The user layer (`~/.copilot`), plugins and the policy of an organization. Done, compared with 1.0.129 in the same way.
3. Import of sessions from `~/.copilot/session-state/<id>/events.jsonl`. The format is not an official
   API, so the adapter names the checked versions. Done with sessions of 1.0.129 and a stand-in for the model; sessions
   with a real model are not checked.
4. Headless runs and editing. Done with 1.0.129 and a stand-in for the model; a run with a real model needs a token.
5. Live. Done, checked with 1.0.129 on Linux and Windows and a stand-in for the model.

**Requirements**

- The target is Copilot CLI. What only VS Code or the cloud agent supports is not shown as active.
- A custom harness next to it works as in I10.

**Done when.** It passes the conformance suite without incompatible changes to the IR.

### I12. Cursor adapter

**Problem.** Cursor has rules, skills, subagents and hooks of its own, and also reads `.claude/` and
`.codex/` directories. A user cannot see which components it gets from where.

**State.** Statics and research done on 2026-12-26: `packages/adapter-cursor`, what is read and what is not checked in
[ADAPTERS.md](ADAPTERS.md), sessions and runs in [SPEC.md](SPEC.md#cursor-sessions-and-runs-research). Traces and Live are not planned: the transcripts
have no times, tokens and results. Writing (create, edit, delete, transfer, hand-off) and the permissions for the policy and `dz snapshot` done on
2026-12-28, from the documentation. Open: a comparison with a running Cursor, for reading and for what is written, which needs an account.

**What the study found**

- Cursor is called [Grok Build](https://forum.cursor.com/t/cursor-is-now-grok-build/179623) since 2026-11-30, and its
  documentation moved to docs.grok.com. There are three programs with rules of their own: the editor ("Agents
  Window"), the old CLI `cursor-agent` ("legacy CLI") and the new terminal program `grok`. The first two read
  `.cursor/` in nearly the same way and are this task; `grok` is I13.
- Rules: only `.mdc` files in `.cursor/rules/`, also in subfolders; a `.md` file there is ignored. `alwaysApply`: at
  start; `globs`: with a matching file; `description` alone: the agent decides; none of them: only when mentioned.
- Skills: `.cursor/skills/`, `.agents/skills/`, for compatibility `.claude/skills/` and `.codex/skills/`, each also in the
  home directory.
- Subagents: `.cursor/agents/`, then `.claude/agents/` and `.grok/agents/`; a project wins over the home directory and
  `.cursor/` over the others. `cursor-agent` does not read subagents of the home directory.
- Hooks: `.cursor/hooks.json`, then the user's, then those of `.claude/settings.local.json` and
  `.claude/settings.json`. All that match run. The names of events and tools of Claude Code are translated.
- MCP: `.cursor/mcp.json` and `~/.cursor/mcp.json`.
- What comes from `.claude/`, `.codex/` and `.grok/` depends on a setting of the app, on by default.
- Sessions: `~/.cursor/projects/<project>/agent-transcripts/`.
- `cursor-agent` runs no prompt without an account, so nothing above is checked against a real run. It comes from the
  documentation and, for the place of the sessions, from the code of 2026.12.23.

**Steps**

1. `detect`, `parse` and `resolveContext` for the files of a repository: rules, `AGENTS.md`, skills, subagents, commands,
   hooks, MCP.
2. The user layer (`~/.cursor`), plugins, and components from the directories of other vendors with the order of
   precedence.
3. Research: the format of the transcripts and how stable it is; whether `cursor-agent -p` is enough for `run`. Traces,
   runs and Live are planned only after that.

**Requirements**

- Semantics are checked against an installed Cursor, not only the documentation. This needs an account; until then
  `ADAPTERS.md` says what is not checked.
- Rules set in the Cursor app or the team dashboard are not in the repository; the UI says so.
- Where the editor and `cursor-agent` differ, the adapter follows the editor and names the difference.
- The UI calls it "Cursor (Grok Build)".
- A custom harness next to it works as in I10.

**Done when.** Statics pass the conformance suite without incompatible changes to the IR, and the
research result is written in `SPEC.md`.

### I13. Grok adapter

**Problem.** `grok`, the new terminal program of Grok Build, reads `.grok/`, but also files made for Claude Code and
Cursor, by rules that differ from both. One adapter for it and Cursor would show wrong things.

**State.** Deferred. Studied on 2026-12-25 with 2.0.25; no code yet.

**What the study found**

- Seen in a trusted project with `grok inspect`: `AGENTS.md`, `CLAUDE.md`, `.grok/rules/*.md`, `.claude/rules/*.md`,
  `.cursor/rules/*.mdc`, and skills of `.grok/`, `.agents/`, `.claude/` and `.cursor/`. A subagent in `.cursor/agents/` was not
  listed. In a project that is not trusted none of these files was listed.
- By the documentation: a rule of `.cursor/rules/` with `alwaysApply` loads in full, one with `globs` or a `description` as a
  pointer; plain `.md` files there load in full, subfolders are skipped; subagents are in `.grok/agents/`, hooks in
  `.grok/hooks/*.json`, MCP servers in `[mcp_servers]` of `.grok/config.toml`. Reading the files of Cursor and Claude can be
  switched off per kind.
- It runs in Docker without a network or an account against a stand-in for the model (`base_url` of a custom model), so it
  can be checked the way Copilot CLI was. `grok -p … --output-format json` gives machine-readable output.
- Sessions are under `~/.grok/sessions/<directory>/`; so far only the history of prompts was seen there.

**Steps**

1. `detect`, `parse` and `resolveContext` for the files of a repository, compared with `grok inspect`.
2. The user layer (`~/.grok`), plugins, project trust, the compatibility switches, what an organization deploys.
3. Import of sessions, once their format is known.
4. Headless runs and editing.
5. Live.

**Requirements**

- Files with accounts and keys (`~/.grok/auth.json`) are never opened; keys in `config.toml` are redacted.
- Each step is compared with the real program; the adapter names the checked version.
- A custom harness next to it works as in I10.

**Done when.** It passes the conformance suite without incompatible changes to the IR.

### I14. Comparing models

**Problem.** After a new model comes out nobody knows whether the old harness works with it. A scenario can name a `model`,
but one dataset cannot be run on two models with one command.

**Scope**

- `dz run --model <id> --model <id>`: every scenario on every model.
- A report: score, cost and tokens by model, the scenarios that got worse, the rules that are no longer followed.

**Requirements**

- Harness, fixtures and judge are the same for all models.
- The plan says how many times the cost grows, before the confirmation.
- The option wins over the `model` of a scenario, and the output says so.
- Models belong to a vendor: with several vendors in the plan `--model` needs `--vendor`.
- The model is stored with the run. `runs compare` does not look at it today (`keyOf` in `runner/src/repeat.ts`), so the key
  needs it too.

**State.** Built on 2026-12-26 ([SPEC](SPEC.md#comparing-models), [Testing a harness](TESTING.md)) and checked the same day with two real models.

**Done when.** Two runs with the fake vendor, where the second model breaks a rule, give a report that names the scenario and
the rule.

### I15. Scenarios in CI by a label

**Problem.** The GitHub Action checks the files of the harness, not the behaviour of the agent. `SPEC.md` names the
expensive loop, but no task covers it.

**Scope**

- A label on a pull request runs a chosen dataset on the version before and after the change.
- The result goes into the comment of `dz report`.

**Requirements**

- Without a cost limit nothing starts.
- No runs for pull requests from forks: the key must not reach foreign code. The workflow uses `pull_request`, never
  `pull_request_target`.
- A new push does not start the runs again by itself; the label is set anew.
- The model is pinned, so that a new one does not look like a regression of the harness.

**State.** Built on 2026-12-26: `dz run --base <ref>`, `dz report --scenarios <file>` and `run-label` of the Action ([SPEC](SPEC.md#ci),
[how to set it up](../action/README.md#scenarios-on-a-label)). Tried on 2026-12-26 in a test repository: a skill without its rules went from 1.00 to between 0.25 and 0.33 in three scenarios (40 runs, $0.79), and a later push started nothing. With the label on a pull request from a fork no scenario ran, and the key was empty there.

**Done when.** In a test repository a pull request that breaks a skill gets a comment with the lower score, and one from a
fork starts no scenario.

### I16. Usage counted for the whole team

**Problem.** Sessions lie on the machine of each developer, so "never used" means "never used by me". `dz optimize` may
propose to remove a skill that a colleague uses every day, and the GitHub Action knows nothing about usage at all.

**Scope**

- `dz usage export [--since <date>] --out <file>` writes the counts of this machine: for each component its id, the
  sessions and the uses, and for each vendor the sessions and the period.
- `dz usage merge <files...> --out <file>` adds such files up.
- `--usage <file>` in `dz coverage`, `dz optimize` and `dz report` judges by the merged counts. The comment on a pull
  request then says of a removed or changed component in how many sessions it was used.

**Requirements**

- `SPEC.md` first: principle 2 says that traces never leave the machine. The amendment: counts may, in a file the user
  writes and passes on. The tool itself sends nothing.
- The file holds no prompts, commands, session ids, or names of people and machines, and no paths but those of components in
  the repository, which are part of their ids. Components of the user and the local layer are left out, also by name; the
  output says how many.
- `export` shows what it writes before it writes. It also says that a single file describes the work of one person, and
  that only the merged one belongs in a repository.
- Merging the same machine twice must not count it twice. The file carries a random id made for this repository, not
  derived from the machine or the user; of two files with one id the newer wins. The merged file has no ids.
- What logs cannot show stays unknown after merging: `observable` and `partial` of coverage are carried along, and for hooks
  the number of sessions that could show every run.
- The output names its basis: how many exports, how many sessions, which period. An id that the harness no longer has is
  listed apart.
- The format has a version of its own. A file of a newer version is refused with a clear message.

**Steps**

1. The amendment of `SPEC.md` and `PRIVACY.md`, and the format of the file.
2. `export` and `merge`; both are pure functions over the report of `coverage`.
3. `--usage` in `coverage` and `optimize`.
4. `--usage` in `report` and an input of the GitHub Action.

**Decided on 2026-12-26**

- Principle 2 is loosened for counts in a file that people pass on themselves.
- Merged numbers from fewer than three exports: shown with a warning, because one can guess who is behind them.
- Where the merged file lives: `.daedalyze/usage.json`, committed by hand.

**Done when.** With two exports, where only one uses a skill, `dz optimize --usage` does not propose to remove it, and
merging one of them twice changes nothing. A test checks that the file has no absolute paths,
session ids or personal components.

**State.** Done on 2026-12-26: "Usage of a team" in `SPEC.md`. A merged file cannot be merged again, since it no longer tells whose sessions it
has. Not tried yet with the exports of several real people.

### I17. Team policy

**Problem.** `lint.rules` in the config can change the level of a built-in rule or switch it off. A team cannot say "only these
MCP servers", cannot share its settings between repositories, and cannot accept one finding without switching off the whole
rule.

**Scope**

- **Policy.** A `policy` section in `.daedalyze/config.yaml`: allowed MCP servers, forbidden permissions, required
  components. A breach is a lint finding, so it reaches the UI, SARIF and pull requests without extra work.
- **Exceptions.** Accept one finding with a reason and, if wanted, a date on which it comes back.
- **Shared config.** `extends` takes over the config of another repository at a fixed commit.

```yaml
# .daedalyze/config.yaml
extends: https://github.com/acme/harness-policy#<commit>
policy:
  mcp_servers: { allow: ["npm:@acme/*", "https://mcp.acme.example/*"] }
  permissions: { deny: ["Bash(curl *)"] }
  require: [{ kind: hook, name: secret-scan }]
lint:
  exceptions:
    - rule: security/unpinned-mcp-package
      component: mcpServer:playwright
      reason: Pinned by the image of the dev container
      until: 2027-03-01
```

**Requirements**

- It checks, it does not enforce: an agent on a developer's machine is not stopped by it. The documentation says so and
  points to the managed settings of the vendors.
- An MCP server is recognized by its package or URL, not only by its name: the name is free to choose.
- Patterns of permissions differ by vendor. The engine compares only what the adapter gives it; what a vendor cannot express
  is reported as not checked, never as passed.
- A pull request cannot excuse itself: `dz report` judges by the policy and the exceptions of the base, and shows a change
  of either as a line of its own.
- An exception without a reason is a config error. An expired one and one that matches nothing are findings.
- `extends` is loaded only by an explicit command, `dz policy update`, never while reading a repository. The copy is
  committed next to the config, so CI needs no network. A branch or a tag instead of a commit is refused.
- The shared config is only data: nothing in it is executed. The repository may make it stricter; where it is looser, the
  output says so.

**Steps**

1. Exceptions. They are useful without the rest.
2. The `policy` section and its lint rules.
3. `dz report` judges by the base.
4. `extends` with `dz policy update`.

**Decided** on 2026-12-26: one shared config, not a list, until somebody needs more.

**Done when.** In a fixture with a forbidden MCP server under an allowed name the check fails. A pull request that adds the
server and an exception for it fails too, and passes once the exception is in the base.

**State.** Done on 2026-12-26: "Team policy" in `SPEC.md`, all four steps. Permissions are read for Claude Code only; for Codex and Copilot CLI
they are reported as not checked. Not tried yet with a policy repository on GitHub or in a real pull request.

### I18. Comparing two machines

**Problem.** "The agent follows the rule for me, but not for you." The repository is the same; the difference is in the
personal settings, the managed layer, the version of the vendor CLI or a component that is overridden. Today two people compare
that by hand.

**Scope**

- `dz snapshot --out <file>` writes what this machine loads in this repository: for each component its id, layer, load mode, size
  and digest, what overrides it, the versions of Daedalyze and of the vendor CLIs, the operating system and the commit.
- `dz doctor --against <file>` compares this machine with the file. The most likely causes come first: other commit, uncommitted
  changes of the harness, overridden components, other version, missing components.

**Requirements**

- The user layer is read only with `--user`, as everywhere. Without it the output says that personal settings were not
  compared.
- The file holds no texts, no values of settings and environment variables, and no absolute paths. (Since version 2 of the file it
  has the model and the permission mode, and permission rules as digests.) Names of personal components
  are in it, because they are what one looks for; the command shows them before it writes, and `--hide-personal` replaces
  them with numbers.
- `dz doctor` never starts a vendor CLI, and that stays so. The version comes from the newest imported session, with its
  date; without one it is "unknown".
- Line endings do not count as a difference: the digest is taken of the text with `\n`.
- A difference is stated as a fact, not as the cause of what the agent did.

**Done when.** Two fixture homes, one with a personal skill that overrides the one of the project, give a comparison that names
this skill first. The same repository on Windows and on Linux gives no differences.

### I19. Checking the result with code

**Problem.** The graders look at what the agent did and said. Whether the code it left works, only a judge can say today, and that
is an opinion of a model. The project already has a better answer: its tests, its compiler, its linter.

**Scope**

- A grader `script`: a command that runs after the agent is done, on a copy of the result, in a container of its own without network
  and keys. Exit code 0 passes, any other fails.
- `files` lays a directory with hidden tests over the result, `cwd` and `timeout_seconds` say where and how long, `image` names an
  image of this machine that has the tools of the project.
- `solution` of a scenario: a finished solution of its task. Before anything is paid for, every command is tried on the untouched code
  and on the solution, so a check that is broken, or passes without any work, is found first.

**Requirements**

- A command that started always decides, so an agent that breaks the tests cannot turn a failure into "unknown". Unknown is only
  what Docker or an imported log is the reason for.
- The agent sees neither the command, nor its files, nor the solution. They live in `.daedalyze/`, which no copy has.
- The output of a command is not stored and not published.
- A rule check cannot run a command: it would run in every run of every scenario.

**Steps**

1. Done: the format, `dz dataset validate`, refusal in rule checks. Until step 3 `validate` called every command an error, so that nobody paid for runs it could not decide.
2. Done: the containers and their outcomes.
3. Done: the commands in `dz run`, `dz prove` and `dz optimize --verify`, the trial before them, `dz dataset check`.
4. Done: the **Tests** screen, the note of `dz runs compare` on a changed check, what decided a case in `dz prove`, the reason in the comment of the Action.
5. Done: the docs, and a [measurement with a real agent](progress/2026-12-28-script-measurement.md).

Before step 1, reading what an agent leaves was made safe (0.5.2).

**Done when.** With a scripted vendor, `dz prove` calls a useful, a useless and a harmful component by their names on nothing but the exit code of a
command. One real measurement is written down.

### D1. `dz new`

**Problem.** A component can be created only with a JSON patch (`dz edit --patch`), which nobody writes by hand. The web UI
cannot create anything.

**Scope**

- `dz new <skill|agent|command|instruction> <name>`: the files of a new component, for every vendor of the repository.
- A form in the web UI for the same.

**Requirements**

- The way of M1: preview with diff, findings and tokens, then a confirmation of exactly that preview.
- A vendor that would read the file made for another one gets no second copy, and the output says so.
- What a vendor cannot express is refused with the reason, never left out silently. A model belongs to one vendor.
- Without a text the file gets a start to fill in, and the output says so.
- In a repository without a harness it works too, once the vendor is named; the path of an instruction names it already.

**Steps.** 1. The command. 2. The form.

**Done when.** A new skill in a repository with Claude Code, Codex and Copilot CLI is found by all three, `dz drift` calls it the
same, and Copilot CLI got no copy of its own.

**Out of scope.** Hooks and MCP servers (D3), single rules, renaming and moving.

### D2. `dz init` and blueprints

**Problem.** Who starts from nothing gets one example file. How to divide work between agents has to be learnt elsewhere.

**State.** Done: `dz init` and the blueprints `chain` and `evaluator`. No finding for Claude Code and Codex; all four scenarios passed in a
real run on Claude Code. In the web UI they are **Workflow** in the form of D1. The other
blueprints of `SPEC.md` are not built.

**Scope**

- `dz init`: the smallest harness for the vendors the user names.
- `dz init --blueprint <name>`: at first a chain, and an executor with an evaluator. The rest of the table in `SPEC.md` later.
- Every blueprint brings scenarios, so that `dz run` can test it at once.

**Requirements**

- Written through the preview of M1; existing files are never replaced.
- Every blueprint compiles to at least two vendors; what one of them has no place for is named.
- The output says which steps only the text of the instructions asks for, and which a hook enforces.

**Done when.** Every blueprint gives no `error` finding for two vendors, and its scenarios pass in a real run on one of them.

### D3. Creating hooks and MCP servers

**Problem.** Hooks and MCP servers can be removed but not created: they run code.

**State.** Done for Claude Code, Codex and Copilot CLI: `dz new hook`, `dz new mcp`, and both in the form of D1. The version is checked for
`npx`, `uvx` and similar launchers, not for container images.

**Scope.** `dz new hook` and `dz new mcp`, in the CLI and the form of D1.

**Requirements**

- The preview shows first, apart from the diff, what will run, when, and with which permissions.
- The security rules of `dz lint` count: a finding of level `error` stops the change unless the user insists.
- No secret is written: a value that looks like one is refused, with the way to name a variable instead.
- Nothing is started to try it.

**Done when.** A hook and a server can be created for Claude Code and Codex, and a server without a version is refused.

### D4. Workflows on the Structure screen

**Problem.** The two workflows of D2 are ready-made. Whoever wants another order of agents writes the files by hand, and Structure
shows the links but changes none.

**Scope.** The first part of the workflow builder of `SPEC.md`: on Structure, add an agent or a skill, say who hands work to whom, and
take such a link away. Hooks and MCP servers as nodes, a saved layout, and dragging from a palette and between nodes came after it.

**Requirements**

- Every change goes through the preview: files, findings, tokens, then **Write**.
- A link says what holds it: a list of the vendor (who may start whom), or only a text, which the model can leave out. A line on a
  screen must not look like a promise. (No vendor has a list that holds for every session: Claude Code reads the names in `Agent(…)`
  only for an agent that leads the session. So the order and the receiver are always text, and the vendor decides at most whether an
  agent may start others at all.)
- What a vendor has no place for is named before the files.
- All of it works with the keyboard; the list next to the graph can do the same.

**Done when.** A chain of three agents is built on the screen for Claude Code and Codex without editing a file, `dz lint` gives no
`error` for it, and it is clear which links are only asked for.

### L1. `dz launch`

**Problem.** The tool checks a harness and watches sessions, but between the two the user leaves it: whether the checks pass is
not asked when it matters, at the start of a session.

**Scope**

- `dz launch [vendor]`: checks first (errors of `lint`, thresholds of `budget`, what `doctor` says of the CLI), then starts the
  CLI of the vendor in this terminal, in the launch directory.
- `--live` opens the Live screen for this session. Arguments after `--` go to the CLI of the vendor.
- `--check` stops after the checks, for scripts.

**Requirements**

- It is the CLI the user has, with its login and its own questions. Nothing is added to its context, and no permission is
  widened.
- An `error` or a crossed threshold stops the start, with the reason; `--force` starts anyway.
- The user is told that this is no sandbox: hooks and MCP servers of the repository run, as without the tool. Before the first start
  in a repository the tool asks.
- The exit code is that of the CLI.
- `SPEC.md` and `PRIVACY.md` name this exception to "nothing is executed".

**Done when.** With a stand-in for the CLI: a clean harness starts it with the arguments and gives back its exit code, one with an
`error` does not. By hand: Claude Code on Windows, with Live following the session.

### L2. A trial session

**Problem.** A change of the harness can be tested with scenarios or written. To simply work with it for an hour, one has to
write it.

**Scope.** `dz launch --patch <file>` and `--without <component>`: a session in a git worktree with the changed harness. At its
end the tool shows what the session changed and leaves the worktree to the user.

**Requirements**

- The repository itself is not touched. Files not in git are named, since the worktree does not have them.
- Nothing is deleted without asking.

**Decided** (2026-12-26). The change goes into the repository by `dz edit` as always; the end of a trial names the command. Two ways of
writing would mean two previews.

---

## Nice to have

### N1. Trends over time

- **Scope:** weekly charts of tokens at start, failures, denials, compactions and used components, with
  marks for commits that changed the harness.
- **Requirements:** weeks with few sessions are marked; the UI speaks of a change after a commit, not of
  its cause.
- **Done when:** a user can compare the sessions before and after a harness commit.

**Decided** (2026-12-26). The rules are in `SPEC.md`, "Trends".

- `dz trends` and a Trends screen under Sessions, with the same calculation.
- Vendors are not added up. A commit is marked only for the vendors whose files it changed.
- A comparison takes sessions around a commit, not weeks: a commit in the middle of a week would mix both sides.
- No statistics about chance: the tasks before and after differ, so a small probability would say more than is known. `dz run --base` gives a proof.

### N2. Automatic import of new logs

- **Scope:** a setting that imports new session logs when the UI opens.
- **Requirements:** off until the user agrees once; runs in the background; only this repository's logs.
- **Done when:** opening the UI with new logs updates the sessions without blocking a screen.

### N3. Explanations of terms in place

- **Scope:** one sentence and an example for load mode, drift, dead weight, ablation, layer and origin,
  shown at the term.
- **Requirements:** works with the keyboard and on touch; the texts live in one file.
- **Done when:** each of these terms is explained on every screen that uses it.

### N4. Token counts with a sense of scale

- **Scope:** next to a component's tokens, its share of the context at start and its rank.
- **Requirements:** no share of the model's window while the window size is unknown.
- **Done when:** Context, the component page and `dz budget` show the same shares.

**Decided** (2026-12-26). The rules are in `SPEC.md`, "Context and budgets".

- Share and rank are part of the budget report, so every view and the JSON take the same numbers instead of working them out.
- An item of unknown size has neither. Items of one size have the same rank.
- The shares stay when items are switched off in the what-if: they are of what the harness loads now.

### N5. OpenCode adapter

- **State:** all steps are done (2026-12-28). Left is a run and a session with a real model, which need a key.
- **Scope:** one adapter for both versions in use, `opencode-ai` 1 and `@opencode/cli` 2, chosen by `versions.opencode` in the config.
  Hooks are plugin code: they are listed, never executed.
  1. `detect`, `parse`, `resolveContext`, compared with the real CLIs of both versions.
  2. Creating, editing, transferring, permissions and the policy.
  3. Past sessions. All of them are in one SQLite file, so its size and time do not tell which session changed: `TraceSource` needs a revision.
  4. Running sessions on the Live screen.
  5. Headless runs in the sandbox.
- **Requirements:** a custom harness next to it works as in I10.
- **Done when:** it passes the conformance suite without incompatible changes to the IR. A good entry
  point for outside contributors.

### N6. Several repositories in one table

- **Scope:** `dz overview <paths...>` shows a line for each repository: vendors, tokens at start, findings by level, crossed
  budgets. Below it, components of the same kind and name whose content differs between the repositories.
- **Requirements:** only local directories; nothing is cloned. Each repository is judged by its own config. The same name
  is not proof of the same origin, so the output says "differs", not "outdated". One unreadable repository does not stop the
  others. `--format json` for a dashboard of one's own.
- **Done when:** three fixtures, two of them with different copies of one skill, give a table and name that skill.

**Decided** (2026-12-26). The rules are in `SPEC.md`, "Several repositories".

- Only the command line and JSON: a server of the UI is for one repository.
- `CLAUDE.md` and `AGENTS.md` are not compared. Every repository has its own, so they would always be in the list.
- Files next to a `SKILL.md` count: a copy with another script is another skill.
- Findings do not change the exit code. An overview is for looking; `dz lint` and `dz report` are the gates.

---

## Deferred

Planned in `SPEC.md`, but not before the must-have tier is finished and users ask for them:

- The component library and registries, editor forms for every field of every entity (phase 3).
- The rest of the workflow canvas (phase 4), after D4.
- Antigravity CLI, the successor of Gemini CLI. Windsurf, Cline and Amazon Q: through a `custom` source or
  a contributed adapter.

## Not tracked here

Releasing the finished work, publishing to the marketplaces and open manual checks are in the "State"
section of [`PROGRESS.md`](PROGRESS.md).
