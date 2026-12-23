# M6, step 1: the start screen of `dz`

- `packages/cli/src/summary.ts`: `dz` alone in a terminal. `banner.ts` holds the logo (large and compact),
  `style.ts` colours, wrapping and the shares of the bar. `IO.terminal` tells a terminal from a pipe.
- A store that does not exist is replaced by one in memory, so that nothing is created.
- Under `npx` the commands are written as `npx @daedalyze/cli`: there is no `dz` afterwards.
- Checked: tests for two vendors, a healthy repository, none, a pipe, 30 to 80 columns, colours, control
  characters in a config; the coloured output rendered in Chrome.
- Left: a real terminal, README and `docs/CLI.md`, the pull request (step 2). The other commands have no
  colours yet.
