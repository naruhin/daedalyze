# I5, step 1: the server watches the harness files

**What changed**

- `adapter-kit`: `recordReads` notes in a `ReadLog` which files are read and which directories are
  listed through `fs.ts`, with a hash of each text and with what a reader would accept in a directory.
  `listDir` takes the names a caller looks for; `readText` takes `part` for files of which only a part
  counts (`~/.claude.json`).
- `server`: `HarnessWatcher` (`watch.ts`) watches exactly what a `ReadLog` names. `HarnessService.watch()`
  switches it on; nothing calls it yet, so `dz ui` and `dz serve` behave as before.
- After a burst (300 ms of silence, 2 s at most) the harness is read again and compared with the last
  one. Only a difference sends `workspace/changed {reason: "files", files}`.
- A harness that cannot be read keeps the last good one; `watchState.message` says why.

**How checked**

- `packages/server/test/watch.test.ts`, in the mode of the platform and with one watch per directory: a
  change, a burst, a new file in a new directory, a deletion, a directory that comes back, saving by
  renaming, an import outside the known names, scenarios, a broken config, the user layer, a reload, a
  system that refuses.
- A tree of 2,000 directories and 10,000 files on Windows: about 0.8 s from the change to the
  notification, 0.5 s of it reading. 5,000 writes to other files do not make it read the harness again.

**Decisions**

- The list of files comes from the reading, not from names of vendors: imports, `custom` paths and the
  user layer are covered, and a new adapter needs nothing.
- Windows and macOS use one recursive watch per tree: on Windows a watch on a directory keeps its parents
  from being renamed. Linux uses one watch per directory, without `node_modules`.
- An edit in the UI and a Reload are not reported twice: the comparison finds no difference.

**Left:** `--no-watch`, the note and the watch state in the UI (step 2).
