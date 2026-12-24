# Security lint: a shell without limits (I6, step 2)

- `security/unrestricted-shell`. Claude Code: `Bash`, `Bash(*)`, `PowerShell` or `PowerShell(*)` in `permissions.allow` is
  a warning; `bypassPermissions` in force is an error. Codex: `danger-full-access` (`sandbox_mode` or
  `default_permissions`) is a warning, with `approval_policy = "never"` an error.
- The verdict is about the settings together: a deny or ask rule for the whole tool in any layer, a stronger
  `defaultMode`, `disableBypassPermissionsMode`, `allowManagedPermissionRulesOnly` or a closer Codex config clears it.
- `diagnose` gets the layers to read; `SourceDiagnostic` and the result of a lint rule may carry a `level`.
- Checked: the vendor documentation of December 2026, and tests with positive and negative cases for both vendors.
- Found in the documentation: Claude Code ignores `bypassPermissions` of project and local settings since 2.1.257, so
  there it is only a warning. Its sandbox does not hold commands an allow rule matches unless
  `allowUnsandboxedCommands` is off. `approval_policy = "never"` inside a sandbox is a safe setting for CI and no
  finding. Agent files cannot widen either vendor's limits.
- Decision: no `permission` nodes in the IR, unlike the plan. Allow lists run to hundreds of rules, and their commands
  may hold tokens that would reach reports and exports. The adapters read the rules and pass on the verdict only.
- Left: `allowed-tools: Bash` of skills and commands, which allows the shell while they run; Codex `requirements.toml`.
