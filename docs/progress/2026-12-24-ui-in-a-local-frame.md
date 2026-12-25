# The web UI can be shown inside another local page

- `dz serve --frame-ancestor http://127.0.0.1:<port>` names one local page that may show the UI in a frame: the CSP then
  says `frame-ancestors <that origin>` and `X-Frame-Options` is left out. Without the option nothing changes. Any other
  origin than loopback with a port is refused (`packages/server/src/http.ts`, `packages/cli/src/serve.ts`).
- `dz serve --exit-with <pid>` also stops the server when that process ends, for a program that starts the server and may
  be killed without stopping it.
- Claude Code session logs and the list of running sessions are read from `CLAUDE_CONFIG_DIR` when it is set
  (`sessionsHomeOf` in `packages/adapter-claude-code/src/trace.ts`); `--home` and any other home still name `<home>/.claude`.
- Checked: `pnpm check`; the Live screen in a frame of another local page on Windows, with a session of a profile named by
  `CLAUDE_CONFIG_DIR`.
- Left: the user layer (`--user`) is still read from `~/.claude`.
