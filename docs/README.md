# Documentation

| Document                                     | What it holds                                                                                 |
| -------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [`SPEC.md`](SPEC.md)                         | The specification: IR, adapter contract, vendor semantics, CLI, UI, runner, roadmap (Russian) |
| [`PROGRESS.md`](PROGRESS.md)                 | Implementation log by phase and step, open checks, decisions, newest entry on top (Russian)   |
| [`TASKS.md`](TASKS.md)                       | Phase 0 tasks after the first run on a real harness (done; kept for the reasoning)            |
| [`RELEASE.md`](RELEASE.md)                   | How to build and publish the npm packages, the IDE shells and the GitHub Action               |
| [`design/calm.md`](design/calm.md)           | The calm UI look, default in editors (themes `ide`, `light`, `dark`)                          |
| [`design/daedalyze.md`](design/daedalyze.md) | The brand theme, default in the browser: palette, contrast, what makes it recognisable        |
| [`design/ux-audit.md`](design/ux-audit.md)   | UX audit of every screen                                                                      |

Read `SPEC.md` before changing the IR or the adapter contract.

## Where the specification is implemented

| Spec section                      | Where                                                                               |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| Harness IR, trace events          | `packages/ir/src/ir.ts`, `packages/ir/src/trace.ts`                                 |
| Adapter contract                  | `packages/adapter-kit/src/adapter.ts`                                               |
| Conformance tests                 | `packages/adapter-kit/src/conformance.ts`, `fixtures/`                              |
| Rule extraction and rule identity | `packages/adapter-kit/src/rules.ts`                                                 |
| Tool config (`config.yaml`)       | `packages/adapter-kit/src/config.ts`                                                |
| Launch dir, roots, user layer     | `packages/adapter-kit/src/workspace.ts`                                             |
| References between vendors        | `packages/adapter-kit/src/references.ts`                                            |
| Vendor adapters                   | `packages/adapter-claude-code`, `packages/adapter-codex`, `packages/adapter-custom` |
| Budget, lint, binding, coverage   | `packages/engine`                                                                   |
| Trace store, run store            | `packages/store`                                                                    |
| Scenarios, graders, datasets      | `packages/runner/src/{scenario,grade,dataset,import,mine}.ts`                       |
| Runner and Docker sandbox         | `packages/runner/src/{run,workspace,docker}.ts`                                     |
| MCP mocks                         | `packages/runner/src/mocks.ts`                                                      |
| Judge, model calls, generation    | `packages/runner/src/{judge,model,generate}.ts`, `adapter-claude-code/src/model.ts` |
| Rule checks and statuses          | `packages/runner/src/{rules,suggest}.ts`, `packages/cli/src/rules.ts`               |
| Ablation, removal through `write` | `packages/runner/src/ablation.ts`, `adapter-kit/src/write.ts`, adapters' `write.ts` |
| Coverage over runs                | `packages/runner/src/coverage.ts`, `packages/cli/src/run-coverage.ts`               |
| Server protocol                   | `packages/server`; Tests and Rules data in `server/src/tests.ts`                    |
| CLI                               | `packages/cli`                                                                      |
| UI and IDE shells                 | `packages/ui` (screens in `src/screens/`), `shells/vscode`, `shells/jetbrains`      |
| CI                                | `action/`                                                                           |
