# Team policy (I17)

- `policy`, `lint.exceptions` and `extends` in `.daedalyze/config.yaml`; `dz policy update`. The rules are in `packages/engine/src/policy.ts`, what an MCP
  server is in `mcp.ts`, the shared copy in `packages/adapter-kit/src/config.ts`, the command in `packages/cli/src/policy.ts`.
- New optional method of the adapter contract: `forbiddenGrants`. Only Claude Code has it (`grants.ts`). The text of a permission rule never leaves the adapter.
- `lintHarness` in `packages/server/src/host.ts` replaces the direct calls of `lint` in the CLI and the server.
- `LintFinding.subject`: what a policy finding is about. `compareFindings` uses it, so that another forbidden server under the same name is a new finding.
- Decided: one shared config, not a list, and an `extends` in it is not followed.
- Decided: `dz report --base` goes by the rules, exceptions and policy of the base. This changes the behaviour for `lint.rules` too.
- Decided: a package counts as such only when nothing else can be run by the command line. Everything else is `command:<command line>`.
- Decided: exceptions from `policy/mcp-server` name the package or address. By name, a pull request could put another server behind an accepted name.
- Checked: tests for each rule; pull requests in real git repositories, among them a server with an exception of its own; a shared policy from a local git
  repository; a trial with Claude Code and Codex in one repository; the list of accepted findings in the browser.
- Left: permissions of Codex and Copilot CLI; a policy repository on GitHub and the Action in a real pull request.
