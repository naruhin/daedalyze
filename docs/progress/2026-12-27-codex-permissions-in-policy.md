# The policy checks the permissions of Codex

- `forbiddenGrants` in `adapter-codex`: `policy.permissions.deny` knows commands (`Bash(git push *)`) and `danger-full-access`. A breach is an
  `allow` rule in `rules/*.rules` next to a trusted config, or a sandbox that is switched off. `allowed_sandbox_modes`,
  `allowed_permission_profiles` and `[rules]` of `requirements.toml` count.
- The rules files are Starlark. `command-rules.ts` reads calls with plain values and runs nothing; a file with a loop, a function or a sum
  is `policy/not-checked` with its name.
- Compared with `codex execpolicy check` of 0.166 in a container without network: 39 files with 9 commands each. No answer differs; 3 files
  that Codex reads are left out here (a loop, a code such as `\\x69`), which is said, not guessed.
- From the source of Codex: when it refuses one rules file, it goes without all of them, and only the rules of the organization are left. So
  next to a file that is not read no other file settles a command.
- In its sandbox Codex runs commands unasked. That is neither a breach nor proof that the policy holds, so it is `policy/not-checked` with this
  reason until a shared rule decides it.
- Copilot CLI: the settings of a repository have no key for permissions, so nothing can be given there. `policy/not-checked` says so now, and
  names the file where a person can look.
- Left: tools of MCP servers that Codex approves by itself (`default_tools_approval_mode`), `network_rule`, and permission profiles of one's own.
