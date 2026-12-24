# M3, step 2: `dz optimize`

- `packages/cli/src/optimize.ts`: the plan as text, JSON and a terminal screen; `--only` and `--skip` pick proposals by
  number, name, `kind:name` or id; `--apply` goes through the preview of `dz edit`, `--confirm <id>` included.
- `selectProposals` counts the total anew for the chosen proposals.
- The title of a duplicate names only copies that stay when the whole plan is applied.
- Checked: on `fixtures/dead-weight` the promised total is the difference of `dz budget` before and after `--apply`;
  a wrong id, or the id of another choice, writes nothing; the screen fits 120, 80 and 50 columns.
- Decision: the exit code is 0 with proposals too; a plan is no check.
- Left: conditional loading and moving to a skill (step 3), `--verify` (step 4).
