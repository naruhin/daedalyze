# Privacy and safety

- Only `dz edit` changes the harness, and the `edit/apply` method of the local server that does the same.
  Both write exactly the change you saw and confirmed, only inside the repository, never in `.git`.
  The IDE extension for VS Code cannot call that method yet. `dataset` and `rules` commands write to
  `.daedalyze/` as described in their help.
- Adapters only read files. Hooks and plugins of the analysed repository run only inside the
  Docker sandbox of `daedalyze run`, which is what that command tests. Its MCP servers never run:
  mocks replace them.
- Trace import keeps sizes, digests, names and paths, never the text of prompts or tool results.
  `~/.claude.json` is read only for MCP server entries, with values redacted.
- `dataset mine` reads prompt text from the vendor logs, redacts keys, tokens, credentials and
  e-mail addresses, and writes proposals to `.daedalyze/proposals/` with a `.gitignore` next to
  them. Nothing enters a dataset until you accept it.
- No telemetry. Network use is opt-in: `--tokens api` (sends the counted files to the Anthropic
  count-tokens endpoint), the agent runs and judge votes of `daedalyze run`,
  `dataset generate` and `rules suggest`. Each says what it sends and asks first.
- The local server listens on loopback only and requires a one-time session token.

Token counts are local by default (`o200k_base`, an approximation that runs low for Claude).
Caches live in the user cache directory (`$XDG_CACHE_HOME`, `%LOCALAPPDATA%` or `~/.cache`, then
`daedalyze/`): `tokens.json` and `store.sqlite` (imported sessions, can be deleted). Run results
cost money and cannot be rebuilt, so `runs.sqlite` lives in the user data directory
(`$XDG_DATA_HOME`, `%APPDATA%`, `~/Library/Application Support` or `~/.local/share`, then
`daedalyze/`); an older one in the cache directory moves there on first use. `--store` and
`--run-store` override the files.
