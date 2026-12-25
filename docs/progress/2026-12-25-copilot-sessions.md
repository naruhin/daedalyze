# Copilot CLI: past sessions (I11, third part)

- `traceSources`, `importTrace` and `minePrompts` over `~/.copilot/session-state/<id>/events.jsonl`; coverage, session
  names and `dz dataset mine` work with them. No change of the IR.
- Checked with sessions of the real 1.0.129 and a stand-in for the model: tools, edits, a skill, a command, an MCP server,
  nested subagents and one in the background, a hook that denies, refused permissions, an error of the model, a resume and
  `/compact`. The sums of tokens equal the accounting of the session; the call of a compaction comes on top, since Copilot
  leaves it out there.
- Hooks are logged by event only. New in `adapter-kit`: `builtins.hookRuns`, by which the engine finds the hooks that fit.
- Sessions of a tool that stands apart no longer make the files of other tools look missing (`bindSession` in `server`).
- Not checked: sessions with a real model and of the interactive mode, `apply_patch`, `/skill` typed by the user, automatic
  compaction. They follow the documentation of the event stream.
- Left: runs, editing, Live; an agent chosen with `--agent` is not counted as used.
