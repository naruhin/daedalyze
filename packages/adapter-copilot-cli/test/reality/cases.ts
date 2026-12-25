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
];

/** Fills `{root}` and `{mcp}` in. */
export const filled = (
  files: Record<string, string>,
  at: { root: string; mcp: string },
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      text.replaceAll("{root}", at.root).replaceAll("{mcp}", at.mcp),
    ]),
  );

/** Every mark once, with the number of times when there are several. */
export const instructionMarks = (text: string): string[] => {
  const counts = new Map<string, number>();
  for (const [mark] of text.matchAll(/\bI-[\w-]+/g)) counts.set(mark, (counts.get(mark) ?? 0) + 1);
  return [...counts].map(([mark, n]) => (n === 1 ? mark : `${mark} (${n} times)`));
};
