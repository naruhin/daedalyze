# The user layer of Codex (I7, step 3)

- With `--user` the adapter reads `~/.codex/` (AGENTS.md, skills, agents, hooks, MCP servers, settings) and
  `~/.agents/skills`. Before, only plugins.
- 18 more examples, 47 in all, went through Codex 0.166.0 and 0.180.0. They are recorded in a Linux container now: Codex
  on Windows takes `~/.agents/skills` from the real home directory whatever `HOME` says.
- Learnt from the comparison, and followed by the adapter:
  - a blank `AGENTS.override.md` of the user does not hide `AGENTS.md`, unlike one of the project;
  - trust counts per directory. A project marked `untrusted` loses its `AGENTS.md` too, if the mark is on the launch
    directory or inherited by it; one without an entry keeps it;
  - only the user's config can switch off single skills and hooks, and move the root with `project_root_markers`.
- Secrets: values of `env` and headers, passwords in URLs and arguments that look like keys are redacted; other keys of
  the user's servers and agents are left out. `auth.json` stays closed, also when `config_file` of an agent names it.
  Commands of hooks are kept as they are, as with Claude Code.
- Left: Codex runs a hook only after the user has reviewed it. That is not shown yet. `CODEX_HOME` is not followed.
