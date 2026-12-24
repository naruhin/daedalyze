# Running Codex sessions, in the adapter (I7, step 5, first half)

- `packages/adapter-codex/src/live.ts`: `liveSessions` and `followTrace`, so `dz live` and the Live screen take Codex
  sessions in. They only read files; nothing in the user's Codex is changed.
- A session runs while Codex holds the lock on `~/.codex/thread-writer-locks/<thread id>.lock`. Windows refuses to
  read a held file, Linux lists it in `/proc/locks`. macOS tells neither: there a lock file counts while the log was
  written in the last 30 minutes. Builds without locks: a log written in the last 2 minutes.
- Busy or idle comes from the marks of turns in the log. Codex logs nowhere that it waits for a permission or an
  answer, nor hook runs: such a session reads as busy with an open call. A session is listed from its first prompt on,
  because before it nothing says which directory it belongs to.
- The importer reads a log in parts now and gives the same events; the trace conformance suite checks it.
- Found with real logs and fixed in the import too (`traceVersion` 3, sessions are imported anew):
  - subagents were lost: their `session_id` is that of the root session, the fixture had been invented without it;
  - a subagent that inherits the parent's history has a copy of it in its log, which would have counted twice;
  - `agent.returned` is new for Codex, from the end of the subagent's turn, and `agent.spawned` knows its run.
- The live model lets an agent go on that is given more work after it returned.
- Checked with Codex 0.166.0 and 0.180.0 against a local stand-in for the model: `codex exec` and the terminal window on
  Linux, `codex exec` on Windows (0.180.0), both generations of subagents. In every run the followed events equalled
  the import.
- Left: labels in the UI and in `dz live` for what Codex does not say, and the documents. macOS was not tried.
