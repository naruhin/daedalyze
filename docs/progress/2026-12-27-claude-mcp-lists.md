# Claude Code: allowed and denied MCP servers

- `packages/adapter-claude-code/src/mcp-lists.ts` applies `allowedMcpServers`, `deniedMcpServers` and `allowManagedMcpServersOnly`. A server that
  may not load has the reason `mcp-denied` or `mcp-not-allowed` in `ext.notLoaded`.
- Compared with the real Claude Code 2.1.358: 91 cases with `claude mcp list` in a container without network, no key needed, 3 seconds. All give
  the same servers now. The first version, written from the documentation alone, differed in 26 of 90.
- What the documentation does not say, or says otherwise:
  - `deniedMcpServers` in the project and local settings counts too, not only that of the organization and the user.
  - The lists come before the layers: a refused server makes room for one of the same name in a weaker layer.
  - A denied URL is denied with every query, an allowed one only with its own. Paths are resolved (`/a/../b`), `%61` is not decoded.
  - A variable in the host of an allowlist entry is fine. The entry is skipped when the value brings a wildcard, a port, a slash or `..`,
    or is empty. A default in the entry itself may be anything.
- The lists see a server before its secrets are taken out, otherwise a command with a token would never match. Only the answer leaves the module.
- Not shared with Copilot CLI: its rules, compared with its real CLI, look alike but differ in ports, names and the servers of the organization.
- Left: `env` of the project settings is not used for a server, as `claude mcp list` does it. A running session may read it after the trust question.
