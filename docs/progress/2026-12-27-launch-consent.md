# The answer to `dz launch` holds for what was shown

- Up to 0.4.1 `launched.json` had a date for each repository. A hook changed later started without a question, and so did another vendor.
- `packages/cli/src/consent.ts`: for each repository and vendor the digests of what runs, with those of the scripts of the repository a command
  names. New and changed parts are named; the old date counts as no answer.
- New in the adapter contract: `otherRuns`, what a vendor runs besides hooks and MCP servers. Only Claude Code has some: Codex ignores
  `notify` in the config of a project, and Copilot CLI takes no such key from a repository.
- Decisions: the script is part of the digest, else it could be replaced unseen. Values of variables are in the digest too, since `NODE_OPTIONS`
  can load code; the file holds only the digest. An answer in a trial is for that session only.
- Checked with the stand-in of the CLI in `launch.test.ts` and `trial.test.ts`.
- Left: what a script loads itself, and package scripts (`npm run x`).
