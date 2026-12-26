# Vendor directories outside the home

- `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `COPILOT_HOME` count for the user layer, plugins, skills, session logs, Live, bound sessions, snapshots, `doctor`
  and the files the IDE shells open. Before, only the sessions of Claude Code followed.
- Decision: the IR keeps the usual path (`~/.codex/config.toml`). `RepoRef.movedHome` says where it is on the disk, and `homeSpot` in `adapter-kit` is the
  one place that looks it up. So ids, comparisons and the list of closed files stay as they are.
- A directory moved within the home stays closed under its own name too: `~/.claude-work/.credentials.json` is `~/.claude/.credentials.json`.
- What is left in the usual place does not count, as with the vendors.
- `~/.claude/.claude.json` is on the closed list now, with and without the variable.
- Checked with the real CLIs in a container without network (`claude mcp list`, `codex mcp list`, `copilot mcp list`): each reads its server from the
  directory of the variable and not from the usual one, a relative value starts at the working directory, an empty one counts as not set.
  Codex stops when the directory is missing; `doctor` warns.
- Tests: every fixture with a home gives the same IR and diagnostics with the directories elsewhere, outside the home and in it, and no private file is read.
- Left: whether Cursor follows the variables of others; `COPILOT_CUSTOM_INSTRUCTIONS_DIRS`, `COPILOT_SKILLS_DIRS`; `CLAUDE_CODE_PROJECT_DIR_NAME`.
