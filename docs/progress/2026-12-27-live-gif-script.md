# live.gif from a script

- `pnpm --filter @daedalyze/ui gif` records the Live screen of the demo and writes `docs/assets/screens/live.gif`: 38 pictures, one every
  0.4 s, taken with `shot.ts` (new option `--scale`). `gifenc` writes the file; it is needed for development only.
- The gif is new: it shows the Trends tab, the look Bunker in the list and the forecast with the number of compactions. 1.8 MB instead of 4.3,
  because a picture holds only what has changed.
- Taken out of `components.tsx`: `chartTheme`, `ChartTheme` and what only they used (`cssVar`, `prefersReducedMotion`, `CHART_COLORS`).
- `packages/server/test/handoff.test.ts`: the test of three agents has more time. It ran into the limit of 20 s on the Intel Mac of CI.
- Left: a person should look at the gif once in the README.
