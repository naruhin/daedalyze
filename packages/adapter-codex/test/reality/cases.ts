import { join } from "node:path";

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
  /** Files of the home directory. `{root}` and `{home}` in a text stand for the directories. */
  home?: Record<string, string>;
  /** Files of the system directory, `/etc/codex`. */
  etc?: Record<string, string>;
  /** Trust per directory of the repository; the root is trusted by default. */
  trust?: Record<string, "trusted" | "untrusted">;
  launch?: string;
}

/** The files of an example that lies in `root`, with the user's in `home`. */
export function filesOf(
  { files, home: own = {}, etc = {}, trust = { "": "trusted" } }: Case,
  at: Places,
) {
  const fill = (map: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(map).map(([file, text]) => [
        file,
        text.replaceAll("{root}", at.root).replaceAll("{home}", at.home),
      ]),
    );
  const projects = Object.entries(trust).map(
    ([dir, level]) => `[projects.'${join(at.root, dir)}']\ntrust_level = "${level}"\n`,
  );
  const home = { ...own, [CONFIG]: [own[CONFIG] ?? "", ...projects].join("\n") };
  return { repo: fill(files), home: fill(home), etc: fill(etc) };
}

interface Places {
  root: string;
  home: string;
}

const skill = (name: string): string =>
  `---\nname: ${name}\ndescription: About ${name}\n---\nBody\n`;
const agent = (name: string, about = name): string =>
  `name = "${name}"\ndescription = "About ${about}"\ndeveloper_instructions = "Work"\n`;
const long = (name: string): string => `I-${name}\n${"x".repeat(60)}\nI-${name}-end\n`;
const skills = (paths: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(paths).map(([dir, name]) => [`${dir}/SKILL.md`, skill(name)]));
const hooks = (...commands: string[]): string =>
  JSON.stringify({
    hooks: { Stop: [{ hooks: commands.map((command) => ({ type: "command", command })) }] },
  });
const hookTable = (command: string): string =>
  `[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "${command}"\n`;
const CONFIG = ".codex/config.toml";

const server = (name: string, command: string, more = ""): string =>
  `[mcp_servers.${name}]\ncommand = "${command}"\n${more}\n`;
const PLUGIN = ".codex/plugins/cache/market/pl/1.0.0";
/** A user with a plugin: two MCP servers and a hook. */
const withPlugin = (config = ""): Record<string, string> => ({
  [`${PLUGIN}/.codex-plugin/plugin.json`]: '{"name": "pl"}',
  [`${PLUGIN}/.mcp.json`]:
    '{"mcpServers": {"p-one": {"command": "no-one"}, "p-two": {"command": "no-two"}}}',
  [`${PLUGIN}/hooks/hooks.json`]: hooks("plugin"),
  [CONFIG]: `${config}\n[plugins."pl@market"]\nenabled = true\n`,
});
const THREE = `${server("run", "npx", 'args = ["-y", "pkg@1"]')}${server("other", "other")}[mcp_servers.web]\nurl = "https://x.example/mcp"\n`;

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
  {
    name: "hooks of all directories run",
    launch: "web/app",
    files: {
      ".codex/hooks.json": hooks("root-json"),
      [CONFIG]: hookTable("root-toml"),
      "web/.codex/hooks.json": hooks("web-json", "root-json"),
      "web/app/.codex/config.toml": hookTable("app-toml"),
      "web/app/deep/.codex/hooks.json": hooks("below"),
    },
  },
  {
    name: "hooks.json without the key hooks is dropped",
    files: { ".codex/hooks.json": JSON.stringify(JSON.parse(hooks("bare")).hooks) },
  },
  {
    name: "hooks.json with another key is dropped",
    files: { ".codex/hooks.json": JSON.stringify({ ...JSON.parse(hooks("extra")), Stop: [] }) },
  },
  {
    name: "hooks.json may have a description, but no comments",
    launch: "web",
    files: {
      ".codex/hooks.json": JSON.stringify({ ...JSON.parse(hooks("described")), description: "x" }),
      "web/.codex/hooks.json": `// comment\n${hooks("commented")}`,
    },
  },
  {
    name: "hooks switched off",
    launch: "web",
    files: {
      [CONFIG]: hookTable("off"),
      "web/.codex/config.toml": "[features]\nhooks = false\n",
    },
  },
  {
    name: "MCP servers are merged key by key",
    launch: "web/app",
    files: {
      [CONFIG]: [
        '[mcp_servers.both]\ncommand = "no-such-root"\nargs = ["1"]',
        '[mcp_servers.root]\ncommand = "no-such-root"',
        '[mcp_servers.off]\ncommand = "no-such-root"\n',
      ].join("\n"),
      "web/.codex/config.toml":
        '[mcp_servers.both]\ncommand = "no-such-web"\n[mcp_servers.off]\nenabled = false\n',
      "web/app/.codex/config.toml":
        '[mcp_servers.app]\ncommand = "no-such-app"\nargs = ["a", "b"]\n',
    },
  },
  {
    name: "agents of all directories, the closest wins",
    launch: "web/app",
    files: {
      ".codex/agents/x.toml": agent("a-same", "a-rootfile"),
      ".codex/agents/y.toml": agent("a-root"),
      "web/.codex/agents/x.toml": agent("a-same", "a-webfile"),
      "web/app/deep/.codex/agents/z.toml": agent("a-below"),
    },
  },
  {
    name: "an agent of a table wins over a file in its directory",
    files: {
      [CONFIG]: '[agents]\nmax_threads = 4\n[agents.a-same]\ndescription = "About a-table"\n',
      ".codex/agents/x.toml": agent("a-same", "a-file"),
    },
  },
  {
    name: "a file of a closer directory wins over a table",
    launch: "web",
    files: {
      [CONFIG]: '[agents.a-same]\ndescription = "About a-table"\n',
      "web/.codex/agents/x.toml": agent("a-same", "a-file"),
    },
  },
  {
    name: "tables with files",
    files: {
      [CONFIG]: [
        '[agents.a-one]\ndescription = "About a-table"\nconfig_file = "roles/one.toml"',
        '[agents.a-two]\nconfig_file = "roles/two.toml"',
        '[agents.a-gone]\ndescription = "About a-gone"\nconfig_file = "roles/gone.toml"\n',
      ].join("\n"),
      ".codex/roles/one.toml": 'description = "About a-onefile"\ndeveloper_instructions = "x"\n',
      ".codex/roles/two.toml": 'description = "About a-twofile"\ndeveloper_instructions = "x"\n',
    },
  },
  {
    name: "the user's files come with those of the project",
    launch: "web",
    files: {
      "AGENTS.md": "I-root",
      ".agents/skills/one/SKILL.md": skill("s-one"),
      ".codex/agents/x.toml": agent("a-x", "a-xproject"),
      ".codex/hooks.json": hooks("project-json"),
      [CONFIG]: '[mcp_servers.db]\nargs = ["p"]\n[mcp_servers.off]\nenabled = false\n',
    },
    home: {
      ".codex/AGENTS.md": "I-user",
      ".codex/agents/x.toml": agent("a-x", "a-xuser"),
      ".codex/agents/sub/y.toml": agent("a-y"),
      ".codex/tab.toml": 'developer_instructions = "Work"\n',
      ".codex/skills/nested/deep/SKILL.md": skill("s-deep"),
      ".codex/skills/one/SKILL.md": skill("s-one"),
      ".codex/skills/.hidden/h/SKILL.md": skill("s-hidden"),
      ".agents/skills/agents/SKILL.md": skill("s-agents"),
      ".codex/hooks.json": hooks("user-json"),
      [CONFIG]: [
        '[mcp_servers.db]\ncommand = "no-such-db"\nargs = ["u"]',
        '[mcp_servers.off]\ncommand = "no-such-off"',
        '[mcp_servers.own]\ncommand = "no-such-own"',
        '[agents.a-tab]\ndescription = "About a-tab"\nconfig_file = "tab.toml"',
        hookTable("user-toml"),
      ].join("\n"),
    },
  },
  {
    name: "a blank override of the user does not hide AGENTS.md",
    files: {},
    home: { ".codex/AGENTS.override.md": " \n", ".codex/AGENTS.md": "I-user" },
  },
  {
    name: "an override of the user",
    files: {},
    home: { ".codex/AGENTS.override.md": "I-over", ".codex/AGENTS.md": "I-user" },
  },
  {
    name: "the user's settings: fallback names, a budget that leaves out the user's file",
    files: { "ALT.md": "I-alt\nI-cut" },
    home: {
      ".codex/AGENTS.md": "I-user",
      ".codex/ALT.md": "I-homealt",
      [CONFIG]: 'project_doc_fallback_filenames = ["ALT.md"]\nproject_doc_max_bytes = 5\n',
    },
  },
  {
    name: "the project switches hooks on again",
    files: { ".codex/hooks.json": hooks("project"), [CONFIG]: "[features]\nhooks = true\n" },
    home: { ".codex/hooks.json": hooks("user"), [CONFIG]: "[features]\nhooks = false\n" },
  },
  {
    name: "the user switches one hook off",
    files: { ".codex/hooks.json": hooks("one", "two") },
    home: {
      ".codex/hooks.json": hooks("user"),
      [CONFIG]: `[hooks.state.'${join("{root}", ".codex", "hooks.json")}:stop:0:1']\nenabled = false\n`,
    },
  },
  {
    name: "the user switches skills off by name and by path",
    files: skills({
      ".agents/skills/one": "s-one",
      ".agents/skills/two": "s-two",
      ".agents/skills/dir": "s-dir",
      ".agents/skills/back": "s-back",
    }),
    home: {
      ...skills({ ".codex/skills/one": "s-one", ".codex/skills/user": "s-user" }),
      [CONFIG]: [
        '[[skills.config]]\nname = "s-one"\nenabled = false',
        `[[skills.config]]\npath = '${join("{root}", ".agents", "skills", "two", "SKILL.md")}'\nenabled = false`,
        `[[skills.config]]\npath = '${join("{root}", ".agents", "skills", "dir")}'\nenabled = false`,
        `[[skills.config]]\npath = '${join("{home}", ".codex", "skills", "user", "SKILL.md")}'\nenabled = false`,
        '[[skills.config]]\nname = "s-back"\nenabled = false',
        `[[skills.config]]\npath = '${join("{root}", ".agents", "skills", "back", "SKILL.md")}'\nenabled = true`,
      ].join("\n"),
    },
  },
  {
    name: "a skill switched off by path and on by name",
    files: skills({ ".agents/skills/one": "s-one", ".agents/skills/two": "s-two" }),
    home: {
      [CONFIG]: [
        `[[skills.config]]\npath = '${join("{root}", ".agents", "skills", "one", "SKILL.md")}'\nenabled = false`,
        '[[skills.config]]\nname = "s-one"\nenabled = true',
      ].join("\n"),
    },
  },
  ...([[".marker"], [], [".nowhere"]] as const).map((markers) => ({
    name: `root markers of the user: ${JSON.stringify(markers)}`,
    launch: "web/app",
    files: {
      "AGENTS.md": "I-root",
      "web/.marker": "",
      "web/AGENTS.md": "I-web",
      "web/app/AGENTS.md": "I-app",
      ...skills({ ".agents/skills/root": "s-root", "web/.agents/skills/web": "s-web" }),
      ".codex/hooks.json": hooks("root"),
      "web/.codex/hooks.json": hooks("web"),
      "web/app/.codex/hooks.json": hooks("app"),
    },
    home: { [CONFIG]: `project_root_markers = ${JSON.stringify(markers)}\n` },
  })),
  ...(
    [
      { "": "trusted", web: "untrusted" },
      { "": "untrusted", web: "trusted" },
      { web: "trusted" },
      { "": "untrusted" },
    ] as const
  ).map((trust) => ({
    name: `trust: ${JSON.stringify(trust)}`,
    launch: "web/app",
    trust: trust as Record<string, "trusted" | "untrusted">,
    files: {
      "AGENTS.md": "I-root",
      ".agents/skills/root/SKILL.md": skill("s-root"),
      ".codex/agents/root.toml": agent("a-root"),
      ".codex/hooks.json": hooks("root"),
      [CONFIG]: '[mcp_servers.db]\ncommand = "no-such-root"\n',
      "web/.codex/agents/web.toml": agent("a-web"),
      "web/.codex/hooks.json": hooks("web"),
      "web/.codex/config.toml": '[mcp_servers.db]\ncommand = "no-such-web"\n',
      "web/app/.codex/hooks.json": hooks("app"),
    },
    home: { ".codex/hooks.json": hooks("user") },
  })),
  ...(
    [
      { "": "trusted", web: "untrusted" },
      { "": "untrusted", web: "trusted" },
      { web: "untrusted" },
    ] as const
  ).map((trust) => ({
    name: `instructions with trust: ${JSON.stringify(trust)}`,
    launch: "web",
    trust: trust as Record<string, "trusted" | "untrusted">,
    files: {
      "AGENTS.md": "I-root",
      "web/AGENTS.md": "I-web",
      ...skills({ ".agents/skills/root": "s-root", "web/.agents/skills/web": "s-web" }),
      ".codex/hooks.json": hooks("root"),
      "web/.codex/hooks.json": hooks("web"),
    },
    home: { ".codex/AGENTS.md": "I-user" },
  })),
  {
    name: "the system directory is the weakest layer",
    files: {},
    etc: {
      "AGENTS.md": "I-etc",
      "config.toml": `${server("db", "no-sys", 'args = ["s"]')}[agents.a-tab]\ndescription = "About a-tab"\n${hookTable("sys-toml")}`,
      "hooks.json": hooks("sys-json"),
      "agents/x.toml": agent("a-sys"),
      ...skills({ "skills/adm": "s-adm", "skills/nested/deep": "s-nested", "skills/off": "s-off" }),
    },
    home: {
      [CONFIG]:
        '[mcp_servers.db]\nargs = ["u"]\n[[skills.config]]\nname = "s-off"\nenabled = false\n',
    },
  },
  {
    name: "managed_config.toml is stronger than the project",
    files: {
      "AGENTS.md": "I-root\nI-cut",
      [CONFIG]: `project_doc_max_bytes = 100\n${server("db", "no-project", 'args = ["p"]')}`,
    },
    etc: {
      "managed_config.toml": `project_doc_max_bytes = 6\n${server("db", "no-managed")}${hookTable("managed")}`,
    },
  },
  {
    name: "only managed hooks",
    files: { ".codex/hooks.json": hooks("project") },
    home: { ...withPlugin(), ".codex/hooks.json": hooks("user") },
    etc: {
      "requirements.toml": `allow_managed_hooks_only = true\n[hooks]\nmanaged_dir = "/opt"\n${hookTable("required")}`,
      "config.toml": hookTable("system"),
      "managed_config.toml": hookTable("managed"),
    },
  },
  {
    name: "hooks of the requirements come on top",
    files: { ".codex/hooks.json": hooks("project") },
    home: { ...withPlugin("[features]\nhooks = false\n"), ".codex/hooks.json": hooks("user") },
    etc: { "requirements.toml": `[features]\nhooks = true\n${hookTable("required")}` },
  },
  {
    name: "the requirements switch hooks off",
    files: { ".codex/hooks.json": hooks("project") },
    etc: { "requirements.toml": `[features]\nhooks = false\n${hookTable("required")}` },
  },
  ...Object.entries({
    "an empty list": "[mcp_servers]\n",
    "an empty list, but one for the plugin":
      '[mcp_servers]\n[plugins."pl@market".mcp_servers.p-one]\nidentity = { command = "no-one" }\n',
    "a list for the plugin only":
      '[plugins."pl@market".mcp_servers.p-one]\nidentity = { command = "no-one" }\n',
    "by command and URL":
      '[mcp_servers.run]\nidentity = { command = "npx" }\n[mcp_servers.other]\nidentity = { command = "wrong" }\n[mcp_servers.web]\nidentity = { url = "https://x.example/mcp" }\n',
    "by exact arguments and prefixes":
      '[mcp_servers.run.identity]\ncommand = { executable = "npx", args = [{ match = "exact", value = "-y" }, { match = "prefix", value = "pkg@" }] }\n[mcp_servers.other.identity]\ncommand = { executable = "other", args = [{ match = "exact", value = "z" }] }\n[mcp_servers.web.identity]\nurl = { match = "prefix", value = "https://x.example/" }\n',
    "by patterns, which must fit as a whole":
      '[mcp_servers.run.identity]\ncommand = { executable = "npx", args = [{ match = "regex", expression = "-." }, { match = "regex", expression = "pkg.*" }] }\n[mcp_servers.other.identity]\ncommand = { executable = "other", args = [] }\n[mcp_servers.web.identity]\nurl = { match = "regex", expression = "https://" }\n',
  }).map(([name, requirements]) => ({
    name: `MCP servers that may run: ${name}`,
    files: { [CONFIG]: THREE },
    home: withPlugin(),
    etc: { "requirements.toml": requirements },
  })),
  {
    name: "arguments that are redacted are still compared",
    files: {},
    home: { [CONFIG]: server("db", "no-db", 'args = ["--api-key", "k"]') },
    etc: {
      "requirements.toml":
        '[mcp_servers.db.identity]\ncommand = { executable = "no-db", args = [{ match = "exact", value = "--api-key" }, { match = "exact", value = "k" }] }\n',
    },
  },
  {
    name: "plugins switched off",
    files: {},
    home: withPlugin(),
    etc: { "requirements.toml": "[features]\nplugins = false\n" },
  },
  ...Object.entries({
    "no source": "",
    "the repository":
      '[marketplaces.allowed_sources.a]\nsource = "git"\nurl = "https://git.example.com/team/plugins.git"\n',
    "the repository without .git":
      '[marketplaces.allowed_sources.a]\nsource = "git"\nurl = "https://git.example.com/team/plugins"\n',
    "another ref":
      '[marketplaces.allowed_sources.a]\nsource = "git"\nurl = "https://git.example.com/team/plugins.git"\nref = "v2"\n',
    "a host":
      "[marketplaces.allowed_sources.a]\nsource = \"host_pattern\"\nhost_pattern = '^git\\.example\\.com$'\n",
    "another host":
      "[marketplaces.allowed_sources.a]\nsource = \"host_pattern\"\nhost_pattern = '^example\\.com$'\n",
  }).map(([name, sources]) => ({
    name: `plugins of allowed marketplaces: ${name}`,
    files: {},
    home: withPlugin(
      '[marketplaces.market]\nsource_type = "git"\nsource = "https://git.example.com/team/plugins.git"\n',
    ),
    etc: {
      "requirements.toml": `[marketplaces]\nrestrict_to_allowed_sources = true\n${sources}`,
    },
  })),
  {
    name: "instructions of the organization",
    files: { "AGENTS.md": "I-root" },
    etc: { "requirements.toml": 'additional_developer_instructions = "I-company"\n' },
  },
  {
    name: "the system directory says what is trusted",
    files: { "AGENTS.md": "I-root", ".codex/hooks.json": hooks("project") },
    trust: {},
    etc: { "config.toml": "[projects.'{root}']\ntrust_level = \"untrusted\"\n" },
  },
];

/** Marks of instructions in a text. */
export const instructionMarks = (text: string): string[] =>
  [...text.matchAll(/\bI-[a-z]+(?:-end)?\b/g)].map((m) => m[0]);
