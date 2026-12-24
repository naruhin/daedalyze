# All `.codex/` directories of a Codex session (I7, step 2)

- The adapter reads `.codex/` of every directory from the root to the launch directory (`src/layers.ts`). Before, hooks,
  MCP servers and agents came from the launch directory only.
- Ten more example repositories went through Codex 0.166.0 and 0.180.0, 29 in all. Hooks and MCP servers come from
  `codex app-server` (`hooks/list`, `config/read`), which needs no login and no model call. Both versions agree.
- What Codex does, and the adapter now too:
  - hooks of all directories run; `[features] hooks = false` switches all of them off;
  - `hooks.json` with any key besides `hooks` and `description`, or with comments, is dropped as a whole. We read such
    files, also an event map without `hooks`. Now `dz lint` reports them (`sources/invalid-metadata`);
  - MCP servers are merged key by key, the closest directory wins, `enabled = false` switches one off;
  - of agents with one name the closest wins, and `[agents.<name>]` wins over a file of the same directory. An agent
    whose `config_file` is missing does not load.
- An MCP server put together from several files cannot be removed by an edit of one of them, so `dz edit` and **Fix**
  refuse it and name the files. The same goes for an agent declared in `config.toml`.
- Ids of hooks and agents in a directory below the root now start with it (`apps/web:Stop:*:0.0`). Ids at the root stay.
- Left: whether the project is trusted is in the user's config; an untrusted one has no hooks, servers or agents.
