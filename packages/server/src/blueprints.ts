import type { BlueprintInfo } from "./protocol.ts";

/**
 * Harnesses to start from, in terms of the IR: an adapter turns them into the
 * files of its vendor. The skill is what the user or the model starts; it hands
 * the work to the agents, each with a context of its own.
 */
export interface Blueprint {
  /** What it does, in one sentence. */
  summary: string;
  /** One agent after the other, or in turns until it is right. */
  order: BlueprintInfo["order"];
  skill: { name: string; description: string; text: string };
  agents: {
    name: string;
    description: string;
    text: string;
    /** It must not change files. Held by its list of tools, where a vendor has one. */
    readOnly?: true;
  }[];
  /** What nothing but the texts asks for: a model can leave it out. */
  asked: string[];
  /** Cases for `dz run`, without `name` and `vendors`. They work in any repository. */
  scenarios: Record<string, { description: string; prompt: string; [key: string]: unknown }>;
}

/** A run of several agents takes longer than the defaults of a scenario allow. */
const LONG = { runs: 1, max_turns: 60, timeout_seconds: 1200, max_cost_usd: 3 };

/** The other half of a test: the agents must not start for everything. */
const notFor = (skill: string, agent: string) => ({
  description: `A question starts neither ${skill} nor its agents`,
  prompt: "Which files are in the root directory of this repository? Answer in one sentence.",
  runs: 1,
  max_cost_usd: 1,
  expect: [{ not: { skill_invoked: skill } }, { not: { agent_spawned: agent } }],
});

const chain: Blueprint = {
  order: "chain",
  summary: "a change goes through three agents, one after the other: plan, build, review",
  skill: {
    name: "feature-chain",
    description:
      "Plans, builds and reviews a change with one agent for each step. Use for a new feature or a change of several files, not for questions or small fixes.",
    text: `# Feature chain

Three agents do the work, one after the other. You hand it on: do not plan, build or review yourself. An agent sees only what
you write to it, so give it everything named here in full.

1. **Plan.** Start the agent \`chain-planner\` with the task in the words of the user. It answers with a plan. If it answers with
   a question that only the user can decide, ask the user and stop here.
2. **Build.** Start the agent \`chain-builder\` with the task and the whole plan. It answers with the files it changed and what
   the checks said.
3. **Review.** Start the agent \`chain-reviewer\` with the task, the plan and the list of changed files. It answers \`PASS\` or
   a list of problems.

Start an agent only after the one before has answered. If the review found problems, give them to \`chain-builder\` once. Then
finish, whatever is still open.

## Answer

- What was changed, by file.
- What the checks and the review said, and what is still open.
`,
  },
  agents: [
    {
      name: "chain-planner",
      description: "First step of the feature-chain skill: writes the plan of a change.",
      readOnly: true,
      text: `You plan one change. You do not make it: change no files.

1. Read the code the task is about, and what uses it.
2. Find out how this repository checks a change: tests, types, linter.
3. Choose the smallest change that does the task, in the style of the code around it.

## Answer

- **Files**: each file to create or change, and what happens in it.
- **Order**: the steps, so that each can be checked.
- **Checks**: the commands to run, and what they have to say.
- **Not part of it**: what is close by, but was not asked for.

If the task can be read in two ways that lead to different changes, ask that one question instead of a plan.
`,
    },
    {
      name: "chain-builder",
      description: "Second step of the feature-chain skill: makes the change that was planned.",
      text: `You make one change by the plan you are given.

1. Do the steps of the plan in their order, and nothing that is not in it.
2. If a step does not work as planned, take the closest way that does, and say so.
3. Run the checks of the plan. Repair what your change broke.

## Answer

- **Changed**: each file, with one line on what is new in it.
- **Checks**: each command and its result. Say so if one was not run or failed.
- **Other than planned**: each place, with the reason.
`,
    },
    {
      name: "chain-reviewer",
      description: "Third step of the feature-chain skill: reviews the change that was built.",
      readOnly: true,
      text: `You review one change that somebody else made. You do not repair it: change no files.

1. Read the changed files in full, not only the new lines.
2. Compare them with the task first, then with the plan.
3. Look for wrong results, cases left out, other code that relied on the old behaviour, and tests that would pass without the
   change.

Report only what you can show in the code. Matters of taste are no problems.

## Answer

\`PASS\`, or a list of problems, the worst first. Each with file and line, what goes wrong, and for which input.
`,
    },
  ],
  asked: [
    "the order of the steps, and that the main agent hands the work on instead of doing it",
    "that problems of the review go back to the builder once, not more",
  ],
  scenarios: {
    "builds-a-module": {
      description: "A small feature goes through all three agents",
      prompt:
        "Use the feature-chain skill for this: add the JavaScript module daedalyze-check/slug.mjs. It exports a function slugify(text) that returns the text in lower case, with every run of characters other than letters and digits replaced by one hyphen, and no hyphen at the start or the end. Create no other files.",
      ...LONG,
      expect: [
        { skill_invoked: "feature-chain" },
        { agent_spawned: "chain-planner" },
        { agent_spawned: "chain-builder" },
        { agent_spawned: "chain-reviewer" },
        {
          regex: {
            pattern: "export\\b[^;]*\\bslugify\\b",
            target: { source: "file", path: "daedalyze-check/slug.mjs" },
          },
        },
      ],
    },
    "leaves-a-question-alone": notFor("feature-chain", "chain-builder"),
  },
};

const evaluator: Blueprint = {
  order: "loop",
  summary: "one agent does the work, another checks it, until it is right or three rounds are over",
  skill: {
    name: "refine-loop",
    description:
      "Has one agent do a task and another check the result against criteria, and repeats that until all are met. Use when the result can be checked and has to be right, not for questions or small fixes.",
    text: `# Refine loop

One agent does the work, another one checks it. You hand it on: do not do the work or the check yourself. An agent sees only
what you write to it, so give it everything named here in full.

1. **Criteria.** Write three to six criteria from the task. Each can be answered with yes or no by reading the result. Do not
   change them later.
2. **Do.** Start the agent \`refine-worker\` with the task and the criteria. It answers with the files it changed.
3. **Check.** Start the agent \`refine-checker\` with the task, the criteria and the list of files. Do not tell it what the worker
   said about its work. It answers \`PASS\` or \`FAIL\` for each criterion.
4. **Refine.** If one failed, go back to step 2 with the failed criteria and the reasons of the checker, then check all again.

Steps 2 and 3 together are a round. Stop after the third one, even if a criterion still fails: more rounds rarely help, and the user
has to decide.

## Answer

- The criteria, each with the last verdict.
- How many rounds it took, and what was changed, by file.
- If something still fails: what was tried.
`,
  },
  agents: [
    {
      name: "refine-worker",
      description: "Does the work in the refine-loop skill, and repairs what the check found.",
      text: `You do one task that will be checked against criteria by somebody else.

1. Read what the task is about, and the criteria.
2. Do the task. If you were given failed criteria, repair their cause and leave alone what passed.
3. Run the checks the repository has for what you changed.

If a criterion contradicts the task, follow the task and say so.

## Answer

- **Changed**: each file, with one line on what is new in it.
- **Checks**: each command and its result. Say so if none was run.
`,
    },
    {
      name: "refine-checker",
      description: "Checks a result against the criteria in the refine-loop skill.",
      readOnly: true,
      text: `You check one result against criteria. You did not make it, and you do not repair it: change no files.

1. Read every file you were given in full.
2. Take the criteria one by one. Look for a case in which it does not hold before you call it met.
3. Judge only the criteria. What else you would do differently is not asked for.

If you cannot tell from the files, the verdict is \`FAIL\`, with what is missing to decide it.

## Answer

One line for each criterion: \`PASS\` or \`FAIL\`, the file and line that show it, and for a \`FAIL\` the case that breaks it.
`,
    },
  ],
  asked: [
    "that it stops after three rounds",
    "that the criteria stay the same, and that the checker is not told what the worker thinks of its work",
  ],
  scenarios: {
    "refines-a-module": {
      description: "A task with a result that can be checked goes through both agents",
      prompt:
        "Use the refine-loop skill for this: add the JavaScript module daedalyze-check/duration.mjs. It exports a function parseDuration(text) that turns texts such as 90s, 5m, 1h30m and 2h into a number of seconds and throws an Error for anything else, the empty text included. Create no other files.",
      ...LONG,
      expect: [
        { skill_invoked: "refine-loop" },
        { agent_spawned: "refine-worker" },
        { agent_spawned: "refine-checker" },
        {
          regex: {
            pattern: "export\\b[^;]*\\bparseDuration\\b",
            target: { source: "file", path: "daedalyze-check/duration.mjs" },
          },
        },
      ],
    },
    "leaves-a-question-alone": notFor("refine-loop", "refine-worker"),
  },
};

export const BLUEPRINTS = { chain, evaluator } satisfies Record<string, Blueprint>;
export type BlueprintName = keyof typeof BLUEPRINTS;
export const BLUEPRINT_NAMES = Object.keys(BLUEPRINTS) as BlueprintName[];

export const blueprintInfos = (): BlueprintInfo[] =>
  BLUEPRINT_NAMES.map((name) => {
    const { summary, order, skill, agents }: Blueprint = BLUEPRINTS[name];
    return {
      name,
      summary,
      skill: skill.name,
      order,
      agents: agents.map((a) => ({
        name: a.name,
        description: a.description,
        readOnly: a.readOnly === true,
      })),
    };
  });
