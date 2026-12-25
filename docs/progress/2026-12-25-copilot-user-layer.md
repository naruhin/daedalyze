# Copilot CLI: the user, plugins and policies (I11, second part)

- `~/.copilot` (instructions, skills, agents, hooks, settings, MCP servers) and `~/.agents/skills`, plugins of both formats,
  and `managed-settings.json` with `policy.d/*.json` of an organization. No change of the IR.
- `scripts/copilot-context.ts` got a home, installed plugins and `/etc/github-copilot`; 50 new examples of the real
  1.0.129. What differs from the documentation is in `docs/ADAPTERS.md`.
- Decision: `config.json` is not opened, because it holds the account, though it also has the list of installed plugins. So the
  state of a plugin installed without a marketplace and the order of installation are not known. Two recorded examples are
  marked as not modelled for this reason.
- Values of keys in MCP servers and hooks from outside the repository are replaced before they reach the IR.
- `adapter-kit`: the private places of `~/.copilot` are on the list of closed files; `managedDir` may name several directories,
  since on Windows and macOS policies and managed settings are in different ones.
- Not tried on Windows and macOS: the policy directories there are from the documentation. Rules by `serverUrl` too, since the
  recorder has no network.
- Left: sessions, runs, editing, Live.
