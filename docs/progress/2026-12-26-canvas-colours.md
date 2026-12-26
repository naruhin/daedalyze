# The canvases take every colour a theme may have

- With `vite dev` the graph of Live and of Structure was all in one colour in the themes ide, light and dark. The theme is written with
  `light-dark()`, which the build replaces and the dev server does not. A canvas does not take it and keeps the colour before it.
- `packages/ui/src/themeColor.ts` lets the browser work a colour out and gives it as `#rrggbb`; `readColors` and `liveColors` read through it.
  This also brings back the glow of colours made with `color-mix()`, which was missing in the build: MCP servers, and agents from the
  ninth on.
- On a dark look the colours of a light page are made brighter (`dressed`): failures were dark red on black.
- Checked: which of 21 theme colours the canvas takes, in four themes, on the dev server and the build, in Chrome and Opera GX; pictures of all
  15 looks in the themes dark, light and daedalyze in Opera GX on the dev server, and in the theme dark in Chrome on the build.
- Left: `chartTheme` in `components.tsx` reads its colours the old way, but nothing uses it any more.
