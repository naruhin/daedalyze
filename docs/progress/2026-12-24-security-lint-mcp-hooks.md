# Security lint: MCP servers and hook scripts (I6, step 1)

- `security/unpinned-mcp-package` (warn): `npx`, `pnpm dlx`, `yarn dlx`, `bunx`, `uvx`, `pipx run` and their long forms
  without an exact version, also behind `cmd /c` and `env`. Tags, ranges and branches do not count as exact.
- `security/insecure-mcp-url` (warn): `http://` at another machine. The message has the host only, never the login, path
  or query. Names without a dot and `*.docker.internal` count as local; private addresses such as 192.168.x.x do not.
- `security/missing-hook-script` (warn): the adapters look, since the engine reads no files. `missingHookScripts` in
  `adapter-kit` takes the command apart; each adapter gives its variables and the directories a path may start from.
  `SourceDiagnostic` got the code `missing-hook-script` and an optional `nodeId`.
- Checked: tests with positive and negative cases per rule, for the scripts per adapter. The start of hooks was compared
  with the vendor documentation: Claude Code has a form with `args` and no shell, Codex advises
  `$(git rev-parse --show-toplevel)`.
- Decisions: a doubtful command is left alone. Only the first command of a line counts, and paths in `node_modules`,
  `dist` and the like are skipped because a checkout does not have them. Only hooks of the repository are checked, not
  those of the user layer or of plugins.
- The fixture `basic` stands for a healthy harness, so it got the script of its hook and an exact version.
- Known gap: `npx name` runs a dependency of the project when there is one, with the version of the lockfile. The rule
  does not look at `package.json` and warns anyway.
- Left: `security/unrestricted-shell` (needs `permission` nodes) and a run over real harnesses to count false alarms.
