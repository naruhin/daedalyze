# What an organization sets for Codex (I7, step 4)

- With `--user` the adapter reads the system directory (`/etc/codex`: config, hooks, agents, skills),
  `managed_config.toml` and `requirements.toml` (`src/managed.ts`).
- 21 more examples, 68 in all, went through Codex 0.166.0 and 0.180.0 in a container. MCP servers now come from
  `codex mcp list`, which also says what the requirements switch off.
- Learnt from the comparison:
  - the system directory is weaker than the user's config, `managed_config.toml` stronger than the project's;
  - "only managed hooks" keeps the hooks of all three files, not just those of the requirements;
  - an empty `[mcp_servers]` switches off the servers of plugins as well, even those listed for the plugin;
  - patterns for arguments and URLs must fit as a whole, patterns for hosts need not;
  - addresses of marketplaces are compared as text; only for GitHub a missing `.git` makes no difference.
- Forbidden components stay in the IR as not loaded, with the reasons Claude Code's managed layer uses.
- Left: requirements from the cloud or a macOS profile are not files. `[[remote_sandbox_config]]` depends on the host
  name and is not applied.
