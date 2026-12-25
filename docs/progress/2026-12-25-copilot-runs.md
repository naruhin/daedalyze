# Copilot CLI: runs and editing (I11, fourth part)

- `dz run` drives `copilot -p --output-format json` in the sandbox (`headless`), and `write` edits, creates and removes the
  components of a repository. No change of the IR.
- MCP: mocks take the place of servers with the same name through `--additional-mcp-config`, every other one is off through
  `--disable-mcp-server`. `HeadlessCli.invocation` may be asynchronous now, since it reads the names in the working copy.
  A server in the header of an agent starts in spite of a mock with its name, so `prepare` takes those out of the copy.
- The only credential is `COPILOT_GITHUB_TOKEN`. Copilot would take `GH_TOKEN` and `GITHUB_TOKEN` too, but they often open
  more than Copilot, and the agent in the sandbox can read its environment.
- Checked with the real 1.0.129 in the runner's own image and Docker driver, with a stand-in for the model: mocks, servers
  that must not start, tool lists, a hook, a subagent, a prompt that starts with a dash, an error of the model, a timeout.
- The suite for writing learned that a file which is there only by an import goes with it, that the id of an overridden
  component changes when the winner goes, and that a vendor may call a field differently (`applyTo`).
- Not checked: a run with a real model and a real token, so neither the login nor the list of allowed hosts.
- Left: Live.
