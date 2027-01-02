# Progress

The state of the work by phase of the specification: what is done, what is open. The log itself, what was
done and why, is in [`progress/`](progress/README.md), one file per entry.

## State as of 2026-12-28

Phase 0 is closed. Phase 1 is closed. Phase 2: steps 1–4 are done; steps 5 and
6 are done in code and checked with a real run on Claude Code (Codex is waiting for a key with quota);
step 7 is done and checked with real calls on Claude Code; steps 8 and 9 are done and checked; step 10
is done. The phase criterion is met on Claude Code (repeatability, cost cap); runs on Codex are
missing. Of the [backlog](BACKLOG.md), M1 to M8, I1 to I6, I8 to I10, I14 to I19, N1, N4 and N6 are done, and so is Live up to step 4b. Of I12 (Cursor) the files are read and written, neither compared with a running Cursor. Of N5 (OpenCode) the files are read and written and the sessions read, also running ones, all compared with 1.19.6 and 2.6.7, and scenarios run with 2.6.7; no real model was used. I7 waits for real runs on Codex; of I11 (Copilot CLI) the files of a repository, of the user, plugins, policies, past and running sessions are read, and runs and editing work; what is left needs a token. `pnpm check`:
3239 tests, 100 Biome warnings. The code is in a public GitHub repository, branch `main`; the newest
release is 0.6.3: npm, the VS Code Marketplace, Open VSX, the JetBrains Marketplace.

### Open checks

The phase 1 criterion (`trace import` and `coverage` on a real workspace) was met on 2026-12-20.
These items cannot be closed by tests in the repository: they need real data, money, accounts
or a manual check. `[maint.]` means the maintainer does it, `[together]` means the maintainer's
decision is needed and the work then continues here.

| #   | Check                                                                                                                                                                                                                                                                                                                                                                              | Who      | From               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------ |
| C1  | First real run: Claude Code passed on 2026-12-22 (score 1.00, $0.09, the MCP mock is bound to the harness). Left: Codex, needs an OpenAI key with quota                                                                                                                                                                                                                            | together | Phase 2, steps 5–6 |
| C2  | `dataset grade` on a real session: a scenario in `.daedalyze/scenarios/` of the maintainer's own repository                                                                                                                                                                                                                                                                        | maint.   | Phase 2, step 2    |
| C3  | `dataset mine` on real logs: quality of the proposals, secret redaction                                                                                                                                                                                                                                                                                                            | maint.   | Phase 2, step 3    |
| C4  | Re-import of Codex 0.166 sessions after the prompt fix: session `01a1a6fb…` should have 3 prompts                                                                                                                                                                                                                                                                                  | maint.   | Phase 1            |
| C7  | Codex layers and project trust compared with an installed Codex. Done for the repository, the user and the managed layer (`test/reality`); left: requirements that are not files                                                                                                                                                                                                   | together | Phase 0            |
| C8  | Notices in a running JetBrains IDE: a notification appears while the editor has the focus, and **Show session** opens the session on the Live screen                                                                                                                                                                                                                               | maint.   | Backlog, I3        |
| C9  | `dz prove` on a real repository. Done on 2026-12-25 on `http-server`: `test-driven-development` helps (40 runs, p < 0.001), `documentation-and-adrs` helps in one case (60 runs), four more skills in pilots. On 2026-12-28 with claude-sonnet-5-6 and three repositories: whether 16 popular skills are called, and three full tests. Left: whether a verdict holds when repeated | together | Backlog, M7        |

### Publishing (needs the maintainer's accounts)

0.6.3 goes out from `release.yml` with its tag. It has no new package, so nothing is published by hand.

### Technical debt (can be done without the maintainer)

- Claude Code: managed settings that are not files.
- Codex: requirements that are not files, whether the files of a plugin are still those the user reviewed.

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
