# Creating hooks and MCP servers (D3)

- `dz new hook <event>` and `dz new mcp <name>`, and both kinds in the form behind **+**. For Claude Code, Codex and Copilot CLI.
- New `create` operations of a patch for `hook` and `mcpServer`. The kit adds to JSON (`addToJson`), the Codex adapter to TOML (`addTable`);
  both compare the result with the data before and refuse when anything else would change.
- `packages/server/src/runs.ts`: what is refused (secrets, packages without an exact version), what will run (`EditPreview.runs`) and what
  stops the change (`EditPreview.stopped`, `insist`). It holds for `dz edit --patch` and `edit/apply` too.
- The rights in the preview are sentences of the adapters after the documentation of December 2026. Codex and Copilot CLI name no
  sandbox for servers, Codex none for hooks; the sentences say so.
- Decided: an MCP server without an exact version is refused, with no switch against it. Container images are not checked for a version.
- Decided: hooks for Copilot CLI get the event names of Claude Code, so that one matcher and one script serve both.
- Checked: write conformance on the fixtures with LF and CRLF; the forms in headless Chrome, also 420 px wide; Codex 0.166 lists the
  servers written into a temporary repository (`codex mcp list`). Not checked: a hook or a server in a real session, and Copilot CLI.
