# Example configs for custom harnesses (I10, done)

- `docs/custom-harness-examples.md`: eight layouts, each with its files and config. The files are in
  `fixtures/custom-examples`, and `packages/server/test/custom-examples.test.ts` checks that the document has the same
  configs, that each finds what it should, and that `dz lint` has nothing to say.
- Found by writing them: the files of a tool without an adapter got the advice to delete them. The host now marks them
  with `ext.loadedElsewhere`.
