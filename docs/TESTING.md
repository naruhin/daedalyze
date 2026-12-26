# Testing a harness

Scenarios live in `.daedalyze/scenarios/<dataset>/*.yaml` of the analysed repository. Field and
grader names follow the native evals of Claude Code plugins, so cases convert both ways; unlike
those, the whole project harness is under test, not one plugin.

```yaml
prompt: Review the changes in src/billing and say whether they can be merged.
fixture: fixtures/billing-change # laid over the copy of the repository
vendors: [claude-code, codex] # default: every vendor of the repository
runs: 3
max_turns: 20
timeout_seconds: 300
max_cost_usd: 1.00
allowed_tools: [Read, Grep, Glob, "Bash(npm test *)"]
expect:
  - agent_spawned: code-reviewer
  - skill_invoked: security-checklist
  - tool_order: { before: "Bash(npm test *)", after: Edit }
  - not: { skill_invoked: release-notes }
```

Tools have the names of the vendor, in `allowed_tools`, `disallowed_tools` and graders alike: `Bash(npm test *)`
of Claude Code is `shell(npm test)` in the lists of Copilot CLI, and `bash(npm test *)` in a grader. A scenario that
names tools is therefore for one vendor (`vendors`).

Deterministic graders: `tool_used`, `tool_order`, `skill_invoked`, `agent_spawned`, `hook_fired`,
`instruction_loaded`, `regex`, `file_exists`, `budget`, `not`. Each gives pass, fail or unknown;
unknown means the evidence is missing (an imported log has no tool inputs or reply text) and is
left out of the score. The run score is the weighted share of graders passed; a scenario passes
when its mean score reaches `--threshold` (default 1). `regex` and `judge` look at a `target`:
`last_message` (default), `trace`, `files` (paths of created files, no contents), a file
(`{ source: file, path }`), `changed_files` (the contents of every file the run created or
changed) or `result` (the reply together with those files). A run the vendor CLI stopped at its cost limit gets no score and marks the batch partial.

Rule checks live in `.daedalyze/rules/<name>.yaml`: `rule` (a fragment of the rule's text, or its
id), optional `vendors` and `applies` (the check counts only in runs where this passes) and
`check` (any grader). Every run records, for each rule of its vendor, whether it was in the
context and how its checks fared; `daedalyze rules` turns that into a status per rule: holds,
violated, not loaded, unchecked, not applied or untested. A scenario can name a check with
`rule: <name>`.

`run --ablate <component>` runs every planned scenario a second time in a copy of the repository
without that component (a node id, a name, or a fragment of a rule's text), and reports the mean
score with and without it. A rule whose checks also pass without it is reported as redundant.
Each component doubles the cost of the runs, so pick them one at a time. Give such a scenario a grader for the result
(`judge`, `regex`, `file_exists`): graders that only ask whether the component was used, like `skill_invoked`, are left out,
because without it their answer is known beforehand. How often it was used is shown apart; a scenario that asks for nothing
else is "not comparable". The verdict says whether the difference is more than chance: `helps`, `harms`, `no difference shown`,
`not used` or `not enough data`. It takes at least 3 scenarios, and 5 runs of each to say that nothing differs. A small effect
needs more runs than that.

`prove <component>` does all of this for one component. It takes the scenarios that name it and have a grader for the
result; with fewer than three, a model writes the missing cases for a skill, agent or rule once you agree. It shows the cases and
the cost, asks, runs 6 cases 5 times with the component and 5 times without it (`--cases`, `--runs`), and explains the
verdict. Written cases do not enter the dataset: the command prints the `dataset accept` that keeps them. `--card result.svg` and `--format markdown` give the result in a
form to share, without prompts, replies or file paths, and with the command that repeats the test.

`run --base <ref>` answers whether a change made the agent better or worse. It runs every planned scenario on the files as they
are now and on a copy where everything changed since the ref is undone, and shows both scores. The code counts too, not
only the harness. The scenarios, their fixtures and the mocks are the present ones on both sides. Files that git ignores,
submodules and contents held by git LFS stay as they are now. It starts only with:

- a limit, `--max-cost`, since every scenario runs twice;
- a fixed model, with `--model` or as `model` in each scenario. A name like `sonnet`, which stands for a new model now and then,
  is refused;
- your yes to the plan. With `--yes` it refuses Codex and Copilot CLI, which report no cost, so that no limit could stop them.

A lower score in a few runs can be chance; the verdict under the table says so. For pull requests the
[GitHub Action](../action/README.md#scenarios-on-a-label) does this on a label.

`run --model <id> --model <id>` answers whether the harness works with another model as well. Every scenario runs on every model,
with the same harness, fixtures and judge; the first model is the one the others are measured by.

- The plan says how many times the runs and the cost grow, before you confirm. The cost comes from past runs of these scenarios
  on each model; without them it goes by the number of runs.
- `--model` wins over the `model` of a scenario, and the plan names the scenarios where it does. A model belongs to one vendor, so
  in a repository with several `--vendor` is needed. An agent whose file names a model may keep it; the plan names these too.
- The result has, for each model, the score, and the cost, tokens and time of an average run. Then come the scenarios that got
  worse, the rules that were followed less often, and whether the difference is more than chance.
- A rule counts only with a check in `.daedalyze/rules/` that applied on both models. The output says of how many rules nothing is
  known; `rules suggest` proposes checks.
- A scenario below `--threshold` on any of the models gives the exit code 1.

`coverage --source runs` reads the newest batch of baseline runs per scenario and vendor. A
component is expected when a grader names it (`skill_invoked`, `agent_spawned`, `hook_fired`,
`instruction_loaded`, `tool_used` of an MCP server's tool); the report says, for each, whether it
fired in those runs, lists the components no scenario expects (a gap in the dataset, not in the
harness) and compares the vendors' scores. A scenario that the newest batch did not get to, because of its limit or a stop,
keeps the result of the batch before. The **Tests** and **Rules** screens of the UI show the same data.

**Runs from the Tests screen.** Choose scenarios there, or none for all of them, and press **Run**. The dialog shows the runs, the
estimate from past runs and the cost limit, $1.00 unless you change it; nothing starts before you press **Start**. Then the screen shows
each scenario with its score and cost so far, and **Stop** ends the containers.

- Results are stored as each run ends, the same as with `dz run`. A run that was cut off has no score.
- The runs belong to the server. You can reload or close the page and find them again, but they end with `dz ui`, or when the IDE closes.
- One batch runs at a time for a repository, also with several windows. `dz run` in a terminal is not held back by it.
- The key comes from the environment of the server, never from the page. When it is missing the dialog names the variable: set it
  in the terminal before `dz ui`, or for your user account before the IDE starts.
- `--model`, `--ablate`, `--base` and `--parallel` are for the terminal only.

```yaml
# .daedalyze/rules/tests-before-commit.yaml
rule: run npm test before every commit
applies: { tool_used: "Bash(git commit *)" }
check: { tool_order: { before: "Bash(npm test *)", after: "Bash(git commit *)" } }
```

`judge` (`llm`) asks a pinned model (`claude-opus-5-5`) whether the reply, a file or the list of
created files meets a PASS/FAIL criterion: two votes, a third when they disagree, the majority
decides. Texts over 8000 characters are not judged (24,000 with `result`, where edited files are shown as diffs). The judge runs the `claude` CLI on your
machine with your own login, in an empty directory with tools off; its cost counts toward the
limits. `--no-judge` leaves these graders unknown.

`rules suggest` asks the same model for a check per rule without one: it sends the text of the rules
and writes proposals for `rules accept`. `dataset generate` asks it, one call per skill, agent or rule of the project layer,
for cases that should and should not use it, each with a criterion for the result. It sends names and descriptions of
skills and agents, the text of the skills, agents and rules asked for and up to 200 file paths (no contents; `--no-paths`),
shows that before it starts, and writes proposals for `dataset accept`.

`daedalyze run`:

- Copies the working tree (with uncommitted changes, without `.git` and `node_modules`) for every
  run; the original is never touched.
- Shows the plan and a cost estimate from past runs, and starts only after `y` or `--yes`.
  `--max-cost` (per batch) and `max_cost_usd` (per scenario) stop new runs once reached.
- Shows the cost the vendor CLI reports, by the price list of that CLI. The sandbox has a pinned version of it (the plan names
  it), and for a model that came out later the cost can be far too high or too low.
- A run that was cut off, by a timeout or by you, tells no cost. The totals then say "at least", and the limits count the run by its
  tokens or by past runs, with care: a batch may stop a little early, not late.
- Starts a run once more when its connection was lost, and says so in the line of the run.
- Starts the vendor CLI in Docker. Each run gets an empty home directory, an internal network
  whose only way out is a proxy that allows HTTPS to the vendor API (npm is told to stay offline, so that an
  install fails at once), and its credentials through
  the environment, never on a command line.
- Replaces every MCP server of the harness with a mock of the same name, or switches it off when
  there is no mock. Mocks are `.daedalyze/mocks/<server>.yaml` (tools and canned responses, picked
  by a regex over the call's arguments) or a scenario's `mocks`; the plan lists both groups.
- Keeps `.daedalyze/` out of the working copy, so the agent cannot read scenarios or mock answers.
- Credentials come from the environment: `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` for
  Claude Code, `CODEX_API_KEY` or `OPENAI_API_KEY` for Codex, `COPILOT_GITHUB_TOKEN` for Copilot CLI (a
  fine-grained token with the account permission "Copilot Requests"; `GH_TOKEN` and `GITHUB_TOKEN` are not
  used). Codex enforces no turn limit and no tool lists and reports no cost, Copilot CLI no turn limit and
  no cost; the plan says so.
- Stores events (sizes and digests), verdicts, cost and time in `runs.sqlite`; never the reply,
  the transcript or tool inputs.
