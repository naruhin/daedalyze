# Tests stay out of the developer's own data

- Found by the maintainer: the Rules screen of the released 0.4.1 said that `runs.sqlite` "was written by a newer Daedalyze (run store 6)".
  No released version writes that format. The tests did: `summary.test.ts` names no run store, so it opened the one of the user, and on a
  branch with a newer format it brought that file to the new format.
- All tests now get a temporary directory for stores and caches (`test/own-data.ts`, started once by vitest), so a test that forgets to
  name a store cannot reach the real one. A test of its own watches over that.
- Branches made before this have to take it over from `main`; until then their tests still open the real file.
