# M6, step 2: the commands in a terminal

- `packages/cli/src/views.ts`: a terminal layout for `scan`, `lint`, `budget` (with `--base`), `drift` and
  `coverage`; `page.ts` holds what the screens share. The plain text of these commands is unchanged and
  goes to files and pipes. `dz ui` shows the compact logo.
- Not styled yet: `coverage --source runs`, `edit`, `live`, `trace`, `run`, `rules`, `runs`, `report`.
- Checked: tests in both layouts (facts, exit codes, JSON, 60 and 80 columns); every screen in a Windows
  pseudoterminal (ConPTY), with `NO_COLOR` too. About 2 s per command from the sources.
- Not checked: terminals of macOS and Linux, and Windows consoles without 256 colours.
- M6 is done.
