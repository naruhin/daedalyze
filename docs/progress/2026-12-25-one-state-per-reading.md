# One state of the disk per reading

- `watch.test.ts` failed on macOS in PR #49 with one notification too many. It was not the slow machine: a reading of
  the harness opened `CLAUDE.md` six times, for every adapter that wants it. A change halfway gave a harness with the
  old lines and the new digest, so two notes came: one with the old number of tokens, one without files.
- `recordReads` now takes every file and directory from the disk once per reading. Outside of it nothing changes.
- A file of which only a part is used (`~/.claude.json`) is not kept, and no longer wipes the digest noted by another
  reader.
- `firstrun.test.tsx` failed in the same run for a plain reason: the screen was still loading after a second. On CI the
  UI tests now wait up to 5 seconds for an element.
