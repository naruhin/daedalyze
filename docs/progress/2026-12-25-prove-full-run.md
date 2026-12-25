# `dz prove`: the first full run

The skill `db-migration` of the made-up shop (`scripts/terminal-demo.ts`, without its hook and MCP server), 6 cases written by a
model, 5 runs per side, Claude Code 2.1.288 with claude-sonnet-5-5, judge claude-opus-5-5. The skill asks for batches of 1,000
rows and a way back, which a model cannot guess, so a tool that works has to find that it helps.

| Case    | Should use it | With it | Without it |
| ------- | ------------- | ------: | ---------: |
| `neg`   | no            |    1.00 |       1.00 |
| `neg-2` | no            |    0.00 |       0.00 |
| `pos`   | yes           |    0.00 |       0.00 |
| `pos-2` | yes           |    1.00 |       0.00 |
| `pos-3` | yes           |    0.00 |       0.00 |
| `pos-4` | yes           |    0.20 |       0.00 |

- Verdict: helps, 0.37 against 0.17, p = 0.004. It was used in 19 of 19 runs that should use it and in 0 of 10 others. $5.53, about
  7 minutes with 4 runs at once.
- The votes of the judge fit what the agent did, and the reasons name what is missing.
- Nearly all of the difference comes from one case. Three cases failed in every run on both sides and say nothing:
  - `pos`, `neg-2`: the shop is a stub. The agent found no table and no function to change, and asked questions instead.
  - `pos-3`: the criterion wants the old column rebuilt from the new ones. The agent kept the old column, which is no worse.
- One run lost its connection (`EAI_AGAIN` in the sandbox), as one of 12 did in the pilots. It was left out as intended.
- Left: say in the output which cases cannot tell anything because all their runs failed or all passed; milder criteria from
  the model; another try for a run that lost its connection.
