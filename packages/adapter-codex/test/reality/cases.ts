/**
 * Small repositories that show how Codex builds its context. What the real
 * Codex put into the prompt is in `recorded.json`, written by
 * `scripts/codex-context.ts`; `reality.test.ts` compares the adapter with it.
 *
 * Marks in the texts: `I-…` in instructions, `s-…` names of skills, `a-…` of agents.
 */
export interface Case {
  name: string;
  files: Record<string, string>;
  launch?: string;
}

const skill = (name: string): string =>
  `---\nname: ${name}\ndescription: About ${name}\n---\nBody\n`;
const agent = (name: string, about = name): string =>
  `name = "${name}"\ndescription = "About ${about}"\ndeveloper_instructions = "Work"\n`;
const long = (name: string): string => `I-${name}\n${"x".repeat(60)}\nI-${name}-end\n`;
const skills = (paths: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(paths).map(([dir, name]) => [`${dir}/SKILL.md`, skill(name)]));
const CONFIG = ".codex/config.toml";

export const CASES: readonly Case[] = [
  {
    name: "instructions from the root to the launch directory",
    launch: "web/app",
    files: {
      "AGENTS.md": "I-root",
      "web/AGENTS.md": "I-shadowed",
      "web/AGENTS.override.md": "I-override",
      "web/app/AGENTS.md": "I-app",
      "web/app/deep/AGENTS.md": "I-below",
      "other/AGENTS.md": "I-aside",
    },
  },
  {
    name: "an empty override leaves the directory without instructions",
    files: { "AGENTS.md": "I-root", "AGENTS.override.md": "" },
  },
  {
    name: "a blank override does the same",
    files: { "AGENTS.md": "I-root", "AGENTS.override.md": "  \n" },
  },
  {
    name: "an empty AGENTS.md is not replaced by a fallback",
    files: {
      "AGENTS.md": "",
      "ALT.md": "I-alt",
      [CONFIG]: 'project_doc_fallback_filenames = ["ALT.md"]\n',
    },
  },
  {
    name: "fallback names stand in where there is no AGENTS.md",
    launch: "web",
    files: {
      "ALT.md": "I-alt",
      "OTHER.md": "I-other",
      "web/AGENTS.md": "I-web",
      "web/ALT.md": "I-webalt",
      [CONFIG]: 'project_doc_fallback_filenames = ["OTHER.md", "ALT.md"]\n',
    },
  },
  {
    name: "the budget cuts the file that crosses it",
    launch: "web",
    files: {
      "AGENTS.md": long("root"),
      "web/AGENTS.md": long("web"),
      [CONFIG]: "project_doc_max_bytes = 100\n",
    },
  },
  {
    name: "the closest config sets the budget",
    launch: "web",
    files: {
      "AGENTS.md": long("root"),
      "web/AGENTS.md": long("web"),
      [CONFIG]: "project_doc_max_bytes = 5000\n",
      "web/.codex/config.toml": "project_doc_max_bytes = 40\n",
    },
  },
  {
    name: "a budget of nothing",
    files: { "AGENTS.md": "I-root", [CONFIG]: "project_doc_max_bytes = 0\n" },
  },
  {
    name: "skills from the root to the launch directory, of two places",
    launch: "web",
    files: skills({
      ".agents/skills/s-root": "s-root",
      ".codex/skills/s-codex": "s-codex",
      "web/.agents/skills/s-web": "s-web",
      "web/.codex/skills/s-webcodex": "s-webcodex",
      "web/deep/.agents/skills/s-below": "s-below",
      "other/.agents/skills/s-aside": "s-aside",
    }),
  },
  {
    name: "skills in nested directories, six deep, not in hidden ones",
    files: skills({
      ".agents/skills": "s-bare",
      ".agents/skills/s-top": "s-top",
      ".agents/skills/s-top/more/s-child": "s-child",
      ".agents/skills/dist/s-dist": "s-dist",
      ".agents/skills/.hidden": "s-hidden",
      ".agents/skills/1/2/3/4/5/6": "s-six",
      ".agents/skills/1/2/3/4/5/6/7": "s-seven",
    }),
  },
  {
    name: "skills of one name",
    files: skills({ ".agents/skills/s-x": "s-x", ".codex/skills/s-x": "s-x" }),
  },
  {
    name: "skills with gaps in their metadata",
    files: {
      ".agents/skills/s-nodescription/SKILL.md": "---\nname: s-nodescription\n---\n",
      ".agents/skills/s-nofrontmatter/SKILL.md": "Text",
      ".agents/skills/s-dirname/SKILL.md": "---\ndescription: About\n---\n",
      ".agents/skills/s-colon/SKILL.md": "---\nname: s-colon\ndescription: Use it: often\n---\n",
      ".agents/skills/long/SKILL.md": skill(`s-${"n".repeat(70)}`),
      ".agents/skills/s-lower/skill.md": skill("s-lower"),
      ".agents/skills/s-wordy/SKILL.md": `---\nname: s-wordy\ndescription: ${"w".repeat(1500)}\n---\n`,
    },
  },
  {
    name: "a skill for the user only",
    files: {
      ...skills({ ".agents/skills/s-off": "s-off", ".agents/skills/s-on": "s-on" }),
      ".agents/skills/s-off/agents/openai.yaml": "policy:\n  allow_implicit_invocation: false\n",
    },
  },
  {
    name: "a project cannot switch a skill off",
    files: {
      ...skills({ ".agents/skills/s-one": "s-one" }),
      [CONFIG]: '[[skills.config]]\nname = "s-one"\nenabled = false\n',
    },
  },
  {
    name: "no list of skills",
    files: {
      ...skills({ ".agents/skills/s-one": "s-one" }),
      [CONFIG]: "[skills]\ninclude_instructions = false\n",
    },
  },
  {
    name: "a list of skills with descriptions",
    files: {
      ...skills({ ".agents/skills/s-one": "s-one" }),
      [CONFIG]: "[features]\nomit_skill_descriptions = false\n",
    },
  },
  {
    name: "agents, also in nested directories",
    files: {
      ".codex/agents/one.toml": agent("a-one"),
      ".codex/agents/team/two.toml": agent("a-two"),
    },
  },
  {
    name: "agents of one name: the first file counts",
    files: {
      ".codex/agents/b.toml": agent("a-same", "a-second"),
      ".codex/agents/a.toml": agent("a-same", "a-first"),
    },
  },
  {
    name: "agents with gaps",
    files: {
      ".codex/agents/a-nodescription.toml":
        'name = "a-nodescription"\ndeveloper_instructions = "x"\n',
      ".codex/agents/a-notext.toml": 'name = "a-notext"\ndescription = "About a-notext"\n',
      ".codex/agents/a-noname.toml":
        'description = "About a-noname"\ndeveloper_instructions = "x"\n',
    },
  },
];

/** Marks of instructions in a text. */
export const instructionMarks = (text: string): string[] =>
  [...text.matchAll(/\bI-[a-z]+(?:-end)?\b/g)].map((m) => m[0]);
