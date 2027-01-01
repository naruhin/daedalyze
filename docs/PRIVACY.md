# Privacy and safety

- Only `dz init`, `dz new`, `dz describe`, `dz handoff`, `dz transfer`, `dz edit`, `dz lint --fix`, `dz optimize --apply`, and **Fix**, **New component**, **Configure custom harness**, **Hand work to**, **Copy to** and **Delete** in the web UI and
  the IDEs (`edit/apply` of the local server) change the harness. They write exactly the change you saw and confirmed, only inside the repository, never in
  `.git`. `dataset` and `rules` commands write to
  `.daedalyze/` as described in their help.
- Adapters only read files. Hooks and plugins of the analysed repository run only inside the
  Docker sandbox of `daedalyze run`, which is what that command tests. Its MCP servers do not run
  there: mocks replace them.
- The commands of `script` graders run in the same Docker, in containers of their own without network and keys, on copies of the repository: in `dz run`, `dz prove`,
  `dz optimize --verify`, `dz dataset check` and from the **Tests** screen, each time only after you saw them and agreed. What they write is not stored. `--show-output` and the
  trial before the runs print the end of it, with known kinds of secrets and home paths cut out.
- `dz launch` is the exception: it starts the CLI of the vendor on your machine, without a sandbox, as you would yourself. The
  hooks and MCP servers of the repository run then. It starts nothing else, passes on only what you put after `--`, and asks before
  the first start of a vendor in a repository and whenever what runs there has changed. The answer is kept in `launched.json` in the user data directory: the
  path of the repository, the vendor, the date, and for each hook, MCP server and other command its name, its file, a digest, and the paths and digests
  of the scripts it names. The commands themselves and the values of variables are not kept. A trial (`--patch`, `--without`) makes a git worktree in `trials/` of the same directory. The command
  removes it when the session never started, or after you said yes; otherwise it stays until you remove it.
- `dz budget --measure-mcp` is the other exception: it starts the MCP servers of the repository on your machine, without a sandbox, or
  connects to their addresses, to ask for their list of tools. It shows first what will start, with which variables, and asks; without the flag nothing
  starts. A server gets the variables its config names and a few that programs need, such as `PATH`, not your whole environment. No
  tool is called, and the program is stopped after the answer or after a minute. Kept in `mcp-sizes.json` in the cache directory: a digest of
  the config, the date, the number of tools and their size in tokens. The names and texts of the tools are not kept. Servers in your
  home directory are not started. With `--tokens api` the texts of the tools go to the token counter of the provider, as other texts do.
- Your personal files (`~/.claude`, `~/.codex`, `~/.agents`) are read only when you ask: `--user` on the command
  line, **Count personal settings** in the browser (until `dz ui` stops), or the setting of the IDE. Files with
  credentials are never opened.
- `dz scan` and the web UI count the sessions that tools have in this repository, to name one whose files do not show it. Nothing of them is stored.
- Trace import keeps sizes, digests, names and paths, never the text of prompts or tool results.
  `~/.claude.json` is read only for MCP server entries, with values redacted.
  OpenCode keeps its sessions in one database together with its tokens: it is opened read-only, and only the tables of the sessions are read.
- Live (`dz live` and the Live screen) reads the log of a running session and stores nothing; its map reads those of all running sessions of the repository while it is open. **Show commands**,
  off by default, shows the command, search pattern or URL of each call, with known kinds of secrets and home
  paths cut out.
- `dz trends` and the Trends screen read the history of your git repository: ids, times, titles and file names of commits that changed the harness.
  Nothing of it is stored or sent, and a partial clone fetches nothing for it.
- `dz usage export` shows how often you used each component of the repository, and with `--out` writes these counts to a file for your team: ids of the
  components, sessions, uses, days, and a random id that is kept in `usage-ids.json` in the user data directory. It has no prompts, commands or session
  ids, and no name of you or the machine; your own components are left out. It still describes the work of one person, so commit only the
  file of `dz usage merge`, which has no ids. Nothing is sent: you pass the file on yourself.
- `dz trace export --out` writes one imported session for other tools: times, sizes, tokens, and the names of models, tools, agents, skills and MCP
  servers. It has no texts, commands, error messages or paths. Nothing is sent: what a tool does with the file you load into it is up to that tool.
- `dz snapshot --out` writes what your machine loads in a repository, for `dz doctor --against` on the machine of a colleague: names, sizes and
  digests of the components, versions, the operating system, the commit and the names of harness files you changed. It has no texts,
  no environment variables and no paths of your machine. Of the settings it has the model and the permission mode, and permission rules only as
  digests. With `--user` it has the names of your own components and your model and mode; the command shows them first, and `--hide-personal`
  puts numbers in place of the names and leaves out those values. Whoever has the same text can recognize it by its digest, and a short one,
  such as the name of a model, can be guessed from it. Nothing is sent: you pass the file on yourself.
- `dataset mine` reads prompt text from the vendor logs, redacts keys, tokens, credentials and
  e-mail addresses, and writes proposals to `.daedalyze/proposals/` with a `.gitignore` next to
  them. Nothing enters a dataset until you accept it.
- No telemetry. Network use is opt-in: `--tokens api` (sends the counted files to the Anthropic
  count-tokens endpoint), `dz policy update` (your git fetches the commit that `extends` names), the agent runs and judge votes of `daedalyze run`,
  `dataset generate` and `rules suggest`. What sends something says so and asks first.
- The GitHub Action calls no model unless you set `run-label` and the label is on a pull request from your own repository. It
  then runs the scenarios in the Docker sandbox with the key you gave it. The comment has scores, cost and names of
  scenarios, no replies and no error texts of runs.
- The local server listens on loopback only and requires a one-time session token.

Token counts are local by default (`o200k_base`, an approximation that runs low for Claude).
Caches live in the user cache directory (`$XDG_CACHE_HOME`, `%LOCALAPPDATA%` or `~/.cache`, then
`daedalyze/`): `tokens.json` and `store.sqlite` (imported sessions, can be deleted). Run results
cost money and cannot be rebuilt, so `runs.sqlite` lives in the user data directory
(`$XDG_DATA_HOME`, `%APPDATA%`, `~/Library/Application Support` or `~/.local/share`, then
`daedalyze/`); an older one in the cache directory moves there on first use. `--store` and
`--run-store` override the files.
