# M3, step 3: conditional loading and moving to a skill

- `packages/server/src/rewrites.ts` finds what need not be in context at every start; `optimizePlan` lists it as
  optional proposals, `limit-to-paths` and `move-to-skill`. The conditions are in SPEC, "Optimize".
- `selectProposals` cuts several sections of one file together, and refuses a choice that would lose the last copy of a
  rule at session start.
- `dz optimize` shows them apart, applies them only with `--only`, and takes `--describe` for a new skill.
- Checked: the promised saving is the difference of the budgets after writing, for both kinds; a file shared by both
  vendors gives a skill for each; sections with rules, imports or relative links stay.
- Decision: a section with a standing rule is not moved, however long, unless its rules are about files that hardly any
  session touched.
- Limit: the thresholds (100 tokens, a quarter and half of the sessions) are chosen, not measured.
- Left: `--verify` (step 4).
