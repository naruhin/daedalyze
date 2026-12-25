# Copilot CLI: Live (I11, fifth part)

- `liveSessions` and `followTrace` of `adapter-copilot-cli`: running sessions are in `dz live` and on the Live screen. No change
  of the IR, the server or the UI.
- A session is running while `inuse.<pid>.lock` in its directory belongs to a living process. `workspace.yaml` gives the
  directory and the title before the first prompt. The log tells work from rest, and waiting for a permission from waiting
  for an answer.
- The reader of the import does the following too: it marks events that a later line completes, and gives the texts of
  calls and the names of subagent runs outside the events.
- Checked with the real 1.0.129 in Docker, a stand-in for the model and the adapter asking all the time: before the first
  prompt, busy, both kinds of waiting, Esc, a subagent, a second session with `-p`, a crash, a resume, `/exit`. What was
  followed equals the import in all three sessions. A list takes under 2 ms. On Windows a run with `-p` was seen from its
  start to its end.
- The first version went back to the log when the last lock was gone and showed a killed session for a moment. Now a
  directory that ever had a lock is trusted without one.
- Not checked: macOS, an interactive session on Windows, a real model, the screen in a browser with a real session.
