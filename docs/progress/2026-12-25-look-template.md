# A template for looks of the Live screen, and the skill `/look-create`

- `docs/LOOKS.md`: a description to fill in, the steps, the commands and the rules for a new look.
- `packages/ui/src/screens/live/looks/template.ts`: a small whole look to copy. It is not on the screen and not in the
  bundle; `live-looks.test.ts` holds it to the rules of the others, so that a copy starts right.
- `.claude/skills/look-create`: the skill goes through the guide with a person who only says what the world looks like.
- A look is one file and one entry in `looks/index.ts`: name, button, title, sign and class stand together, and
  `LookName` comes from the list. The test of the buttons reads the list too.
- The sheet: `?route=look&look=<name>` of the demo page (`packages/ui/src/demoLook.ts`) draws every kind in its states and
  a link in its three; `pnpm --filter @daedalyze/ui shot look` takes a picture of it. `?look=` also works for Live.
- Decisions: looks come into the repository with a pull request. Loading them from the files of a user would run foreign
  code on a page with session data, so it is left out.
