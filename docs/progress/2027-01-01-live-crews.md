# Live: the map reads corrected logs faster, and one broken log does not empty it

- `live/crews` built the model of a session again whenever an event it had already read was corrected, which every reply
  written in several lines does: 0.23 s without an answer from the server at 30,000 calls, up to every two seconds. Corrections of
  tokens, hook decisions and the start of a session are skipped now, since they change nothing of what was called; a
  correction of a call or a subagent still starts over (`packages/server/src/live.ts`).
- A log that cannot be read costs only its own session: it keeps what was known of it, and the others are told as usual.
- Checked: `packages/server/test/live.test.ts`, and a made-up log of 30,000 calls.
