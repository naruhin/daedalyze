# I5, step 3: a look in a real browser

**What changed**

- Structure: the graph keeps its zoom and position over a refresh, also when a component is new. Before, every
  reload with new data moved the view back to the whole graph, in the IDE shells too.
- A message about a broken config shows the first line of the parser's text, without the piece of the file.

**How checked**

- Headless Chrome with `dz serve` on a copy of `fixtures/basic` and its logs. On Context, Sessions, a session,
  Structure, Usage map, Vendors, Rules, Tests, a component and Live, `CLAUDE.md` was edited: scroll positions
  and elements stayed, "Loading" never showed, the note came after about 0.4 s. Zoom on Structure and Live
  was compared by eye.
- A new skill, a broken and a repaired config, and a renamed `.claude` directory (Windows).
- A new test for the zoom in `refresh.test.tsx`; it fails without the fix.

**Left:** nothing of I5. The IDE shells keep their own lists of file names, so they do not see imports outside
them; they could switch to `dz serve --stdio --watch` later.
