# The context of Codex compared with a real Codex (I7, step 1)

- `codex debug prompt-input` prints what the model gets, without a model call or a login. 19 example repositories went
  through Codex 0.166.0 and 0.180.0; `test/reality/recorded.json` holds the result and a test compares the adapter with it.
  `scripts/codex-context.ts` records another version.
- Both versions choose the same instructions, skills and agents. Only the list of skills differs: 0.166 has
  descriptions, 0.180 names and paths.
- Corrected in the adapter:
  - an empty or blank `AGENTS.override.md` hides `AGENTS.md`; we took the `AGENTS.md`;
  - `project_doc_fallback_filenames` was not read;
  - skills are also in `.codex/skills` and in nested directories, up to six deep;
  - skills without a description or with a name over 64 characters, and agents without a name, a description or
    `developer_instructions`, do not load;
  - `allow_implicit_invocation: false`, `omit_skill_descriptions = false` and `skills.include_instructions = false`
    change the list of skills;
  - of agents with one name the first file by path counts.
- Learnt for the next steps: agents come from `.codex/agents` of every directory from the root to the launch directory,
  the closest wins, then those of the user. `[agents.<name>]` with `config_file` defines one too. An untrusted project
  loses its agents and config but keeps instructions and skills. `~/.codex/AGENTS.md` comes first and is not part of
  the byte budget. `skills.config` counts only in the user's config. Without a git repository only the launch directory
  counts.
- Codex starts the MCP servers of the repository even for this command, so the script runs on our examples only.
- Left: since 0.180 the prompt has the `instructions` of each MCP server. They come from the running server, so the
  adapter cannot know them. The names of deferred MCP tools are not in the output, so that part stays unconfirmed.
