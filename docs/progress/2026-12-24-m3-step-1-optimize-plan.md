# M3, step 1: the plan of `dz optimize`

- `packages/server/src/optimize.ts`: `optimizePlan` proposes to remove what is never used and rules that are in
  context twice, with saving, evidence, risk and patch; the rest is listed as undecided with a reason. No command
  shows it yet. The rules are in SPEC, "Optimize".
- `packages/engine/src/fixes.ts`: `removalObstacle` says why a component is not offered for removal.
- The adapter of Claude Code adds `references` edges for `skills` and `mcpServers` of agents and for MCP servers named
  in tools. Without them the released fix offered to remove a skill that an agent preloads. The shape of the IR is the
  same; the golden IR of `basic` has one edge more.
- Checked: on the new fixture `fixtures/dead-weight` the plan names exactly the known dead weight, and its total is
  the difference of the budgets after writing the patch; with 19 sessions and with none nothing unused is proposed;
  of three copies of a rule one stays.
- Decision: what saves nothing at session start is not proposed, it stays a matter of `dz lint`.
- Left: the command with `--apply` (step 2), conditional loading and moving to a skill (step 3), `--verify` (step 4).
