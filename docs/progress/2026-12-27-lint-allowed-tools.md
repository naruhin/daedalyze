# Lint: a whole shell in `allowed-tools`

- `security/unrestricted-shell` warns when a skill or command of Claude Code has `Bash`, `Bash(*)`, `PowerShell` or `PowerShell(*)` in
  `allowed-tools`, with the line of the field. All forms count: names with commas or spaces, a list of YAML.
- Why: Claude Code applies the field of a project skill in `-p` even in a folder nobody has trusted (its documentation of December 2026).
- Not reported: rules for some commands, a shell the settings have opened already (one finding is enough), a shell that a deny or ask
  rule, a closed sandbox or `allowManagedPermissionRulesOnly` holds, and skills of plugins and of the organization, which are not changed here.
- Skills of the user are looked at with `--user` only, like the rest of these rules.
- Checked: tests for every form and every exception; the fixtures have no new finding.
