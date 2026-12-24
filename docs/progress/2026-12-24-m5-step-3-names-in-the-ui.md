# M5, step 3: names of sessions in the UI

- Own or automatic names in Sessions, on the session page, in the palette, on the Context shelves, on the "not found"
  page and in Live; vendor, start, branch and model next to them. The rules are in SPEC, "Names of sessions".
- `packages/ui/src/shell/SessionName.tsx`: one dialog to rename, buttons for Rename and Pin, `F2` and `P` on a row.
- The server answers a waiting `live/events` at once when the session gets another name or pin.
- Checked: component tests (`packages/ui/test/names.test.tsx`); the built UI in Chrome on a real server with a copy
  of a real store, with real key presses: rename, pin, focus, palette, a running session in Live, 1400 and 420 px.
- Decision: the lists show the active time instead of the time from start to end, so it agrees with the name.
- Limit: on a row of Sessions renaming and pinning need the keyboard; with a mouse it is done on the session page.
- Left: `dz trace list`, the changelogs after merging `main` (0.1.2 and 0.1.3 are released there), the pull request
  (step 4). Not checked inside VS Code and JetBrains.
