# What real runs showed

Every number here comes from a real agent in a Docker sandbox, run with `dz run` or `dz prove`. Each part says which model it was, how many runs
there were and what they do not show. None of it is a ranking.

- [Sixteen popular skills](#sixteen-popular-skills): does the agent call them by itself, and do three of them help?
- [One skill, two answers](#one-skill-two-answers): a model says that it helps, tests of the code show no difference.
- [Six skills on one repository](#six-skills-on-one-repository): the first test, with what a description changes.

How to do the same with your own skill is in [Testing a harness](TESTING.md).

## Sixteen popular skills

On 2026-12-28 we took sixteen popular skills, picked by their installs on [skills.sh](https://skills.sh), and three open-source
projects, and asked: does Claude Code call the skill by itself? Each got four ordinary requests that fit it and two that do not,
three times each. No request names the skill.

| Skill                                                                     | From                                                                                  | Called when it should be |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -----------------------: |
| `web-design-guidelines`                                                   | [Vercel](https://github.com/vercel-labs/agent-skills)                                 |                 12 of 12 |
| `supabase-postgres-best-practices`                                        | [Supabase](https://github.com/supabase/agent-skills)                                  |                 12 of 12 |
| `brainstorming`, `systematic-debugging`, `verification-before-completion` | [superpowers](https://github.com/obra/superpowers), with the start text of the plugin |            12 of 12 each |
| `caveman-commit`                                                          | [caveman](https://github.com/juliusbrussee/caveman)                                   |                 11 of 12 |
| `domain-modeling`                                                         | [Matt Pocock](https://github.com/mattpocock/skills)                                   |                 10 of 12 |
| `code-simplification`                                                     | [Addy Osmani](https://github.com/addyosmani/agent-skills)                             |                 10 of 12 |
| `emil-design-eng`                                                         | [Emil Kowalski](https://github.com/emilkowalski/skills)                               |                 10 of 12 |
| `tdd`                                                                     | Matt Pocock                                                                           |                  9 of 12 |
| `code-review-and-quality`                                                 | Addy Osmani                                                                           |                  9 of 12 |
| `frontend-design`                                                         | [Anthropic](https://github.com/anthropics/skills)                                     |                  6 of 12 |
| `codebase-design`                                                         | Matt Pocock                                                                           |                  5 of 12 |
| `vercel-react-best-practices`                                             | Vercel                                                                                |                  2 of 12 |
| `diagnosing-bugs`                                                         | Matt Pocock                                                                           |                  0 of 12 |
| `security-audit`                                                          | [Cloudflare](https://github.com/cloudflare/security-audit-skill)                      |                  0 of 12 |

- **Most are called, and none was called in vain:** 132 of 192 runs that should call the skill did, and 0 of 96 others.
- **`tdd` was called when asked for test-first work:** in 9 of 9 runs of the three requests that say so, and in 0 of 3 of the one that only asks for tests.
- **A skill can depend on its plugin.** `systematic-debugging` was called in 12 of 12 runs with the text that its plugin adds at the start of a
  session, and in 0 of 12 without it, on the same tasks. `brainstorming` was called in 12 of 12 either way.

Three that are called got the full test, on the four requests that fit them, 40 runs each:

| Skill                              | Score with it | Without it | Answer            |
| ---------------------------------- | ------------: | ---------: | ----------------- |
| `emil-design-eng`                  |          0.95 |       0.30 | helps             |
| `web-design-guidelines`            |          0.80 |       0.55 | helps in one case |
| `supabase-postgres-best-practices` |          1.00 |       0.95 | no difference     |

- **`emil-design-eng`** has the model respect `prefers-reduced-motion` and name what it animates, which it otherwise forgets.
- **`web-design-guidelines`** won by its format: a file and a line for each finding. Whether it finds more, the test does not show.
- **`supabase-postgres-best-practices`** teaches what the model already did on these tasks: indexes, row level security, `SKIP LOCKED`.

This is not a ranking. It is one model, one project for each skill and twelve runs, and the tasks and what counts as good were written by a model
that had read the skill. The [log](progress/2026-12-28-sixteen-skills.md) has the details, and
[skill-call-test](https://github.com/naruhin/skill-call-test) has the tasks, the scripts and every run, to check or to repeat.

<sub>Claude Code 2.1.358 with claude-sonnet-5-6, graded by claude-opus-5-5. All 434 runs cost about $44.</sub>

## One skill, two answers

The same skill, `test-driven-development` from [superpowers](https://github.com/obra/superpowers), on the same four tasks. 40 runs for each row, half
of them with the skill:

| Who decided              | Question                                    | With the skill | Without it | Answer                        |
| ------------------------ | ------------------------------------------- | -------------: | ---------: | ----------------------------- |
| A model, 2026-12-25      | Does it work, and did the agent add a test? |       20 of 20 |    5 of 20 | helps, p < 0.001              |
| Hidden tests, 2026-12-28 | Is the code right?                          |       18 of 20 |   20 of 20 | no difference shown, p = 0.45 |

<img src="assets/screens/prove-card.svg" alt="The card of dz prove for the skill test-driven-development: helps, mean score 1.00 with it and 0.25 without it, 40 runs, $6.80" width="640">

**The card is only as good as the question.** Both answers are true. The model asked for working code with a test, and the skill makes the agent write
one. That the code itself is more often right, these runs do not show. Two failures of 20 are too few to say that the skill does harm.

What this does not show: four small tasks show only a large difference, from about 0.5 on the scale from 0 to 1. The skill may help with harder tasks, and
tests have a use of their own that was not measured.

The [log](progress/2026-12-28-script-measurement.md) has every task, and
[skill-call-test](https://github.com/naruhin/skill-call-test/tree/main/hidden-tests) has the hidden tests and all 80 runs. Where you can,
let [your tests decide](TESTING.md#check-the-result-with-code).

<sub>claude-sonnet-5-5 both times, Claude Code 2.1.288 and 2.1.358, with the start text of the plugin. The judge was claude-opus-5-5. $6.80 and $4.08.</sub>

## Six skills on one repository

On 2026-12-25 we took six public skills, put each into a copy of [http-server](https://github.com/http-party/http-server) and gave Claude Code
ordinary tasks, such as "add a `--nosniff` option". None of the tasks names the skill. Two skills got the full test:

| Skill                                                                                                                     | Called when it should be | Score with it | Without it | Answer            |
| ------------------------------------------------------------------------------------------------------------------------- | -----------------------: | ------------: | ---------: | ----------------- |
| [`test-driven-development`](https://github.com/obra/superpowers), with the text its plugin adds at the start of a session |                 15 of 15 |          1.00 |       0.25 | helps             |
| [`documentation-and-adrs`](https://github.com/addyosmani/agent-skills), with a description we rewrote                     |                 20 of 20 |          0.87 |       0.67 | helps in one case |

Before that, each skill ran once per task as it is. That is too little for an answer, but it shows whether the skill is called:

| Skill, on its own                                                                 | Called when it should be | The same tasks without the skill |
| --------------------------------------------------------------------------------- | -----------------------: | -------------------------------- |
| `test-driven-development`                                                         |                   0 of 4 | no tests written, as with it     |
| [`security-and-hardening`](https://github.com/addyosmani/agent-skills)            |                   0 of 4 | 2 of 4 passed                    |
| [`observability-and-instrumentation`](https://github.com/addyosmani/agent-skills) |                   1 of 4 | 1 of 4 passed                    |
| `documentation-and-adrs`, its own description                                     |                   1 of 4 | 2 of 4 passed                    |
| [`humanizer`](https://github.com/blader/humanizer)                                |                   2 of 4 | all passed                       |
| [`writing-plans`](https://github.com/obra/superpowers)                            |                   3 of 4 | all passed                       |

- **A skill that is not called cannot help.** Four of the six were called in at most one task of four. On its own, `test-driven-development` was never
  called; with the start text of its plugin it always was, and all 15 features came with a test, against none of 15 without the
  skill.
- **The description decides.** `documentation-and-adrs` was called in 0 of 15 runs with its own description and in 15 of 15 with
  another one, with the same text of the skill. What works also depends on the model, so we
  [proposed](https://github.com/addyosmani/agent-skills/pull/934) a milder change to its author, with the numbers.
- **What you count decides.** `test-driven-development` helps here because the judge asked for a test. When hidden tests checked the code instead,
  there was [no difference](progress/2026-12-28-script-measurement.md).
- **Some things the model does anyway.** The plans and the rewritten texts passed without the skill too.
- **Help has a price.** A feature with a test cost $0.18 instead of $0.12.

What this does not show: it is one repository and one model, the tasks were mostly written by a model and graded by a model, and
the second "helps" rests on one task of six, which we wrote ourselves. Your code and your skills will give other answers, which is the
point of running it yourself. Every run, its cost and what went wrong is in the log:
[the first skill](progress/2026-12-25-first-real-skill.md), [its description](progress/2026-12-25-skill-description.md),
[five more](progress/2026-12-26-five-skills.md).

<sub>Claude Code 2.1.288 with claude-sonnet-5-5, graded by claude-opus-5-5, on 2026-12-25. The two full tests took 100 runs and $14.80.</sub>
