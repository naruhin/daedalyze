# Token counts with a sense of scale (N4)

- `BudgetLine` has `share` and `rank`, worked out once in `computeBudget`. `component/get` passes them on with `ranked`, the number of items with a size.
- `packages/server/src/share-text.ts`: a share in words, for the CLI and the UI. A small part is `<1%`, never `0%`.
- Shown in `dz budget` (terminal and plain text), in the three views of Context, and on the page of a component.
- Decided: on the page of a component the tile has only the share and the list "Carried by" the place too. Both in the tile cut off the names of agents.
- Checked: a test compares the page of a component with the context of each agent; the demo at 1280 and 420 px, dark and light.
