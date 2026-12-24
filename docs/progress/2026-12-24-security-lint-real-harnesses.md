# Security lint: real harnesses (I6, step 3)

- The new rules ran over 46 public repositories with `.claude`, `.mcp.json` or `.codex` files (found with the GitHub
  code search, up to 60 MB each; one checkout was cut short) and one private project.

| Rule                 | Findings | Repositories | False |
| -------------------- | -------- | ------------ | ----- |
| unpinned-mcp-package | 34       | 9            | 0     |
| unrestricted-shell   | 3        | 2            | 0     |
| missing-hook-script  | 9        | 1            | 9     |
| insecure-mcp-url     | 0        | 0            | 0     |

- The nine false ones were one file with a placeholder, `__CLAUDE_LEVERAGE_DIR__/scripts/…`. Such paths are skipped now,
  and a second run has none.
- Of 188 hooks, 112 name a script the rule can judge. The rest are inline scripts, installed programs, modules
  (`python -m`) and absolute paths of the author's machine. `uv run python x.py` is judged now.
- Levels stay. No unpinned package was a dependency of its project, so the lockfile case is rare.
- `packages/server/test/security-lint.test.ts` goes from the files of all three adapters to findings, SARIF and the
  config, with the risks and without them. `docs/CLI.md` lists the security rules.
- `rewrites.test.ts` has 60 s per test: a macOS machine of CI once needed more than 20 s.
- Left: `insecure-mcp-url` met no real case, only loopback addresses. An absolute path of one machine in a committed hook
  does not work for others; that could be a rule of its own.
