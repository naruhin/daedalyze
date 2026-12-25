/**
 * Small repositories that show what Copilot CLI puts into its context. What the
 * real CLI did is in `recorded.json`, written by `scripts/copilot-context.ts`;
 * `reality.test.ts` compares the adapter with it.
 *
 * Marks in the texts: `I-…` in instructions. Skills and agents are told apart by
 * their descriptions, servers by the tool they offer, hooks by what they log.
 */
export interface Case {
  name: string;
  files: Record<string, string>;
  /** Links in the repository: path to what it points at, relative to its directory. */
  links?: Record<string, string>;
  /** Only the launch directory is trusted, not the repository around it. */
  trustsLaunchOnly?: true;
  /** Files of the home directory. */
  home?: Record<string, string>;
  /** Files of `/etc/github-copilot`. */
  etc?: Record<string, string>;
  /** Plugins the state of Copilot (`config.json`) names as installed. */
  installed?: { name: string; marketplace: string; path: string; enabled?: boolean }[];
  launch?: string;
  /** A file the model opens during the session. */
  view?: string;
  /** An agent the model starts during the session. */
  agent?: string;
}

const lines = (...all: string[]): string => `${all.join("\n")}\n`;
const front = (fields: string[], body: string): string => lines("---", ...fields, "---", body);
const skill = (name: string, about: string, ...more: string[]): string =>
  front([`name: ${name}`, `description: ${about}`, ...more], "Body");
const agent = (about: string, ...more: string[]): string =>
  front([`description: ${about}`, ...more], "I-agent");
/** `fake-mcp.mjs` offers one tool with the name it is given. */
const server = (name: string, tool: string) => ({
  [name]: { command: "node", args: ["{mcp}", tool], tools: ["*"] },
});
const mcp = (...servers: Record<string, unknown>[]): string =>
  JSON.stringify({ mcpServers: Object.assign({}, ...servers) });
const log = (mark: string): string => `echo ${mark} >> "$HOOK_LOG"`;
const hooks = (events: Record<string, unknown[]>, more: Record<string, unknown> = {}): string =>
  JSON.stringify({ version: 1, ...more, hooks: events });

const start = (mark: string, more: Record<string, unknown> = {}): string =>
  hooks({ sessionStart: [{ bash: log(mark) }] }, more);
const json = (value: unknown): string => JSON.stringify(value);
/** A plugin of the older format with one component of every kind, all named after `mark`. */
const plugin = (dir: string, name: string, mark: string): Record<string, string> => ({
  [`${dir}/plugin.json`]: json({ name, version: "1.0.0" }),
  [`${dir}/skills/${mark}/SKILL.md`]: skill(mark, `skill of ${mark}`),
  [`${dir}/agents/${mark}.agent.md`]: agent(`agent of ${mark}`),
  [`${dir}/hooks.json`]: start(mark),
  [`${dir}/.mcp.json`]: mcp(server(mark, mark)),
});
const INSTALLED = ".copilot/installed-plugins";

const FOUR = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".github/copilot-instructions.md"] as const;
const four = (dir: string): Record<string, string> =>
  Object.fromEntries(FOUR.map((f, i) => [`${dir}${f}`, `I-${dir.replaceAll("/", "")}${i}\n`]));

export const CASES: readonly Case[] = [
  {
    name: "instructions of the root and the launch directory and between",
    files: { ...four(""), ...four("a/"), ...four("a/b/"), ...four("a/b/c/"), ...four("z/") },
    launch: "a/b",
  },
  {
    name: "files that are not read",
    files: {
      "AGENTS.md": "I-yes\n",
      "AGENTS.override.md": "I-override\n",
      "CLAUDE.local.md": "I-local\n",
      ".github/AGENTS.md": "I-github\n",
      ".cursorrules": "I-cursor\n",
      ".github/prompts/p.prompt.md": front(["description: p"], "I-prompt"),
      ".vscode/mcp.json": JSON.stringify({ servers: server("v", "vs") }),
    },
  },
  {
    name: ".claude/CLAUDE.md by directory",
    files: {
      "CLAUDE.md": "I-root\n",
      ".claude/CLAUDE.md": "I-dot\n",
      "a/.claude/CLAUDE.md": "I-dot-a\n",
      "a/b/.claude/CLAUDE.md": "I-dot-b\n",
    },
    launch: "a/b",
  },
  {
    name: "copies of one text",
    files: { "AGENTS.md": "I-same\n", "CLAUDE.md": "I-same\n", "a/AGENTS.md": "I-same\n" },
    launch: "a",
  },
  { name: "an empty file", files: { "AGENTS.md": "\n", "CLAUDE.md": "I-claude\n" } },
  {
    name: "instructions below the launch directory",
    files: { ...four("a/"), ...four("a/b/"), "a/.claude/CLAUDE.md": "I-dot\n", "a/b/x.ts": "x\n" },
    view: "a/b/x.ts",
  },
  {
    name: "a file next to the launch directory",
    files: { ...four("a/"), ...four("z/"), "z/x.ts": "x\n" },
    launch: "a",
    view: "z/x.ts",
  },
  {
    name: "scoped instructions",
    files: {
      ".github/instructions/ts.instructions.md": front(['applyTo: "**/*.ts"'], "I-ts"),
      ".github/instructions/src.instructions.md": front(['applyTo: "src/**,lib/**"'], "I-src"),
      ".github/instructions/list.instructions.md": front(["applyTo: [src/**, x]"], "I-list"),
      ".github/instructions/name.instructions.md": front(['applyTo: "*.ts"'], "I-name"),
      ".github/instructions/py.instructions.md": front(['applyTo: "**/*.py"'], "I-py"),
      ".github/instructions/all.instructions.md": front(['applyTo: "**"'], "I-all"),
      ".github/instructions/deep/none.instructions.md": "I-none\n",
      ".github/instructions/cloud.instructions.md": front(["excludeAgent: cloud-agent"], "I-cloud"),
      ".github/instructions/review.instructions.md": front(
        ["excludeAgent: code-review"],
        "I-review",
      ),
      ".github/instructions/plain.md": "I-plain\n",
      "src/x.ts": "x\n",
    },
    view: "src/x.ts",
  },
  {
    name: "rules of .claude",
    files: {
      ".claude/rules/none.md": "I-none\n",
      ".claude/rules/deep/ts.md": front(["paths: [src/**]"], "I-ts"),
      ".claude/rules/apply.md": front(['applyTo: "src/**"'], "I-apply"),
      ".claude/rules/py.md": front(["paths: lib/**"], "I-py"),
      "src/x.ts": "x\n",
    },
    view: "src/x.ts",
  },
  {
    name: "scoped instructions by directory",
    files: {
      ".github/instructions/r.instructions.md": front(['applyTo: "a/**"'], "I-root-scoped"),
      ".github/instructions/rs.instructions.md": front(['applyTo: "src/**"'], "I-root-src"),
      ".github/instructions/n.instructions.md": "I-root-none\n",
      "a/.github/instructions/m.instructions.md": front(['applyTo: "**/*.ts"'], "I-mid-scoped"),
      "a/.github/instructions/n.instructions.md": "I-mid-none\n",
      "a/b/.github/instructions/l.instructions.md": front(['applyTo: "src/**"'], "I-own-scoped"),
      "a/b/.github/instructions/n.instructions.md": "I-own-none\n",
      "a/b/.claude/rules/r.md": front(["paths: src/**"], "I-own-rule"),
      "a/b/src/x.ts": "x\n",
    },
    launch: "a/b",
    view: "a/b/src/x.ts",
  },
  {
    name: "scoped instructions below the launch directory",
    files: {
      "a/.github/instructions/s.instructions.md": front(['applyTo: "src/**"'], "I-own"),
      "a/.github/instructions/r.instructions.md": front(['applyTo: "a/src/**"'], "I-from-root"),
      "a/.github/instructions/n.instructions.md": "I-none\n",
      "a/.claude/rules/r.md": front(["paths: src/**"], "I-rule"),
      "a/.claude/rules/n.md": "I-rule-none\n",
      "a/src/x.ts": "x\n",
    },
    view: "a/src/x.ts",
  },
  {
    name: "scoped instructions next to the launch directory",
    files: {
      "z/.github/instructions/s.instructions.md": front(['applyTo: "z/**"'], "I-scoped"),
      "z/.github/instructions/n.instructions.md": "I-none\n",
      "z/x.ts": "x\n",
      "a/x.ts": "x\n",
    },
    launch: "a",
    view: "z/x.ts",
  },
  {
    name: "scoped instructions between the root and the launch directory",
    files: {
      "a/.github/instructions/s.instructions.md": front(['applyTo: "a/**"'], "I-scoped"),
      "a/.github/instructions/n.instructions.md": "I-none\n",
      "a/x.ts": "x\n",
      "a/b/x.ts": "x\n",
    },
    launch: "a/b",
    view: "a/x.ts",
  },
  {
    name: "patterns",
    files: {
      ".github/instructions/a.instructions.md": front(['applyTo: "./src/**"'], "I-dot"),
      ".github/instructions/b.instructions.md": front(['applyTo: "/src/**"'], "I-slash"),
      ".github/instructions/c.instructions.md": front(['applyTo: "src"'], "I-dir"),
      ".github/instructions/d.instructions.md": front(['applyTo: "src/"'], "I-dir-slash"),
      ".github/instructions/e.instructions.md": front(['applyTo: "**/*.{ts,js}"'], "I-braces"),
      ".github/instructions/f.instructions.md": front(['applyTo: "x.ts"'], "I-file"),
      ".github/instructions/g.instructions.md": front(['applyTo: "src/*"'], "I-one-level"),
      ".github/instructions/h.instructions.md": front(['applyTo: "*"'], "I-star"),
      ".github/instructions/i.instructions.md": front(['applyTo: "**/*"'], "I-stars"),
      ".github/instructions/j.instructions.md": front(['applyTo: ""'], "I-blank"),
      ".github/instructions/k.instructions.md": front(['applyTo: "**, src/**"'], "I-all-list"),
      "src/deep/x.ts": "x\n",
    },
    view: "src/deep/x.ts",
  },
  {
    name: "headers of scoped instructions",
    files: {
      ".github/instructions/bare.instructions.md": front(["applyTo: **/*.ts"], "I-bare"),
      ".github/instructions/bare-src.instructions.md": front(["applyTo: src/**"], "I-bare-src"),
      ".github/instructions/paths.instructions.md": front(["paths: src/**"], "I-paths"),
      ".github/instructions/both.instructions.md": front(
        ["applyTo: src/**", "paths: lib/**"],
        "I-both",
      ),
      ".github/instructions/broken.instructions.md": front(["applyTo: src/**", "a: b: c"], "I-bad"),
      ".github/instructions/empty.instructions.md": front(["applyTo: src/**"], ""),
      ".claude/rules/bare.md": front(["paths: **/*.ts"], "I-rule-bare"),
      "src/x.ts": "x\n",
    },
    view: "src/x.ts",
  },
  {
    name: "imports",
    files: {
      "AGENTS.md": lines(
        "I-agents",
        "@one.md",
        "text @docs/two.md here",
        "`@code.md`",
        "@../up.md",
      ),
      "CLAUDE.md": lines("I-claude", "```", "@fence.md", "```", "- @docs/three.md", "@missing.md"),
      "GEMINI.md": lines("I-gemini", "@gem.md"),
      ".github/copilot-instructions.md": lines("I-copilot", "@from-github.md", "@../from-root.md"),
      ".github/instructions/i.instructions.md": lines("I-modular", "@mod.md"),
      ".github/instructions/mod.md": "I-mod\n",
      "one.md": lines("I-one", "@docs/deep.md"),
      "docs/two.md": "I-two\n",
      "docs/three.md": "I-three\n",
      "docs/deep.md": lines("I-deep", "@four.md"),
      "docs/four.md": "I-four\n",
      "code.md": "I-code\n",
      "fence.md": "I-fence\n",
      "gem.md": "I-gem\n",
      "from-root.md": "I-from-root\n",
      ".github/from-github.md": "I-from-github\n",
    },
  },
  {
    name: "a file that is read by itself and imported",
    files: { "AGENTS.md": "I-agents\n", "CLAUDE.md": "I-claude\n@AGENTS.md\n" },
  },
  {
    name: "a file with nothing but an import",
    files: { "AGENTS.md": "I-agents\n", "CLAUDE.md": "@AGENTS.md\n" },
  },
  {
    name: "a file imported twice",
    files: {
      "AGENTS.md": "I-agents\n@x.md\n@x.md\n",
      "CLAUDE.md": "I-claude\n@x.md\n",
      "x.md": "I-x\n@AGENTS.md\n",
    },
  },
  {
    name: "imports in a chain",
    files: {
      "AGENTS.md": "I-0\n@d1.md\n",
      ...Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [`d${i + 1}.md`, `I-${i + 1}\n@d${i + 2}.md\n`]),
      ),
    },
  },
  {
    name: "imports out of the launch directory and to other files",
    files: {
      "a/AGENTS.md": lines("I-agents", "@../shared.md", "@data.json", "@~/h.md", "@{root}/abs.md"),
      "shared.md": "I-shared\n",
      "abs.md": "I-abs\n",
      "a/data.json": '{"a":"I-json"}\n',
    },
    home: { "h.md": "I-home\n" },
    launch: "a",
  },
  {
    name: "skills of one name by place",
    files: {
      ".github/skills/s/SKILL.md": skill("s", "from github"),
      ".agents/skills/s/SKILL.md": skill("s", "from agents"),
      ".claude/skills/s/SKILL.md": skill("s", "from claude"),
      ".claude/commands/s.md": front(["description: from command"], "Body"),
      ".agents/skills/t/SKILL.md": skill("t", "from agents"),
      ".claude/skills/t/SKILL.md": skill("t", "from claude"),
      ".claude/skills/u/SKILL.md": skill("u", "from claude"),
      ".claude/commands/u.md": front(["description: from command"], "Body"),
      ".codex/skills/x/SKILL.md": skill("x", "from codex"),
    },
  },
  {
    name: "skills by directory",
    files: {
      ".github/skills/s/SKILL.md": skill("s", "root github"),
      ".github/skills/g/SKILL.md": skill("g", "root github"),
      ".agents/skills/a/SKILL.md": skill("a", "root agents"),
      ".claude/skills/c/SKILL.md": skill("c", "root claude"),
      ".claude/commands/k.md": front(["description: root command"], "Body"),
      "p/.github/skills/m/SKILL.md": skill("m", "middle github"),
      "p/.agents/skills/ma/SKILL.md": skill("ma", "middle agents"),
      "p/.github/skills/g/SKILL.md": skill("g", "middle github"),
      "p/q/.claude/skills/s/SKILL.md": skill("s", "own claude"),
      "p/q/r/.github/skills/below/SKILL.md": skill("below", "below"),
    },
    launch: "p/q",
  },
  {
    name: "shapes of skills",
    files: {
      ".github/skills/no-name/SKILL.md": front(["description: without a name"], "Body"),
      ".github/skills/no-about/SKILL.md": front(["name: no-about"], "Body"),
      ".github/skills/no-front/SKILL.md": "Body\n",
      ".github/skills/dir/SKILL.md": skill("other", "named otherwise"),
      ".github/skills/group/inner/SKILL.md": skill("inner", "two deep"),
      ".github/skills/flat.md": skill("flat", "a file"),
      ".github/skills/hidden/SKILL.md": skill("hidden", "x", "disable-model-invocation: true"),
      ".github/skills/model/SKILL.md": skill("model", "for the model", "user-invocable: false"),
      ".github/skills/colon/SKILL.md": front(["name: colon", "description: Use when: asked"], "B"),
      ".github/skills/upper/SKILL.md": skill("Upper Case", "with a space"),
      ".github/skills/bad/SKILL.md": skill("a/b", "a bad name"),
      ".github/skills/long/SKILL.md": skill("l".repeat(65), "a long name"),
      ".github/skills/wordy/SKILL.md": skill("wordy", `w${"x".repeat(1100)}`),
      ".claude/commands/deep/cmd.md": front(["description: a command in a folder"], "Body"),
      ".claude/commands/bare.md": "Body of the command\n",
      ".claude/commands/heading.md": "# A heading\n\nThe first text,\ntwo lines.\n\nMore\n",
      ".claude/commands/long.md": `${"y".repeat(3000)}\n`,
      ".claude/commands/user.md": front(
        ["description: for the user", "disable-model-invocation: true"],
        "Body",
      ),
      ".claude/commands/named.md": front(["name: other-name", "description: named"], "Body"),
    },
  },
  {
    name: "a skill at the top of the directory of skills",
    files: {
      ".github/skills/SKILL.md": skill("top", "at the top"),
      ".github/skills/other/SKILL.md": skill("other", "next to it"),
    },
  },
  {
    name: "skills of one name by place and directory",
    files: {
      ".github/skills/one/SKILL.md": skill("one", "root github"),
      "p/.agents/skills/one/SKILL.md": skill("one", "own agents"),
      ".agents/skills/two/SKILL.md": skill("two", "root agents"),
      "p/.claude/skills/two/SKILL.md": skill("two", "own claude"),
      ".claude/skills/three/SKILL.md": skill("three", "root claude"),
      "p/.agents/skills/three/SKILL.md": skill("three", "own agents"),
      ".claude/skills/four/SKILL.md": skill("four", "root claude"),
      "p/.claude/commands/four.md": front(["description: own command"], "Body"),
      ".claude/commands/five.md": front(["description: root command"], "Body"),
      "p/.claude/commands/five.md": front(["description: own command"], "Body"),
      ".claude/skills/six/SKILL.md": skill("six", "root claude"),
      "p/.claude/skills/six/SKILL.md": skill("six", "own claude"),
    },
    launch: "p",
  },
  {
    name: "linked skills and instructions",
    files: {
      "AGENTS.md": "I-agents\n",
      "ai/skills/s/SKILL.md": skill("s", "a linked skill"),
      "ai/more/m/SKILL.md": skill("m", "in a linked directory"),
      "ai/rules/r.instructions.md": "I-linked\n",
      "ai/a.md": agent("a linked agent"),
    },
    links: {
      "CLAUDE.md": "AGENTS.md",
      ".github/skills/s": "../../ai/skills/s",
      ".claude/skills": "../ai/more",
      ".github/instructions": "../ai/rules",
      ".github/agents/a.md": "../../ai/a.md",
    },
  },
  {
    name: "components below the launch directory",
    files: {
      "p/.github/skills/s/SKILL.md": skill("s", "below"),
      "p/.claude/skills/c/SKILL.md": skill("c", "below"),
      "p/.github/agents/a.md": agent("below"),
      "p/x.ts": "x\n",
    },
    view: "p/x.ts",
  },
  {
    name: "agents of one name by place",
    files: {
      ".github/agents/x.agent.md": agent("root github"),
      ".claude/agents/x.md": agent("root claude"),
      ".github/agents/y.md": agent("root github"),
      ".claude/agents/z.md": agent("root claude", "name: zed"),
      "p/.claude/agents/x.md": agent("own claude"),
      "p/.claude/agents/z.md": agent("own claude"),
      "p/.github/agents/y.agent.md": agent("own github"),
      "p/q/.github/agents/below.md": agent("below"),
    },
    launch: "p",
  },
  {
    name: "shapes of agents",
    files: {
      ".github/agents/plain.md": agent("plain"),
      ".github/agents/team/rev.agent.md": agent("in a folder"),
      ".github/agents/named.agent.md": agent("named", "name: Some Name"),
      ".github/agents/no-about.agent.md": front(["name: q"], "Body"),
      ".github/agents/no-front.agent.md": "Body\n",
      ".github/agents/no-infer.agent.md": agent("not inferred", "infer: false"),
      ".github/agents/no-model.agent.md": agent("no model", "disable-model-invocation: true"),
      ".github/agents/vscode.agent.md": agent("for the editor", "target: vscode"),
      ".github/agents/cli.agent.md": agent("for github", "target: github-copilot"),
      ".github/agents/README.md": "# About\n",
      ".agents/agents/a.md": agent("of agents"),
    },
  },
  {
    name: "a subagent without instructions",
    files: {
      "AGENTS.md": "I-main\n",
      ".github/skills/s/SKILL.md": skill("s", "a skill"),
      ".mcp.json": mcp(server("m", "tool")),
      ".github/agents/w.md": agent("a worker"),
      ".github/agents/v.md": agent("another"),
    },
    agent: "w",
  },
  {
    name: "a subagent with instructions",
    files: {
      "AGENTS.md": "I-main\n",
      ".github/instructions/n.instructions.md": "I-modular\n",
      ".github/instructions/t.instructions.md": front(['applyTo: "**/*.ts"'], "I-ts"),
      ".github/agents/w.md": agent("a worker", "include-custom-instructions: true"),
    },
    home: { ".copilot/copilot-instructions.md": "I-user\n" },
    agent: "w",
  },
  {
    name: "an agent with a display name",
    files: { ".github/agents/w.md": agent("a worker", "name: Some Name") },
    agent: "Some Name",
  },
  {
    name: "the general agent",
    files: { "AGENTS.md": "I-main\n", ".github/skills/s/SKILL.md": skill("s", "a skill") },
    agent: "general-purpose",
  },
  {
    name: "a subagent with a list of tools",
    files: {
      ".github/skills/s/SKILL.md": skill("s", "a skill"),
      ".mcp.json": mcp(server("m", "tool"), server("n", "other")),
      ".github/agents/w.md": agent("a worker", "tools: [view, m/*]"),
    },
    agent: "w",
  },
  {
    name: "a subagent that may start agents and skills only",
    files: {
      ".github/skills/s/SKILL.md": skill("s", "a skill"),
      ".github/agents/w.md": agent("a worker", 'tools: ["skill", "agent"]'),
    },
    agent: "w",
  },
  {
    name: "a subagent with a server of its own",
    files: {
      ".github/agents/w.md": agent(
        "a worker",
        `mcp-servers: ${JSON.stringify(server("own", "mine"))}`,
      ),
    },
    agent: "w",
  },
  {
    name: "servers of one directory",
    files: {
      ".mcp.json": mcp(server("s", "plain"), server("p", "plain")),
      ".github/mcp.json": mcp(server("s", "github"), server("g", "github")),
    },
  },
  {
    name: "servers only in .github",
    files: { ".github/mcp.json": mcp(server("g", "github")) },
  },
  {
    name: "servers by directory",
    files: {
      ".mcp.json": mcp(server("s", "root"), server("r", "root")),
      "a/.github/mcp.json": mcp(server("s", "middle"), server("m", "middle")),
      "a/b/.mcp.json": mcp(server("s", "own"), server("o", "own")),
      "a/b/c/.mcp.json": mcp(server("below", "below")),
    },
    launch: "a/b",
  },
  {
    name: "servers and hooks by directory when only the launch directory is trusted",
    files: {
      ".mcp.json": mcp(server("s", "root"), server("r", "root")),
      "a/.mcp.json": mcp(server("s", "own"), server("o", "own")),
      ".github/hooks/a.json": hooks({ sessionStart: [{ bash: log("root") }] }),
      "a/.github/hooks/a.json": hooks({ sessionStart: [{ bash: log("own") }] }),
      ".github/skills/s/SKILL.md": skill("s", "root"),
      ".github/agents/a.md": agent("root"),
      "AGENTS.md": "I-root\n",
    },
    launch: "a",
    trustsLaunchOnly: true,
  },
  {
    name: "shapes of servers",
    files: {
      ".mcp.json": `// a comment\n${mcp(server("ok", "ok"), {
        "no-tools": { command: "node", args: ["{mcp}", "untold"] },
        "one-tool": { command: "node", args: ["{mcp}", "named"], tools: ["else"] },
        local: { type: "local", command: "node", args: ["{mcp}", "local"], tools: ["*"] },
        off: { command: "node", args: ["{mcp}", "off"], tools: ["*"], disabled: true },
        bad: { args: ["x"] },
      })}`,
    },
  },
  {
    name: "servers without the wrapper",
    files: { ".mcp.json": JSON.stringify(server("flat", "flat")) },
  },
  {
    name: "hooks by place",
    files: {
      ".github/hooks/a.json": hooks({ sessionStart: [{ type: "command", bash: log("github") }] }),
      ".github/hooks/deep/b.json": hooks({
        sessionStart: [{ type: "command", bash: log("deep") }],
      }),
      ".github/copilot/settings.json": hooks({
        sessionStart: [{ type: "command", bash: log("settings") }],
      }),
      ".github/copilot/settings.local.json": hooks({
        sessionStart: [{ type: "command", bash: log("settings-local") }],
      }),
      ".claude/settings.json": JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: log("claude") }] }] },
      }),
      ".claude/settings.local.json": JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: log("claude-local") }] }] },
      }),
    },
  },
  {
    name: "variables and the directory of hooks",
    files: {
      ".github/hooks/a.json": hooks({
        sessionStart: [
          { bash: `test "$CLAUDE_PROJECT_DIR" = {root} && ${log("claude-variable")}` },
          { bash: `test "$PWD" = {root} && ${log("starts-in-root")}` },
          { bash: `test "$PWD" = {root}/a && ${log("starts-in-launch")}` },
          { cwd: "a/b", bash: `test "$PWD" = {root}/a/b && ${log("cwd-from-root")}` },
          { cwd: "b", bash: `test "$PWD" = {root}/a/b && ${log("cwd-from-launch")}` },
        ],
      }),
      "a/b/x": "x\n",
    },
    launch: "a",
  },
  {
    name: "hooks from a directory below",
    files: {
      ".github/hooks/a.json": hooks({ sessionStart: [{ bash: log("root") }] }),
      "a/.github/hooks/a.json": hooks({ sessionStart: [{ bash: log("own") }] }),
      ".claude/settings.json": JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: log("claude-root") }] }] },
      }),
      "a/.claude/settings.json": JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: log("claude-own") }] }] },
      }),
      ".github/copilot/settings.json": hooks({ sessionStart: [{ bash: log("settings-root") }] }),
      "a/.github/copilot/settings.json": hooks({ sessionStart: [{ bash: log("settings-own") }] }),
    },
    launch: "a",
  },
  {
    name: "shapes of hooks",
    files: {
      ".github/hooks/a.json": hooks({
        sessionStart: [
          { bash: log("no-type") },
          { type: "command", command: log("command") },
          { type: "command", powershell: log("powershell") },
          { type: "command", bash: log("bash"), command: log("fallback") },
          { type: "command", exec: "sh", args: ["-c", log("exec")] },
        ],
        SessionStart: [
          { type: "command", command: log("pascal") },
          { hooks: [{ type: "command", command: log("nested") }] },
        ],
        preToolUse: [
          { bash: log("tool") },
          { matcher: "view", bash: log("tool-view") },
          { matcher: "vi", bash: log("tool-part") },
          { matcher: "bash", bash: log("tool-bash") },
        ],
        PreToolUse: [
          { matcher: "Read", hooks: [{ type: "command", command: log("tool-read") }] },
          { matcher: "Bash", hooks: [{ type: "command", command: log("tool-claude-bash") }] },
        ],
      }),
      ".github/hooks/off.json": hooks(
        { sessionStart: [{ bash: log("off") }] },
        { disableAllHooks: true },
      ),
      ".github/hooks/no-version.json": JSON.stringify({
        hooks: { sessionStart: [{ bash: log("no-version") }] },
      }),
      ".github/hooks/bad.json": hooks({
        sessionStart: [{ type: "command" }, { bash: log("good") }],
      }),
      "x.ts": "x\n",
    },
    view: "x.ts",
  },
  {
    name: "what hooks print",
    files: {
      ".github/hooks/a.json": hooks({
        sessionStart: [
          { bash: "echo I-plain" },
          { bash: `echo '{"additionalContext":"I-json"}'` },
          {
            bash: `echo '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"I-nested"}}'`,
          },
        ],
        userPromptSubmitted: [
          { bash: "echo I-prompt-plain" },
          { bash: `echo '{"additionalContext":"I-prompt-json"}'` },
        ],
      }),
      ".claude/settings.json": JSON.stringify({
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command: "echo I-claude-plain" }] }],
          UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo I-claude-prompt" }] }],
        },
      }),
    },
  },
  {
    name: "hooks switched off by the settings",
    files: {
      ".github/hooks/a.json": hooks({ sessionStart: [{ bash: log("github") }] }),
      ".claude/settings.json": JSON.stringify({ disableAllHooks: true }),
    },
  },
  {
    name: "components switched off by the settings",
    files: {
      ".github/copilot/settings.json": JSON.stringify({
        disabledSkills: ["off"],
        disabledMcpServers: ["off"],
      }),
      ".github/skills/off/SKILL.md": skill("off", "switched off"),
      ".github/skills/on/SKILL.md": skill("on", "left on"),
      ".mcp.json": mcp(server("off", "off"), server("on", "on")),
    },
  },
  {
    name: "directories named by the settings",
    files: {
      ".github/copilot/settings.json": JSON.stringify({
        skillDirectories: ["ai/skills"],
        agentDirectories: ["ai/agents"],
        instructionDirectories: ["ai/instructions"],
        hookDirectories: ["ai/hooks"],
      }),
      "ai/skills/s/SKILL.md": skill("s", "of the settings"),
      "ai/agents/a.agent.md": agent("of the settings"),
      "ai/instructions/i.instructions.md": "I-settings\n",
      "ai/instructions/AGENTS.md": "I-settings-agents\n",
      "ai/hooks/h.json": hooks({ sessionStart: [{ bash: log("settings") }] }),
    },
  },
  {
    name: "user: instructions",
    files: { "AGENTS.md": "I-repo\n", "src/x.ts": "x\n" },
    home: {
      ".copilot/copilot-instructions.md": "I-user\n@./more.md\n@~/.copilot/home.md\n",
      ".copilot/more.md": "I-imported\n",
      ".copilot/home.md": "I-imported-home\n",
      ".copilot/instructions/all.instructions.md": "I-all\n",
      ".copilot/instructions/deep/ts.instructions.md": front(['applyTo: "**/*.ts"'], "I-ts"),
      ".copilot/instructions/src.instructions.md": front(['applyTo: "src/**"'], "I-src"),
      ".copilot/instructions/py.instructions.md": front(['applyTo: "**/*.py"'], "I-py"),
      ".copilot/instructions/plain.md": "I-plain\n",
      ".copilot/AGENTS.md": "I-agents\n",
      ".copilot/CLAUDE.md": "I-claude\n",
      ".github/copilot-instructions.md": "I-home-github\n",
      ".claude/CLAUDE.md": "I-home-claude\n",
      ".claude/rules/r.md": "I-home-rule\n",
      "AGENTS.md": "I-home-agents\n",
    },
    view: "src/x.ts",
  },
  {
    name: "user: instructions with the text of the repository",
    files: { "AGENTS.md": "I-same\n", ".github/instructions/a.instructions.md": "I-modular\n" },
    home: {
      ".copilot/copilot-instructions.md": "I-same\n",
      ".copilot/instructions/a.instructions.md": "I-modular\n",
    },
  },
  {
    name: "user: skills by place",
    files: {
      ".github/skills/a/SKILL.md": skill("a", "github"),
      ".claude/skills/b/SKILL.md": skill("b", "claude"),
      ".claude/commands/c.md": front(["description: command"], "Body"),
    },
    home: {
      ...Object.fromEntries(
        ["a", "b", "c", "d"].map((n) => [`.copilot/skills/${n}/SKILL.md`, skill(n, "copilot")]),
      ),
      ".agents/skills/d/SKILL.md": skill("d", "agents"),
      ".agents/skills/e/SKILL.md": skill("e", "agents"),
      ".claude/skills/f/SKILL.md": skill("f", "home claude"),
      ".claude/commands/g.md": front(["description: home command"], "Body"),
      ".github/skills/h/SKILL.md": skill("h", "home github"),
      ".copilot/commands/i.md": front(["description: own command"], "Body"),
      ".copilot/skills/deep/j/SKILL.md": skill("j", "deep"),
    },
  },
  {
    name: "user: agents by place",
    files: {
      ".github/agents/a.agent.md": agent("github"),
      ".claude/agents/b.md": agent("claude"),
    },
    home: {
      ".copilot/agents/a.agent.md": agent("copilot"),
      ".copilot/agents/b.md": agent("copilot"),
      ".copilot/agents/team/c.agent.md": agent("copilot"),
      ".claude/agents/d.md": agent("home claude"),
      ".agents/agents/e.md": agent("home agents"),
      ".github/agents/f.agent.md": agent("home github"),
    },
  },
  {
    name: "user: servers",
    files: { ".mcp.json": mcp(server("a", "repo")) },
    home: {
      ".copilot/mcp-config.json": mcp(server("a", "user"), server("b", "user-b")),
      ".mcp.json": mcp(server("c", "home")),
      ".copilot/.mcp.json": mcp(server("d", "dot")),
    },
  },
  {
    name: "user: hooks",
    files: { ".github/hooks/a.json": start("repo") },
    home: {
      ".copilot/hooks/a.json": start("user"),
      ".copilot/hooks/deep/b.json": start("user-deep"),
      ".copilot/hooks/off.json": start("user-off", { disableAllHooks: true }),
      ".copilot/settings.json": json({ hooks: { sessionStart: [{ bash: log("settings") }] } }),
      ".claude/settings.json": json({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: log("claude") }] }] },
      }),
      ".github/hooks/c.json": start("home-github"),
    },
  },
  {
    name: "user: hooks switched off",
    files: { ".github/hooks/a.json": start("repo") },
    home: {
      ".copilot/hooks/a.json": start("user"),
      ".copilot/settings.json": json({ disableAllHooks: true }),
    },
  },
  {
    name: "user: hooks switched off, on again by the repository",
    files: {
      ".github/hooks/a.json": start("repo"),
      ".github/copilot/settings.json": json({ disableAllHooks: false }),
    },
    home: {
      ".copilot/hooks/a.json": start("user"),
      ".copilot/settings.json": json({ disableAllHooks: true }),
    },
  },
  {
    name: "user: settings",
    files: {
      ".github/copilot/settings.json": json({ disabledSkills: ["r"], disabledMcpServers: ["r"] }),
      ".github/skills/u/SKILL.md": skill("u", "off by the user"),
      ".github/skills/r/SKILL.md": skill("r", "off by the repository"),
      ".agents/skills/i/SKILL.md": skill("i", "ignored by its path"),
      ".claude/skills/k/SKILL.md": skill("k", "kept"),
      ".mcp.json": mcp(server("u", "u"), server("r", "r"), server("k", "k")),
      "ai/skills/s/SKILL.md": skill("s", "relative to the repository"),
    },
    home: {
      ".copilot/settings.json":
        '{\n  // comment\n  "disabledSkills": ["u"], "disabledMcpServers": ["u"],' +
        ' "skillDirectories": ["~/tilde", "{home}/abs", "ai/skills"],' +
        ' "agentDirectories": ["~/agents-dir"], "instructionDirectories": ["~/texts"],' +
        ' "hookDirectories": ["~/hooks-dir"],' +
        ' "ignoredSkillsLocations": ["~/.agents/skills", "{root}/.agents/skills"],\n}',
      ".agents/skills/x/SKILL.md": skill("x", "ignored of the user"),
      "tilde/t/SKILL.md": skill("t", "tilde"),
      "abs/a/SKILL.md": skill("a", "absolute"),
      ".copilot/skills/t/SKILL.md": skill("t", "of the user"),
      "agents-dir/q.agent.md": agent("of a directory"),
      "texts/t.instructions.md": "I-texts\n",
      "hooks-dir/h.json": start("hooks-dir"),
    },
  },
  {
    name: "plugins: every component",
    files: { ".github/copilot/settings.json": "{}" },
    home: {
      ...plugin(`${INSTALLED}/m/p`, "p", "one"),
      [`${INSTALLED}/m/p/commands/c.md`]: front(["description: command"], "Body"),
      [`${INSTALLED}/m/p/rules/r.md`]: "I-rule\n",
      [`${INSTALLED}/m/p/rules/r.instructions.md`]: "I-rule-i\n",
      [`${INSTALLED}/m/p/AGENTS.md`]: "I-agents\n",
      [`${INSTALLED}/m/p/hooks/hooks.json`]: start("hooks-dir"),
      [`${INSTALLED}/m/p/skills/deep/x/SKILL.md`]: skill("x", "deep"),
      [`${INSTALLED}/m/p/agents/plain.md`]: agent("plain"),
      [`${INSTALLED}/m/p/agents/team/t.agent.md`]: agent("team"),
      ".copilot/settings.json": json({ enabledPlugins: { "p@m": true } }),
    },
    installed: [{ name: "p", marketplace: "m", path: "m/p" }],
  },
  {
    name: "plugins: what makes one load",
    files: { ".github/copilot/settings.json": json({ enabledPlugins: { "repo-off@m": false } }) },
    home: {
      ...plugin(`${INSTALLED}/m/both`, "both", "both"),
      ...plugin(`${INSTALLED}/m/no-setting`, "no-setting", "no-setting"),
      ...plugin(`${INSTALLED}/m/off`, "off", "off"),
      ...plugin(`${INSTALLED}/m/repo-off`, "repo-off", "repo-off"),
      ...plugin(`${INSTALLED}/m/state-off`, "state-off", "state-off"),
      ...plugin(`${INSTALLED}/m/alone`, "alone", "alone"),
      ...plugin(`${INSTALLED}/_direct/d-1`, "direct", "direct"),
      ".copilot/settings.json": json({
        enabledPlugins: {
          "both@m": true,
          "off@m": false,
          "repo-off@m": true,
          "state-off@m": true,
        },
      }),
    },
    installed: [
      { name: "both", marketplace: "m", path: "m/both" },
      { name: "no-setting", marketplace: "m", path: "m/no-setting" },
      { name: "off", marketplace: "m", path: "m/off" },
      { name: "repo-off", marketplace: "m", path: "m/repo-off" },
      { name: "state-off", marketplace: "m", path: "m/state-off", enabled: false },
      { name: "direct", marketplace: "", path: "_direct/d-1" },
    ],
  },
  {
    name: "plugins: what only config.json tells",
    files: { "x.txt": "x\n" },
    home: {
      ...plugin(`${INSTALLED}/m/no-record`, "no-record", "no-record"),
      ...plugin(`${INSTALLED}/_direct/d-1`, "direct-off", "direct-off"),
      ...plugin(`${INSTALLED}/_direct/d-2`, "direct-alone", "direct-alone"),
      ".copilot/settings.json": json({ enabledPlugins: { "no-record@m": true } }),
    },
    installed: [{ name: "direct-off", marketplace: "", path: "_direct/d-1", enabled: false }],
  },
  {
    name: "plugins: names taken elsewhere",
    files: {
      ".github/skills/s/SKILL.md": skill("s", "repository"),
      ".github/agents/a.agent.md": agent("repository"),
      ".mcp.json": mcp(server("s", "repository")),
    },
    home: {
      ...Object.fromEntries(
        ["z", "b"].flatMap((p) => [
          [`${INSTALLED}/m/${p}/plugin.json`, json({ name: p })],
          [`${INSTALLED}/m/${p}/skills/s/SKILL.md`, skill("s", `plugin ${p}`)],
          [`${INSTALLED}/m/${p}/skills/both/SKILL.md`, skill("both", `plugin ${p}`)],
          [`${INSTALLED}/m/${p}/skills/u/SKILL.md`, skill("u", `plugin ${p}`)],
          [`${INSTALLED}/m/${p}/agents/a.agent.md`, agent(`plugin ${p}`)],
          [`${INSTALLED}/m/${p}/agents/both.agent.md`, agent(`plugin ${p}`)],
          [
            `${INSTALLED}/m/${p}/.mcp.json`,
            mcp(
              server("s", `plugin-${p}`),
              server("u", `plugin-${p}`),
              server("both", `both-${p}`),
            ),
          ],
        ]),
      ),
      ".copilot/skills/u/SKILL.md": skill("u", "user"),
      ".copilot/mcp-config.json": mcp(server("u", "user")),
      ".copilot/settings.json": json({ enabledPlugins: { "z@m": true, "b@m": true } }),
    },
    installed: [
      { name: "z", marketplace: "m", path: "m/z" },
      { name: "b", marketplace: "m", path: "m/b" },
    ],
  },
  {
    name: "plugins: the manifest",
    files: { "x.txt": "x\n" },
    home: {
      [`${INSTALLED}/m/p/.claude-plugin/plugin.json`]: json({
        name: "p",
        skills: ["./own/skills", "./single"],
        agents: ["./own/agents"],
        commands: ["./own/commands"],
        hooks: "./own/hooks.json",
        mcpServers: "./own/mcp.json",
      }),
      [`${INSTALLED}/m/p/own/skills/o/SKILL.md`]: skill("o", "own"),
      [`${INSTALLED}/m/p/single/SKILL.md`]: skill("single", "single"),
      [`${INSTALLED}/m/p/own/agents/o.agent.md`]: agent("own"),
      [`${INSTALLED}/m/p/own/commands/o-c.md`]: front(["description: own command"], "Body"),
      [`${INSTALLED}/m/p/own/hooks.json`]: start("own"),
      [`${INSTALLED}/m/p/own/mcp.json`]: mcp(server("own", "own")),
      [`${INSTALLED}/m/p/skills/d/SKILL.md`]: skill("d", "default"),
      [`${INSTALLED}/m/p/agents/d.agent.md`]: agent("default"),
      [`${INSTALLED}/m/p/hooks.json`]: start("default"),
      [`${INSTALLED}/m/p/.mcp.json`]: mcp(server("default", "default")),
      [`${INSTALLED}/m/q/plugin.json`]: json({
        name: "other-name",
        hooks: { sessionStart: [{ bash: log("inline") }] },
        mcpServers: server("inline", "inline"),
      }),
      [`${INSTALLED}/m/q/SKILL.md`]: skill("root-skill", "at the top"),
      [`${INSTALLED}/m/r/skills/r/SKILL.md`]: skill("r", "without a manifest"),
      ".copilot/settings.json": json({
        enabledPlugins: { "p@m": true, "q@m": true, "r@m": true },
      }),
    },
    installed: ["p", "q", "r"].map((n) => ({ name: n, marketplace: "m", path: `m/${n}` })),
  },
  {
    name: "plugins: Agent Plugins",
    files: { "x.txt": "x\n" },
    home: {
      [`${INSTALLED}/m/p/plugin.json`]: json({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: "p",
      }),
      [`${INSTALLED}/m/p/mcp.json`]: json({
        $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        mcpServers: { s: { type: "stdio", command: "node", args: ["{mcp}", "portable"] } },
      }),
      [`${INSTALLED}/m/p/skills/s/SKILL.md`]: skill("s", "portable"),
      [`${INSTALLED}/m/p/skills/deep/t/SKILL.md`]: skill("t", "deep"),
      [`${INSTALLED}/m/p/agents/a.agent.md`]: agent("top"),
      [`${INSTALLED}/m/p/hooks.json`]: start("top"),
      [`${INSTALLED}/m/p/com.github.copilot/agents/b.agent.md`]: agent("own"),
      [`${INSTALLED}/m/p/com.github.copilot/commands/c.md`]: front(["description: own"], "Body"),
      [`${INSTALLED}/m/p/com.github.copilot/hooks/hooks.json`]: start("own"),
      [`${INSTALLED}/m/p/com.github.copilot/rules/r.md`]: "I-rule\n",
      [`${INSTALLED}/m/p/com.github.copilot/rules/i.instructions.md`]: "I-rule-i\n",
      ".copilot/settings.json": json({ enabledPlugins: { "p@m": true } }),
    },
    installed: [{ name: "p", marketplace: "m", path: "m/p" }],
  },
  {
    name: "plugins: a marketplace in a directory",
    files: {
      ".github/plugin/marketplace.json": json({
        name: "own",
        owner: { name: "x" },
        plugins: [
          { name: "r", source: "./plugins/r" },
          { name: "off", source: "./plugins/off" },
        ],
      }),
      ...plugin("plugins/r", "r", "repo"),
      ...plugin("plugins/off", "off", "repo-off"),
      ".github/copilot/settings.json": json({
        extraKnownMarketplaces: { own: { source: { source: "directory", path: "." } } },
        enabledPlugins: { "r@own": true },
      }),
    },
    home: {
      "market/marketplace.json": json({
        name: "mine",
        owner: { name: "x" },
        metadata: { pluginRoot: "./all" },
        plugins: [
          { name: "h", source: "./h" },
          { name: "loose", source: "./loose", strict: false },
        ],
      }),
      ...plugin("market/all/h", "h", "home"),
      ...plugin("market/h", "h", "home-plain"),
      "market/all/loose/skills/l/SKILL.md": skill("l", "loose"),
      "market/loose/skills/l/SKILL.md": skill("l", "loose-plain"),
      ".copilot/settings.json": json({
        extraKnownMarketplaces: {
          mine: { source: { source: "directory", path: "{home}/market" } },
        },
        enabledPlugins: { "h@mine": true, "loose@mine": true },
      }),
    },
  },
  {
    name: "user: hooks of the repository switched off by the user",
    files: { ".github/hooks/a.json": start("repo"), "x.txt": "x\n" },
    home: { ".copilot/settings.json": json({ disableAllHooks: true }) },
  },
  {
    name: "user: which copy of a text stays",
    files: {
      "AGENTS.md": "I-same\n",
      "CLAUDE.md": "I-other\n@docs/a.md\n",
      "docs/a.md": "I-docs\n",
      ".github/instructions/z.instructions.md": "I-zz\n",
    },
    home: {
      ".copilot/copilot-instructions.md": "I-same\n@../outside.md\n@../.agents/in.md\n",
      "outside.md": "I-outside\n",
      ".agents/in.md": "I-in\n",
    },
  },
  {
    name: "user: servers without the wrapper, and lists of servers",
    files: { ".mcp.json": mcp(server("a", "a"), server("b", "b")) },
    home: {
      ".copilot/mcp-config.json": json({ ...server("bare", "bare") }),
      ".copilot/settings.json": json({ allowedMcpServers: [{ serverName: "a" }] }),
    },
  },
  {
    name: "user: servers denied by the user",
    files: { ".mcp.json": mcp(server("a", "a"), server("b", "b")) },
    home: { ".copilot/settings.json": json({ deniedMcpServers: [{ serverName: "a" }] }) },
  },
  {
    name: "user: directories from below",
    files: {
      "a/x.txt": "x\n",
      "ai/skills/s/SKILL.md": skill("s", "from the root"),
      "a/ai/skills/s/SKILL.md": skill("s", "from the launch directory"),
      ".agents/skills/i/SKILL.md": skill("i", "kept"),
      ".github/skills/g/SKILL.md": skill("g", "kept"),
    },
    home: {
      ".copilot/settings.json": json({
        skillDirectories: ["ai/skills"],
        ignoredSkillsLocations: [".agents/skills", "~/.copilot/skills/deep"],
      }),
      ".copilot/skills/deep/d/SKILL.md": skill("d", "ignored"),
      ".copilot/skills/e/SKILL.md": skill("e", "kept"),
    },
    launch: "a",
  },
  {
    name: "plugins: parts of the manifest alone",
    files: {
      ".claude/settings.json": json({ enabledPlugins: { "z@m": true, "claude@m": true } }),
      "x.txt": "x\n",
    },
    home: {
      [`${INSTALLED}/m/p/plugin.json`]: json({ name: "renamed", mcpServers: "./own.json" }),
      [`${INSTALLED}/m/p/own.json`]: mcp(server("own", "own")),
      [`${INSTALLED}/m/p/hooks/hooks.json`]: start("in-dir"),
      [`${INSTALLED}/m/p/agents/x.agent.md`]: agent("of the plugin", "name: Shown Name"),
      [`${INSTALLED}/m/i/plugin.json`]: json({ name: "i", mcpServers: server("inline", "inline") }),
      [`${INSTALLED}/m/i/.mcp.json`]: mcp(server("default", "default")),
      [`${INSTALLED}/m/i/.plugin/plugin.json`]: json({ name: "dot", skills: "./dot" }),
      [`${INSTALLED}/m/i/dot/d/SKILL.md`]: skill("d", "of .plugin"),
      [`${INSTALLED}/m/i/skills/d/SKILL.md`]: skill("d2", "of the default"),
      [`${INSTALLED}/m/g/.github/mcp.json`]: mcp(server("gh", "gh")),
      [`${INSTALLED}/m/g/mcp.json`]: mcp(server("bare", "bare")),
      [`${INSTALLED}/m/g/skills/SKILL.md`]: skill("top", "top of skills"),
      [`${INSTALLED}/m/claude/plugin.json`]: json({ name: "claude" }),
      [`${INSTALLED}/m/claude/skills/c/SKILL.md`]: skill("c", "by the settings of Claude Code"),
      ".copilot/settings.json": json({
        enabledPlugins: { "p@m": true, "i@m": true, "g@m": true },
      }),
    },
    installed: ["p", "i", "g", "claude"].map((n) => ({
      name: n,
      marketplace: "m",
      path: `m/${n}`,
    })),
  },
  ...(["b", "z"] as const).map((first): Case => {
    const second = first === "b" ? "z" : "b";
    return {
      name: `plugins: servers of one name, ${first} enabled first`,
      files: { "x.txt": "x\n" },
      home: {
        ...plugin(`${INSTALLED}/m/b`, "b", "b"),
        ...plugin(`${INSTALLED}/m/z`, "z", "z"),
        [`${INSTALLED}/m/b/.mcp.json`]: mcp(server("s", "of-b")),
        [`${INSTALLED}/m/z/.mcp.json`]: mcp(server("s", "of-z")),
        ".copilot/settings.json": json({
          enabledPlugins: { [`${first}@m`]: true, [`${second}@m`]: true },
        }),
      },
      installed: [
        { name: "z", marketplace: "m", path: "m/z" },
        { name: "b", marketplace: "m", path: "m/b" },
      ],
    };
  }),
  {
    name: "plugins: components switched off by the settings",
    files: { "x.txt": "x\n" },
    home: {
      ...plugin(`${INSTALLED}/m/p`, "p", "one"),
      ...plugin(`${INSTALLED}/m/q`, "q", "two"),
      ...plugin(`${INSTALLED}/_direct/d-1`, "direct", "direct"),
      ".copilot/settings.json": json({
        enabledPlugins: { "p@m": true, "q@m": true, direct: false },
        disabledSkills: ["one", "q:two"],
        disabledMcpServers: ["one"],
      }),
    },
    installed: [
      { name: "p", marketplace: "m", path: "m/p" },
      { name: "q", marketplace: "m", path: "m/q" },
      { name: "direct", marketplace: "", path: "_direct/d-1" },
    ],
  },
  {
    name: "plugins: servers of one name, installed the other way round",
    files: { "x.txt": "x\n" },
    home: {
      [`${INSTALLED}/m/b/plugin.json`]: json({ name: "b" }),
      [`${INSTALLED}/m/z/plugin.json`]: json({ name: "z" }),
      [`${INSTALLED}/m/b/.mcp.json`]: mcp(server("s", "of-b")),
      [`${INSTALLED}/m/z/.mcp.json`]: mcp(server("s", "of-z")),
      ".copilot/settings.json": json({ enabledPlugins: { "b@m": true, "z@m": true } }),
    },
    installed: [
      { name: "b", marketplace: "m", path: "m/b" },
      { name: "z", marketplace: "m", path: "m/z" },
    ],
  },
  {
    name: "plugins: skills after those of the user, before other directories",
    files: {
      ".claude/commands/c.md": front(["description: command"], "Body"),
      ".github/copilot/settings.json": json({ skillDirectories: ["more"] }),
      "more/s/SKILL.md": skill("s", "directory of the repository"),
      "more/r/SKILL.md": skill("r", "directory of the repository"),
      "more/c/SKILL.md": skill("d", "directory of the repository"),
      ".claude/commands/d.md": front(["description: command"], "Body"),
      ".claude/commands/u.md": front(["description: command"], "Body"),
    },
    home: {
      [`${INSTALLED}/m/p/plugin.json`]: json({ name: "p" }),
      [`${INSTALLED}/m/p/skills/c/SKILL.md`]: skill("c", "plugin"),
      [`${INSTALLED}/m/p/skills/s/SKILL.md`]: skill("s", "plugin"),
      [`${INSTALLED}/m/p/commands/u.md`]: front(["description: command of the plugin"], "Body"),
      "mine/r/SKILL.md": skill("r", "directory of the user"),
      ".copilot/settings.json": json({
        enabledPlugins: { "p@m": true },
        skillDirectories: ["~/mine"],
      }),
    },
    installed: [{ name: "p", marketplace: "m", path: "m/p" }],
  },
  {
    name: "user: ignored places",
    files: {
      ".github/skills/one/SKILL.md": skill("one", "ignored alone"),
      ".github/skills/two/SKILL.md": skill("two", "kept"),
      ".agents/skills/i/SKILL.md": skill("i", "ignored by a relative path"),
      ".claude/skills/c/SKILL.md": skill("c", "ignored from above"),
      ".claude/commands/com.md": front(["description: command"], "Body"),
    },
    home: {
      ".copilot/settings.json": json({
        ignoredSkillsLocations: [
          "{root}/.github/skills/one",
          ".agents/skills",
          "{root}/.claude",
          "~/.copilot/skills",
        ],
      }),
      ".copilot/skills/e/SKILL.md": skill("e", "ignored"),
    },
  },
  {
    name: "user: all hooks switched off by the repository",
    files: {
      ".github/hooks/a.json": start("repo"),
      ".github/copilot/settings.json": json({ disableAllHooks: true }),
    },
    home: {
      ".copilot/hooks/a.json": start("user"),
      ...plugin(`${INSTALLED}/m/p`, "p", "one"),
      ".copilot/settings.json": json({ enabledPlugins: { "p@m": true } }),
    },
    installed: [{ name: "p", marketplace: "m", path: "m/p" }],
    etc: { "policy.d/p.json": start("policy") },
  },
  {
    name: "user: skills of the directories named by the settings",
    files: {
      ".github/copilot/settings.json": json({ skillDirectories: ["more"] }),
      "more/u/SKILL.md": skill("u", "directory of the repository"),
      "more/a/SKILL.md": skill("a", "directory of the repository"),
      "more/m/SKILL.md": skill("m", "directory of the repository"),
    },
    home: {
      ".copilot/skills/u/SKILL.md": skill("u", "user"),
      ".agents/skills/a/SKILL.md": skill("a", "agents"),
      "mine/m/SKILL.md": skill("m", "directory of the user"),
      "mine/p/SKILL.md": skill("p", "directory of the user"),
      [`${INSTALLED}/m/p/plugin.json`]: json({ name: "p" }),
      [`${INSTALLED}/m/p/skills/p/SKILL.md`]: skill("p", "plugin"),
      ".copilot/settings.json": json({
        enabledPlugins: { "p@m": true },
        skillDirectories: ["~/mine"],
      }),
    },
    installed: [{ name: "p", marketplace: "m", path: "m/p" }],
  },
  {
    name: "a server switched off nearby",
    files: {
      ".mcp.json": mcp(server("a", "root")),
      "a/.mcp.json": json({ mcpServers: { a: { ...server("a", "near").a, disabled: true } } }),
    },
    launch: "a",
  },
  {
    name: "user: a server switched off in the repository",
    files: {
      ".mcp.json": json({ mcpServers: { a: { ...server("a", "repo").a, disabled: true } } }),
    },
    home: { ".copilot/mcp-config.json": mcp(server("a", "user")) },
  },
  {
    name: "plugins: a marketplace in the repository from a directory below",
    files: {
      "marketplace.json": json({
        name: "own",
        owner: { name: "x" },
        plugins: [{ name: "r", source: "./plugins/r" }],
      }),
      ...plugin("plugins/r", "r", "repo"),
      ".github/copilot/settings.json": json({
        extraKnownMarketplaces: { own: { source: { source: "directory", path: "./" } } },
        enabledPlugins: { "r@own": true },
      }),
      "a/x.txt": "x\n",
    },
    launch: "a",
  },
  {
    name: "policy: hooks",
    files: { ".github/hooks/a.json": start("repo") },
    home: {
      ".copilot/hooks/a.json": start("user"),
      ".copilot/settings.json": json({ disableAllHooks: true }),
    },
    etc: {
      "policy.d/a.json": start("policy"),
      "policy.d/off.json": start("policy-off", { disableAllHooks: true }),
      "policy.d/deep/b.json": start("policy-deep"),
      "managed-settings.json": json({ hooks: { sessionStart: [{ bash: log("managed") }] } }),
    },
  },
  ...[
    ["only managed hooks", { allowManagedHooksOnly: true }],
    ["only plugins", { strictPluginOnlyCustomization: true }],
    ["hooks only of plugins", { strictPluginOnlyCustomization: ["hooks"] }],
    ["skills only of plugins", { strictPluginOnlyCustomization: ["skills"] }],
    ["skills only of plugins, commands", { strictPluginOnlyCustomization: ["skills", "commands"] }],
    [
      "only managed hooks and a managed plugin",
      {
        allowManagedHooksOnly: true,
        enabledPlugins: { "p@m": true },
      },
    ],
    ["agents only of plugins", { strictPluginOnlyCustomization: ["agents"] }],
    ["servers only of plugins", { strictPluginOnlyCustomization: ["mcp"] }],
    [
      "servers only of plugins, one enabled by the organization",
      { strictPluginOnlyCustomization: ["mcp"], enabledPlugins: { "p@m": true } },
    ],
    ["an unknown category only of plugins", { strictPluginOnlyCustomization: ["other"] }],
    ["servers denied", { deniedMcpServers: [{ serverName: "repo" }, { serverName: "one" }] }],
    ["servers allowed by name", { allowedMcpServers: [{ serverName: "repo" }] }],
    [
      "servers allowed by command",
      {
        allowedMcpServers: [{ serverName: "repo" }, { serverCommand: ["node", "{mcp}", "user"] }],
      },
    ],
    [
      "servers denied by name next to a command",
      {
        deniedMcpServers: [{ serverName: "repo" }, { serverCommand: ["node", "{mcp}", "user"] }],
      },
    ],
    ["no server allowed", { allowedMcpServers: [] }],
    ["plugins", { enabledPlugins: { "p@m": false, "q@m": true } }],
    ["no marketplaces", { strictKnownMarketplaces: [] }],
  ].map(
    ([name, settings]): Case => ({
      name: `policy: ${name}`,
      files: {
        "AGENTS.md": "I-repo\n",
        ".github/skills/repo/SKILL.md": skill("repo", "repository"),
        ".claude/commands/com.md": front(["description: command"], "Body"),
        ".github/agents/repo.agent.md": agent("repository"),
        ".github/hooks/a.json": start("repo"),
        ".mcp.json": mcp(server("repo", "repo")),
      },
      home: {
        ".copilot/copilot-instructions.md": "I-user\n",
        ".copilot/skills/user/SKILL.md": skill("user", "user"),
        ".copilot/agents/user.agent.md": agent("user"),
        ".copilot/hooks/a.json": start("user"),
        ".copilot/mcp-config.json": mcp(server("user", "user")),
        ...plugin(`${INSTALLED}/m/p`, "p", "one"),
        ...plugin(`${INSTALLED}/m/q`, "q", "two"),
        ".copilot/settings.json": json({ enabledPlugins: { "p@m": true, "q@m": false } }),
      },
      installed: [
        { name: "p", marketplace: "m", path: "m/p" },
        { name: "q", marketplace: "m", path: "m/q" },
      ],
      etc: { "managed-settings.json": json(settings), "policy.d/p.json": start("policy") },
    }),
  ),
];

/** Fills `{root}`, `{home}` and `{mcp}` in. */
export const filled = (
  files: Record<string, string>,
  at: { root: string; home: string; mcp: string },
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      text.replaceAll("{root}", at.root).replaceAll("{home}", at.home).replaceAll("{mcp}", at.mcp),
    ]),
  );

/** Every mark once, with the number of times when there are several. */
export const instructionMarks = (text: string): string[] => {
  const counts = new Map<string, number>();
  for (const [mark] of text.matchAll(/\bI-[\w-]+/g)) counts.set(mark, (counts.get(mark) ?? 0) + 1);
  return [...counts].map(([mark, n]) => (n === 1 ? mark : `${mark} (${n} times)`));
};
