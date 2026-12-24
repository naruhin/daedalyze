# Fixes after the review of the Live looks

- **Sound.** Concert, Cat and OIIA are silent while the session waits for the user and while the player is paused, as the
  graph stands still then. What waits is told in one place for graph, alerts and sound (`isHeld` in
  `packages/ui/src/screens/live/model.ts`).
- **Signals.** "Keeps failing" stays for as long as the calls fail: its age counts from the last failure. Of the subagents
  the open calls of an agent started, the one silent the longest is told, once for all of them; which call started which
  run is not in the log before the run returns, so runs are matched by their start (`startedAt` of a run). Every slow call
  gives its notice, also while an earlier one is open.
- **A page around the UI.** `live:alerts` names its `session`, and an empty list is sent when the session is left.
  `--frame-ancestor` takes `http://127.0.0.1:<port>` only: in a frame of a page on `localhost` the browser does not send
  the session cookie.
- **CLI.** `--exit-with` also works with `--stdio`.
- **Merged with Codex Live.** The search does not call a hook "not used yet" when the vendor logs no hook runs.
- Checked: `pnpm check`; the new tests fail on the code before the fixes. Not looked at in a browser.
- Left: the first look (Blocks) is still to be confirmed; the looks in the VS Code and JetBrains panels.
