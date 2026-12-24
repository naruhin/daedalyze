# I9, step 2: pointers to `dz doctor` and its documentation

- `dz run` (and `dz optimize --verify`, which shares the code) names `dz doctor` when Docker or credentials are missing.
- `docs/CLI.md`, both READMEs, the changelog and the state of the backlog. Step 5 of I10 is done with it: a likely
  harness directory without a `custom` entry is a warning with the entry to add.
- Checked: the tests of both error messages; `dz doctor` on a real machine in three repositories.
- Left: I9 is done. Not checked: a real Node.js older than 22.15.
