# N2: automatic import of new logs

- The page of `dz ui`, VS Code and JetBrains import new session logs once when a repository opens, in the background.
  Off until the user agrees, for one repository at a time. The first import by hand offers it.
- Where the choice is kept: in the browser in `localStorage` (`dz ui` has a port of its own per repository), in the IDEs
  in the private state of the workspace. It is not a setting there: `.vscode/settings.json` may come with a repository.
- An import sends `workspace/changed` only when the imported sessions are others than the clients know. One that finds
  nothing no longer loads every screen again; one made meanwhile by another program still shows.
- Quiet unless sessions came in or the import failed as a whole. Logs that cannot be read are named after an import by
  hand, and in the output or log of the IDE.
- No process of its own: with 30 synthetic logs (231 MB) the first import took 3.3 s and held the server up for 0.12 s
  at most, one new log 0.07 s, nothing new 6 ms.
- The settings menu scrolls in a low window; its last items were out of reach.
- Not in it: logs that come while the page is open. The next opening or an import by hand brings them.
