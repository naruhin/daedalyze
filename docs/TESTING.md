# Testing a harness

## Prove that a component helps

Skills, agents and rules pile up, and nobody dares to delete one. Take it away and see whether the work gets worse:

```sh
dz prove security-checklist --dry-run    # the tasks, the plan and the cost; runs nothing
dz prove security-checklist              # six tasks, five times with the skill and five times without it
```

The tasks are your own scenarios for the skill. If there are too few, a model writes them once you agree. The real vendor
CLI does each task in a Docker sandbox, on a copy of your repository, and your own tests or a second model grade the result. The answer is
one of: helps, helps in one case, harms, no difference, not used, not enough data. `--card result.svg` draws it for your
README, `--format markdown` writes it for a pull request.

What such runs showed for public skills is in [What real runs showed](RESULTS.md).

> [!IMPORTANT]
> `dz run` and `dz prove` need Docker and call a model with your API key or, for Claude Code, the token of your
> subscription, so they cost money or use up its limits. They show the plan first and wait for your confirmation. `dz doctor` tells you beforehand what is missing. With a real model they are checked on
> Claude Code only; for Codex, Copilot CLI and OpenCode they are built, but not tried with one.

### Before you merge a change

`dz prove` asks whether a component is worth keeping. When you have changed one, ask whether the change made the work better or
worse: the same scenarios run on your version and on the one in `main`.

```sh
dz run --base main --model claude-sonnet-5-6 --max-cost 5 --dry-run    # the plan and the cost; runs nothing
dz run --base main --model claude-sonnet-5-6 --max-cost 5
```

A real run: a pull request made a skill for release notes 89 tokens shorter and lost the rules of the format with it.

| Scenario    | On `main` | With the change |
| ----------- | --------: | --------------: |
| First       |      1.00 |            0.25 |
| Second      |      1.00 |            0.33 |
| Third       |      0.95 |            0.25 |
| The control |      1.00 |            1.00 |

40 runs, $0.79, p < 0.001. The files alone said only that the skill is shorter. It is one example, not a benchmark: a test repository, one
model (`claude-sonnet-5-6`), and we took the rules out on purpose. The [GitHub Action](../action/README.md#scenarios-on-a-label) does the same for a pull
request with a label.

### With tasks of your own

A scenario is a task and what a good result is:

```yaml
# .daedalyze/scenarios/slug.yaml
prompt: Add src/slug.js. It exports slug(title), which turns a title into a part of a URL.
runs: 5
max_cost_usd: 1.00
solution: .daedalyze/solutions/slug # shows that the test can pass; the agent never sees it
expect:
  - script: { run: node --test checks/slug.test.js, files: .daedalyze/checks/slug } # a hidden test
  - judge: The reply says what happens to characters that are not Latin letters. # the opinion of a model
  - skill_invoked: test-driven-development
```

```sh
dz dataset check                                    # tries the commands without an agent; costs nothing
dz run --dry-run --ablate test-driven-development   # the plan and a cost estimate; runs nothing
dz run --ablate test-driven-development             # your scenarios with the skill and without it
dz run --model <old> --model <new>                  # does the harness still work with a new model?
```

- **Grade the result, not only the call.** Without a skill its call is always missing, so `skill_invoked` alone makes
  every skill look useful.
- **Let code decide where it can.** A `script` runs your tests, compiler or linter on the result, in a container without network and keys. A project
  with dependencies needs [an image of its own](#dependencies) for that.
- **Few runs are noise.** A small difference after three runs says little; raise `--runs` before you delete something.
- `dz optimize --verify` does the same for a whole plan of removals.

### Which of your rules hold

`dz rules` gives every rule of your instructions a status over the stored runs: holds, violated, not loaded, or never put
to the test. `dz rules suggest` has a model propose a check for each rule without one. You can also grade past sessions
without running anything, and build scenarios from your own prompts: see [Rules, comparisons and coverage](#rules-comparisons-and-coverage).

## Scenario files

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
of Claude Code is `shell(npm test)` in the lists of Copilot CLI, and `bash(npm test *)` in a grader. OpenCode has `shell(npm test *)`,
`edit` for every change of a file and `<server>_<tool>` for MCP; the lists take the names of Claude Code as well. A scenario that
names tools is therefore for one vendor (`vendors`).

Deterministic graders: `tool_used`, `tool_order`, `skill_invoked`, `agent_spawned`, `hook_fired`,
`instruction_loaded`, `regex`, `file_exists`, `budget`, `script`, `not`. Each gives pass, fail or unknown;
unknown means the evidence is missing (an imported log has no tool inputs or reply text) and is
left out of the score. The run score is the weighted share of graders passed; a scenario passes
when its mean score reaches `--threshold` (default 1). `regex` and `judge` look at a `target`:
`last_message` (default), `trace`, `files` (paths of created files, no contents), a file
(`{ source: file, path }`), `changed_files` (the contents of every file the run created or
changed; a link shows only where it leads) or `result` (the reply together with those files). A run the vendor CLI stopped at its cost limit gets no score and marks the batch partial.

## Check the result with code

A `script` grader runs a command on what the agent left: your tests, your compiler, your linter. Exit code 0 passes, any other fails. It calls no
model, and unlike a `judge` it does not take code for working because it looks right.

```yaml
# .daedalyze/scenarios/slug.yaml
prompt: Add src/slug.js. It exports slug(title), which turns a title into a part of a URL.
runs: 5
max_cost_usd: 1.00
solution: .daedalyze/solutions/slug
expect:
  - script:
      run: node --test checks/slug.test.js
      files: .daedalyze/checks/slug
    name: titles become slugs
  - judge: The reply says what happens to characters that are not Latin letters.
```

```js
// .daedalyze/checks/slug/checks/slug.test.js
import assert from "node:assert/strict";
import test from "node:test";
import { slug } from "../src/slug.js";

test("words are joined with hyphens", () => {
  assert.equal(slug("  Hello, World! "), "hello-world");
});
```

The directory of `files` is laid over a copy of the result, so the test lies in `checks/slug.test.js` when the command starts. The agent sees neither the
test nor the scenario nor the solution: nothing of `.daedalyze/` is in its copy. So the prompt has to name what the test calls, here
the file and the function. For a command alone the short form is enough: `- script: node --check src/server.js`.

| Field             | Default           | Meaning                                                                        |
| ----------------- | ----------------- | ------------------------------------------------------------------------------ |
| `run`             | needed            | The command, for `sh`. With several lines, the first one that fails ends it    |
| `files`           | none              | Directory laid over the result, files of the agent with the same name included |
| `cwd`             | `.`               | Where the command starts. If the agent removed the directory, the check fails  |
| `timeout_seconds` | 60                | Up to 600. A command that takes longer fails                                   |
| `image`           | the sandbox image | A Docker image on this machine that has what the command needs                 |

`name` and `weight` stand beside `script`, as with every grader.

### Try the checks first

```sh
dz dataset check    # needs Docker, no key, and costs nothing
```

```text
  slug  titles become slugs  fails before the work, passes on the solution  0.1 s
        # fail 1
        ...
```

`dz run`, `dz prove` and the **Tests** screen do the same before the first run, and start nothing when a check is broken.

- **On the code as it is** a check should fail: the work is not done yet. One that passes gets a warning. It can say that nothing broke, but not
  that a component helps. A `node --test` that finds no test passes too.
- **On `solution`** it has to pass. That is a directory with a finished solution of the task, here with `src/slug.js` in it, laid over the code for
  this trial only. Without one, a typo in the test looks like work that is still to be done, and every run would fail for it. The last lines of the output are shown, so
  look at them.
- **A command that is not there** (exit code 126 or 127) stops the start. For a program that the agent has to write, use
  `test -x bin/tool && bin/tool`.
- **With `--ablate` or `--base`** the other side is tried as well, with a warning if the two differ without any work of the agent.

### Dependencies

The copy has no `node_modules`, and the command has no network. The sandbox image has Node.js and npm. For anything else, build an image and
name it:

```dockerfile
# .daedalyze/checks/Dockerfile
FROM node:22-slim
COPY package.json package-lock.json /
RUN npm ci --prefix /
```

```sh
docker build -t myproject-checks -f .daedalyze/checks/Dockerfile .
```

```yaml
- script:
    run: npx vitest run checks/slug.test.ts
    files: .daedalyze/checks/slug
    image: myproject-checks
```

- The packages are in `/node_modules`, where Node.js finds them from `/work`, the place of the copy. `npx` and the scripts of `package.json` find them too.
- Other languages work the same way: `FROM python:3.13-slim`, `RUN pip install pytest`, and `run: python -m pytest checks/test_slug.py`.
- The image needs `sh`; its entrypoint is not used. Daedalyze never pulls an image: one that is missing stops the start.
- Build it again when the dependencies change.
- **Only the check gets this image.** The agent works in the sandbox image without your dependencies, so it cannot run such tests itself.

### Good to know

- **A command that started always decides.** If the code of the agent hangs, takes all the memory (4 GB) or ends the test with a code of its own, that is a fail. Only
  Docker itself can leave a check unknown; three such in a row stop the batch.
- **Pipes hide failures.** `npm test | tee log` has the exit code of `tee`.
- **`npm test` runs what `package.json` says, and the agent can change that.** Call the test runner itself, and put the tests that count, with their config, into `files`.
- **Each command gets a fresh copy**, so what one writes no other sees. The same command twice in a scenario runs once. Give two commands that start alike a `name`:
  results are added up by it.
- **For `dz prove`** put a `skill_invoked` beside it, or name the scenarios with `--scenario`: it takes those that name the component. The result
  says what decided the cases, commands or a model.
- **What the command writes is not stored.** `dz run --show-output` prints the end of it for the checks that fail.
- A rule check in `.daedalyze/rules/` cannot run a command, and a past session (`dataset grade`) has no files left to run it on.

## Rules, comparisons and coverage

Rule checks live in `.daedalyze/rules/<name>.yaml`: `rule` (a fragment of the rule's text, or its
id), optional `vendors` and `applies` (the check counts only in runs where this passes) and
`check` (any grader but `script`). Every run records, for each rule of its vendor, whether it was in the
context and how its checks fared; `daedalyze rules` turns that into a status per rule: holds,
violated, not loaded, unchecked, not applied or untested. A scenario can name a check with
`rule: <name>`.

`run --ablate <component>` runs every planned scenario a second time in a copy of the repository
without that component (a node id, a name, or a fragment of a rule's text), and reports the mean
score with and without it. A rule whose checks also pass without it is reported as redundant.
Each component doubles the cost of the runs, so pick them one at a time. Give such a scenario a grader for the result
(`script`, `judge`, `regex`, `file_exists`): graders that only ask whether the component was used, like `skill_invoked`, are left out,
because without it their answer is known beforehand. How often it was used is shown apart; a scenario that asks for nothing
else is "not comparable". The verdict says whether the difference is more than chance: `helps`, `harms`, `no difference shown`,
`not used` or `not enough data`. It takes at least 3 scenarios, and 5 runs of each to say that nothing differs. A small effect
needs more runs than that: `dz prove` says in its plan and next to `no difference` how large an effect has to be to show, about 0.4 of the scale from 0 to 1
with its 6 cases of 5 runs.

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
- Scenarios with a `script` grader start with the trial of their commands. The screen shows those that are broken or not shown to pass, with the end of their output.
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
- Keeps `.daedalyze/` out of the working copy, so the agent cannot read scenarios, checks, solutions or mock answers.
- Runs the commands of `script` graders after the agent, each in a container of its own without network and keys, on a copy of the result.
- Credentials come from the environment: `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` for
  Claude Code, `CODEX_API_KEY` or `OPENAI_API_KEY` for Codex, `COPILOT_GITHUB_TOKEN` for Copilot CLI (a
  fine-grained token with the account permission "Copilot Requests"; `GH_TOKEN` and `GITHUB_TOKEN` are not
  used). Codex enforces no turn limit and no tool lists and reports no cost, Copilot CLI no turn limit and
  no cost; the plan says so.
- OpenCode takes the key of the provider its model is from: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`,
  `OPENROUTER_API_KEY` or `OPENCODE_API_KEY`. Name the model with its provider, `--model anthropic/claude-sonnet-5-6`, or in `opencode.json`:
  then only that key and that host are open to the run. Without a model every key you have set goes in. Other providers do not work in
  the sandbox. The version is 2; with `versions: { opencode: 1 }` a run is refused. It enforces no turn limit and cannot stop at a cost by itself,
  and it reports the cost when it knows the price of the model.
- Stores events (sizes and digests), verdicts, cost and time in `runs.sqlite`; never the reply,
  the transcript or tool inputs.
