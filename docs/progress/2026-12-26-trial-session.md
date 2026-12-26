# A trial session (L2)

- `dz launch --patch <file>` and `--without <component>`: a git worktree of the last commit, the harness changed there, then the CLI of the
  vendor. `packages/cli/src/trial.ts`; `dz launch` without these options works as before.
- Decided: the change goes into the repository by `dz edit`, not from the worktree. The worktree is detached and makes no branch. It starts from
  the last commit; what is not committed is named, not copied.
- Decided: worktrees are kept in the user data directory, not in a temporary one, because the work of a session may stay there.
- Checked: with a stand-in for the CLI (the change, the list of changes, commits, what is missing, consent, leaving nothing behind);
  Claude Code 2.1.288 and Codex 0.166 started in a trial with `--version`. Not checked: a real session of work, and `--live` in a trial.
