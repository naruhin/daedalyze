# Five more public skills, and what they need to be called

Setup as before: a copy of `http-party/http-server`, claude-sonnet-5-5, Claude Code 2.1.288, judge claude-opus-5-5. Six cases per
skill, written by claude-opus-5-5 and read before use, four of them where the skill should be used. One run per case and side:
enough to see whether a skill is called, not enough for a verdict.

| Skill                                                | used   | tasks passed with it | without it |  cost |
| ---------------------------------------------------- | ------ | -------------------: | ---------: | ----: |
| `test-driven-development` (`obra/superpowers`)       | 0 of 4 |               0 of 4 |     0 of 4 | $1.68 |
| `writing-plans` (`obra/superpowers`)                 | 3 of 4 |               4 of 4 |     4 of 4 | $2.08 |
| `security-and-hardening` (`addyosmani/agent-skills`) | 0 of 4 |               3 of 4 |     2 of 4 | $2.10 |
| `observability-and-instrumentation` (same)           | 1 of 4 |               1 of 4 |     1 of 4 | $1.55 |
| `humanizer` (`blader/humanizer`)                     | 2 of 4 |               4 of 4 |     4 of 4 | $0.75 |

- `test-driven-development` was the one with something to show: nobody wrote a test without it. But it is made for its plugin, which
  adds the text of `using-superpowers` at the start of every session. With that text as `CLAUDE.md`, on both sides, it was used in 4
  of 4.
- That pilot failed for a reason of ours: `npm install` hung in the sandbox and 10 turns were too few. Both are fixed
  ([entry](2026-12-25-sandbox-npm-offline.md)). The tests the agent wrote were read by the judge, never run: their packages cannot be
  installed there.
- Full test after the fix, 4 of the 6 cases, 40 runs, $6.80: **helps**, 1.00 with it and 0.25 without it, p < 0.001. Used in 15 of 15
  and in 0 of 5. All three features have a test in every run with it and in none without it. A feature cost $0.18 instead of
  $0.12 and took 36 s instead of 27 s. The two cases left out were one of each kind, to stay within the budget.
- The criterion asks for a test, which the request does not mention. That is what the skill is for, but it is also why the
  difference is so large: it shows that the skill does its job, not that the code got better.

## The description of `documentation-and-adrs`, for its author

[Pull request 934](https://github.com/addyosmani/agent-skills/pull/934) in `addyosmani/agent-skills` changes one clause of the
description. The author wants no orders such as "load this skill before answering" in a description, so the wording measured on
2026-12-25 could not be offered as it is.

| Wording                                         | claude-opus-5-5, new flag | claude-sonnet-5-5, flag, default, endpoint, variable |
| ----------------------------------------------- | ------------------------: | ---------------------------------------------------: |
| the author's                                    |                    0 of 5 |                      0 of 10 (flag and default only) |
| one clause names the change (offered)           |                    5 of 5 |                                              0 of 20 |
| the same clause first, in a sentence of its own |                         - |                               0 of 9 (three of them) |
| our wording without the order                   |                         - |            3 of 9 (three of them; only for the flag) |
| our wording with "Load it before you start"     |                         - |                                             20 of 20 |

- Measured on Opus with `claude plugin eval` of that repository in a container, with a quiet case that stayed at 0 of 5. The pull
  request says that the clause does nothing on Sonnet.
- So a description that works for one model may do nothing for another: check it with the model you use.
- Cost of everything in this entry: about $27, with the runs that were stopped.
