# Documentation

| Document                                                   | What it holds                                                                          |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [`CLI.md`](CLI.md)                                         | Every command, common options, exit codes, the screens of the web UI                   |
| [`TESTING.md`](TESTING.md)                                 | Scenarios, graders, rule checks, ablation, coverage over runs, the sandbox             |
| [`RESULTS.md`](RESULTS.md)                                 | What real runs showed: which popular skills are called, and which of them help         |
| [`ADAPTERS.md`](ADAPTERS.md)                               | Which files are read for each vendor, known gaps, how to write an adapter              |
| [`LOOKS.md`](LOOKS.md)                                     | How to add a look to the Live screen, by hand or with the skill `/look-create`         |
| [`PRIVACY.md`](PRIVACY.md)                                 | What is read, stored and sent, and where the data lives                                |
| [`SPEC.md`](SPEC.md)                                       | The specification: IR, adapter contract, vendor semantics, CLI, UI, runner, roadmap    |
| [`PROGRESS.md`](PROGRESS.md)                               | The state of the work by phase, open checks, technical debt                            |
| [`progress/`](progress/README.md)                          | Implementation log: what was done, checked and decided, one file per entry             |
| [`BACKLOG.md`](BACKLOG.md)                                 | Proposed features by priority, each with scope, requirements and a done criterion      |
| [`custom-harness.md`](custom-harness.md)                   | How to describe a harness of your own in the config                                    |
| [`custom-harness-examples.md`](custom-harness-examples.md) | Ready configs for nine layouts of such a harness                                       |
| [`RELEASE.md`](RELEASE.md)                                 | How to build and publish the npm packages, the IDE shells and the GitHub Action        |
| [`design/calm.md`](design/calm.md)                         | The calm UI look, default in editors (themes `ide`, `light`, `dark`)                   |
| [`design/daedalyze.md`](design/daedalyze.md)               | The brand theme, default in the browser: palette, contrast, what makes it recognisable |

Read `SPEC.md` before changing the IR or the adapter contract.

## Where the specification is implemented

| Spec section                      | Where                                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Harness IR, trace events          | `packages/ir/src/ir.ts`, `packages/ir/src/trace.ts`                                                                 |
| Adapter contract                  | `packages/adapter-kit/src/adapter.ts`                                                                               |
| Conformance tests                 | `packages/adapter-kit/src/conformance.ts`, `fixtures/`                                                              |
| Rule extraction and rule identity | `packages/adapter-kit/src/rules.ts`                                                                                 |
| Tool config (`config.yaml`)       | `packages/adapter-kit/src/config.ts`                                                                                |
| Launch dir, roots, user layer     | `packages/adapter-kit/src/workspace.ts`                                                                             |
| References between vendors        | `packages/adapter-kit/src/references.ts`                                                                            |
| Vendor adapters                   | `packages/adapter-claude-code`, `packages/adapter-codex`, `packages/adapter-copilot-cli`, `packages/adapter-custom` |
| Budget, lint, binding, coverage   | `packages/engine`                                                                                                   |
| Trace store, run store            | `packages/store`                                                                                                    |
| Scenarios, graders, datasets      | `packages/runner/src/{scenario,grade,dataset,import,mine}.ts`                                                       |
| Runner and Docker sandbox         | `packages/runner/src/{run,workspace,docker}.ts`                                                                     |
| MCP mocks                         | `packages/runner/src/mocks.ts`                                                                                      |
| Judge, model calls, generation    | `packages/runner/src/{judge,model,generate}.ts`, `adapter-claude-code/src/model.ts`                                 |
| Rule checks and statuses          | `packages/runner/src/{rules,suggest}.ts`, `packages/cli/src/rules.ts`                                               |
| Ablation, removal through `write` | `packages/runner/src/ablation.ts`, `adapter-kit/src/write.ts`, adapters' `write.ts`                                 |
| Coverage over runs                | `packages/runner/src/coverage.ts`, `packages/cli/src/run-coverage.ts`                                               |
| Server protocol                   | `packages/server`; Tests and Rules data in `server/src/tests.ts`                                                    |
| CLI                               | `packages/cli`                                                                                                      |
| UI and IDE shells                 | `packages/ui` (screens in `src/screens/`), `shells/vscode`, `shells/jetbrains`                                      |
| CI                                | `action/`                                                                                                           |
