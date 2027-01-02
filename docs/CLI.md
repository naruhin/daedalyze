# Commands and screens

`daedalyze` and `dz` are the same command. `dz <command> --help` lists every option.

```sh
# See and measure
dz                           # start screen: the harness at a glance, what matters now, the next command
dz scan   [path]             # inventory by vendor, kind and load mode, with token estimates
dz lint   [path]             # static findings; --format text|json|sarif, --fail-on error|warn|info|never
dz lint   [path] --fix       # the fixes that need no decision: shows the change, writes it once you confirm
dz budget [path]             # context at session start for the main agent and every agent
dz budget [path] --measure-mcp # ask the MCP servers for the size of their tools; shows what starts and asks
dz budget [path] --base main # change against a git ref, per vendor, agent and component
dz drift  [path]             # components that differ between the vendors; --all, --fail-on
dz overview <paths...>       # several repositories in one table; components of the same name that differ
dz graph  [path]             # --format json|dot|mermaid, --rules to include rule nodes

# Check the setup
dz doctor [path]             # Node.js, config, stores, session logs, Docker, credentials: what is missing, what to do
dz snapshot [path] --user --out ann.json     # what this machine loads here, as a file; shows it first
dz doctor [path] --user --against ann.json   # how this machine differs from the one of that file

# Create
dz init [path] --vendor claude-code --vendor codex  # the smallest harness; as few files as they need
dz init [path] --blueprint chain                    # agents that plan, build and review; or evaluator: do, check, refine
dz new skill <name> [path] -d "When to use it"      # for every vendor of the repository; also agent, command
dz new skill <name> [path] -d "..." --text text.md  # with a text; - reads standard input
dz new instruction CLAUDE.md [path]                 # the path says for which vendor it is
dz new hook <event> [path] --command "node scripts/check.mjs" --matcher Bash   # what runs comes before the files
dz new mcp <name> [path] --command "npx -y docs-mcp@1.2.3" --env DOCS_TOKEN    # or --url; secrets by name only
dz describe [path] --dir core --dir mcp             # add a harness in a layout of your own to the config; says what it found first
dz handoff <component> <agent> [path] --task "..."  # a step in its text that hands work to an agent; also --before, --remove
dz transfer <component> [path] --to codex           # carry it over to another vendor; says what is lost on the way

# Work
dz launch [vendor] [path]                  # checks the harness, then starts claude, codex, copilot or opencode here
dz launch claude-code -- --continue        # what is after -- goes to that CLI; --live opens the Live screen next to it
dz launch [vendor] [path] --without <component>  # a trial session in a git worktree, the harness changed there; also --patch
dz launch [vendor] [path] --check          # only the checks, for scripts: 1 when one would stop the start

# Change
dz optimize [path]                  # what to change so that sessions start with fewer tokens; --all, --only, --skip
dz optimize [path] --verify         # runs the scenarios with and without it, after a question; a lower score exits with 1
dz optimize [path] --apply          # shows that as one change of the files, writes it once you confirm
dz edit <component> [path] --set model=opus --unset tools   # fields: description, model, tools, paths
dz edit <component> [path] --text new.md                    # replace the text; - reads standard input
dz edit <component> [path] --remove
dz edit [path] --patch patch.json                           # several operations, new components

# Past sessions
dz trace import [path]       # import Claude Code, Codex, Copilot CLI and OpenCode sessions of the repository
dz trace list [path]         # imported sessions by name; pinned first, then newest first
dz trace show <id> [path]    # timeline of one session, then what in it is worth a second look
dz trace export <id> [path] --out s.json   # the session as OpenTelemetry spans, for other tools; a file, nothing is sent
dz coverage [path]           # which components the sessions used; unknown components
dz trends [path]             # sessions week by week, and the commits that changed the harness
dz trends --commit <ref>     # the sessions before and after a commit
dz usage export [path] --out ann.json   # these counts as a file for your team; shows them first
dz usage merge <files or directories...> --out .daedalyze/usage.json   # add the exports of everyone up
dz optimize [path] --usage .daedalyze/usage.json   # judge by the whole team; also in coverage and report

# Running sessions (Claude Code, Codex, Copilot CLI, OpenCode)
dz live [path] --list        # sessions running now in the repository
dz live [path]               # follow one: tools, skills, agents, hooks, tokens and hints as they come
dz live [path] --new         # wait for the next session; --session <id> picks a running one

# Test
dz dataset validate [path]           # check scenario files against the format and the harness
dz dataset check [path]              # try the commands of `script` graders in Docker, without an agent: costs nothing
dz dataset grade <scenario> --session <id> [--turn N]   # grade a past session, no agent run
dz dataset import <file.jsonl|csv>   # add scenarios from a file
dz dataset mine [path]               # propose scenarios from prompts of past sessions
dz dataset generate [path]           # a model writes positive and negative cases per component
dz dataset accept <proposals.yaml>   # move accepted proposals into the dataset
dz rules [path]                      # status of each rule over stored runs
dz rules suggest [path]              # a model proposes a check per rule without one
dz rules accept <proposals.yaml>     # move accepted checks into .daedalyze/rules
dz run [path] --dry-run              # plan, cost estimate and sandbox check; runs nothing
dz run [path] --runs 1 --max-cost 1  # run scenarios in Docker and grade them
dz run [path] --show-output          # also the last lines that a failed `script` wrote; they are stored nowhere
dz run [path] --ablate <component>   # also run them without a skill, rule, agent, hook...
dz run [path] --base main --model <id> --max-cost 5   # also run them on main: did your change make it better?
dz run [path] --model <id> --model <id>   # on two models: does your harness still work with the new one?
dz prove <component> [path]          # does it help? 6 cases, 5 runs each with it and without it, and a verdict
dz prove <component> [path] --dry-run   # the cases, the plan and the cost; calls and runs nothing
dz prove <component> --card result.svg   # also as a picture; --format markdown for a pull request
dz coverage [path] --source runs     # scenario × component over stored runs; vendor scores
dz runs [path]                       # stored batches of runs
dz runs compare [path]               # did a repeat run give the same scores? --tolerance 0.25

# Policy of a team
dz policy update [path]      # copy the config that `extends` names into .daedalyze/shared.yaml, once you confirm

# Serve and report
dz serve [path]              # local server: HTTP and WebSocket on 127.0.0.1, or --stdio
dz ui [path]                 # the same server, opens the web UI
dz report [path] --base main # what a change does to the harness, for a pull request; markdown|json, --sarif, --json
dz report [path] --base main --scenarios result.json   # with the scores of `dz run --base main --format json`
```

## Where it runs

| Where            | How to get it                                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| Terminal, web UI | `npm install -g @daedalyze/cli`                                                                                |
| VS Code          | [Daedalyze on the Marketplace](https://marketplace.visualstudio.com/items?itemName=daedalyze.daedalyze-vscode) |
| Cursor, Windsurf | [Daedalyze on Open VSX](https://open-vsx.org/extension/daedalyze/daedalyze-vscode); the same for VSCodium      |
| JetBrains IDEs   | [Daedalyze on the JetBrains Marketplace](https://plugins.jetbrains.com/plugin/37673-daedalyze), 2025.3.1+      |
| Pull requests    | the [GitHub Action](../action/README.md): new findings, budget change and drift in one comment                 |

## Usage of a team

"Never used" in your own sessions says nothing about your colleagues. To judge by everybody's work:

1. Each one runs `dz trace import` and then `dz usage export --out <name>.json`. The command shows the counts and writes them once you confirm.
   `--since 2026-11-01` leaves older sessions out.
2. One person collects the files and runs `dz usage merge <directory> --out .daedalyze/usage.json`. Commit this file, not the exports.
3. `dz coverage`, `dz optimize` and `dz report` take it with `--usage .daedalyze/usage.json`. The [GitHub Action](../action/README.md) has the
   input `usage`: its comment then says in how many sessions a removed or edited component was used.

- To renew the counts, everybody exports again and all of it is merged anew. Two exports of one person never count twice; a merged file cannot be
  merged again.
- What is in the files, and what is not: [Privacy](PRIVACY.md).

## Starting

`dz init` makes the first file of a harness. `dz init --blueprint <name>` adds a skill that divides the work between agents, and
scenarios to test it. Both show the files first and write once you confirm. Files that are there are never replaced.

| Blueprint   | Skill           | What happens                                                                          |
| ----------- | --------------- | ------------------------------------------------------------------------------------- |
| `chain`     | `feature-chain` | One agent plans a change, the next one builds it, a third one reviews it              |
| `evaluator` | `refine-loop`   | One agent does the task, another checks it against criteria, for at most three rounds |

- `--vendor` says for whom, and can be repeated. Without it the harness is for every vendor of the repository.
- Vendors share files where they can: `AGENTS.md` alone does for Claude Code, Codex, Copilot CLI and Cursor.
- The output says what a vendor has no place for. The agents that only read get no tool to change files; Codex cannot limit one agent,
  so there only the text says it.
- It also says what only the texts ask for, such as the three rounds. A model can leave that out: no hook enforces it.
- Start the skill by its name (`/feature-chain` in Claude Code, `$feature-chain` in Codex), or describe a task it is meant for.
- `dz run --dataset chain --dry-run` shows what a test of it does and costs; see [Testing a harness](TESTING.md). A run calls several
  agents, so each case has a limit of its own, 1 to 3 dollars.
- In the web UI and the IDEs the same is **Workflow** in the form behind **New**, or "New workflow" in the palette (`Ctrl+K`).
- A file such as `AGENTS.md` belongs to no single tool, so OpenCode does not count as used by it alone. The output says so; `--vendor opencode` shows
  its view all the same.
- The texts are a start. Change the names, steps and criteria to what your project needs.

## Creating

`dz new <kind> <name>` creates a skill, an agent, a command, an instruction, a hook or an MCP server. It shows the files, the findings and the tokens
at session start, and writes once you confirm, as [`dz edit`](#editing) does.

- It creates the component for every vendor that has files of its own in the repository; `--vendor`, which can be repeated, picks.
  A vendor without such a kind is left out, and one that reads the file of another vendor gets no copy. Both are said.
- Skills and agents need `--description`, by which the model chooses them. `--set` sets the other fields, as in `dz edit`.
- If one vendor cannot express something, such as the tool list of an agent in Codex, nothing is created and the output says
  which vendor would take it. A model belongs to one vendor, so `--set model=...` needs `--vendor`.
- Without `--text` the file gets a start with `TODO` lines to fill in.
- An instruction is named by its path: `CLAUDE.md`, `AGENTS.md`, `.claude/rules/api.md`. This works in a repository without
  a harness too; there the other kinds need `--vendor`. `--local` is for `CLAUDE.local.md`.
- In the web UI and the IDEs the same is a form: **New** in the top bar, or "New component" in the palette (`Ctrl+K`).

### Hooks and MCP servers

They run code, so the output starts with what will run, when and with which rights, for every vendor that reads the file. Nothing
is started to try it.

- `dz new hook <event>`: `session-start`, `session-end`, `prompt-submit`, `pre-tool-use`, `post-tool-use`, `subagent-start`,
  `subagent-stop`, `stop`, `pre-compact`, or the vendor's own name such as `PermissionRequest`. `--matcher` limits it to some
  tools; names are never translated, and the output warns when a matcher fits no tool the vendor is known to have.
- `dz new mcp <name>` takes `--command`, a line that is started without a shell, or `--url`.
- **A package needs an exact version** (`name@1.2.3`, for Python `name==1.2.3`). This is checked for `npx`, `uvx` and similar
  launchers, not for container images.
- **No secret is written.** What looks like one is refused. `--env NAME` hands a variable of your environment on by its name,
  `--env NAME=value` sets a harmless one, `--bearer NAME` names the variable with the token of a server at a `--url`.
- **A security rule of `dz lint` with the level `error` stops the change**, such as a hook that downloads a script and runs it. The
  exit code is `1`; `--insist` writes it all the same.
- `--local` puts a hook of Claude Code into `.claude/settings.local.json`. Its local servers are kept in your home directory: use
  `claude mcp add` for them.
- `dz edit --patch` with a hook or a server is held to the same rules.

## Drift

`dz drift` compares the harnesses of one repository: what is the same, what has diverged, and what one tool lacks.
[`dz transfer`](#transferring) carries over what is missing.

<img src="assets/screens/cli-drift.svg" alt="dz drift: seven components are the same in Claude Code and Codex, three have diverged, nine are in one of them only" width="876">

## Transferring

`dz handoff <component> <agent>` has a skill, command or agent hand work to an agent. No vendor has a setting for the order of agents, so
it becomes a numbered step in the text, for every vendor that has both.

- `--task` says what the agent is to do, in a few words. `--before <agent>` and `--last` choose the place; a step that is there moves.
- `--remove` takes a step away. Words written by hand stay: the output names the file and the line.
- The output says for each vendor whether it allows this: `allowed`, `NOT SURE` or `NOT ALLOWED`, and why. An agent with a list of tools gets the
  tool it needs. All of it is only asked for: the model can leave a step out.
- To build a chain: `dz new skill`, `dz new agent` for each step, then one `dz handoff` for each. On the Structure screen the same are buttons, also for hooks and MCP servers.

`dz transfer <component> --to <vendor>` carries a skill, command, instruction, rule, agent, hook or MCP server over to `claude-code`,
`codex`, `copilot-cli`, `cursor` or `opencode`. What is lost on the way comes first, then the files, as with [`dz edit`](#editing); it writes once you confirm.

- Lost is what the other vendor would not understand: fields such as `allowed-tools`, pieces of text such as `$ARGUMENTS`, the
  model and the tool list of an agent, files of a skill that are no text.
- If the other vendor has a counterpart, that one gets the text and the description. Its other fields stay as they are, and files
  next to a skill that differ are named, not replaced.
- A command becomes a skill for Codex, which has no commands in a repository. A skill needs a description: give one with `-d`.
- A rule, found by a part of its text, goes into the counterpart of its file.
- It is refused with the reason when the vendor reads the file itself, as Copilot CLI does with `.claude/skills`, when it has the same
  already, or when it has no place for it, such as an instruction for path patterns in Codex.
- `--from` picks the vendor when several have a component of that name.
- **Hooks and MCP servers** are held to the rules of [`dz new`](#creating): what will run and with which rights comes first, a server from a
  package needs its exact version, and one with a secret in its settings is refused. Put the secret into a variable and name that.
- The event of a hook gets the name the other vendor has for it, or the transfer is refused. Names of tools in a matcher are not
  translated: a matcher that fits no tool there is named as a loss. What a hook is told and what its answer means is up to the vendor, so
  try the command once. OpenCode has no hooks in files, only code of a plugin, so a hook cannot go there or come from there.
- A server of the same name is replaced, and the output shows both. A hook at the same point stays, and both run.
- What does not run now, such as a server that is switched off, is refused: the copy would run.
- After a transfer without losses `dz drift` calls the two the same. In the web UI and the IDEs the buttons are on the Vendors screen.

## Launching

`dz launch [vendor]` checks the harness and then starts the CLI of the vendor in this terminal. It is the CLI you have, with
your login and its own questions: nothing is added to its context and no permission is changed.

- **The checks**: errors of `dz lint`, `fail` thresholds of `dz budget`, and whether the CLI is there. One of them stops the
  start and says why; `--force` starts anyway. Errors in files of another vendor do not count. `--check` stops after them, with
  `--format json` for scripts.
- **This is no sandbox.** The hooks and MCP servers of the repository run on your machine, as they do when you start the CLI
  yourself. Before the first start of a vendor in a repository the command lists them and asks, with other commands of the settings such as
  `statusLine` and `apiKeyHelper`, or the plugins, formatters and language servers of OpenCode. It asks again when one is new or has changed, also when a script of the repository that a hook
  or server names has changed, and says which. What such a script loads itself is not looked at. `--yes` skips the question for one start.
- Without a vendor it starts the only one the repository has a harness for. `claude`, `codex`, `copilot` and `opencode` work as names too.
- `--launch <dir>` is the directory the CLI starts in. What is after `--` goes to the CLI as it is.
- `--live` opens the [Live](#screens-of-the-web-ui) screen in the browser. It follows the session as soon as the vendor lists it and
  closes with the CLI. The other vendors are listed once their log is written, which may take until the first prompt.
- The exit code is that of the CLI. Before the start it is 1 when a check stopped it, 3 when you did not agree.
- The checks are printed on stderr, so that the output of the CLI can go to a file.

**A trial session** lets you work with a change before you write it: `dz launch --without <component>`, repeated for several, or `--patch <file>`
with the JSON of `dz edit --patch`.

- The session runs in a git worktree of the last commit with the change made there. Your working copy stays as it is. The command says first
  what the worktree does not have: changes you did not commit, and files that are not in git, such as `.env` or `node_modules`.
- It is no sandbox: the session can still reach your files by their full path.
- At the end it lists what the session changed and how to write the change of the harness with `dz edit`. Work stays in the worktree until
  you remove it; the command for that is shown. If nothing was changed, it asks whether to remove the worktree.

## Editing

`dz edit` shows the diff, the components and findings that come and go, the change in tokens at
session start, and a warning when git could not undo the edit. Then it asks. In a script nothing is
asked: the preview ends with an id, and the same command with `--confirm <id>` writes exactly that
change. If a file changed in between, the id does not fit and nothing is written.

`dz lint --fix` does the same with all fixes that leave nothing to decide, as one change: today a rule of a
file loaded on a condition that another file already brings at every start, and a misspelt name in the
references of a custom source (Markdown metadata only). Fixes that need a choice or a
text, and removals of components never used, are in the Fix queue of `dz ui`. Its exit code says whether the
change was shown or written, not whether findings remain; `--fail-on` has no effect on it.

A component is named by its id, its name, `kind:name` or a part of a rule's text; `--vendor` picks one
when several vendors have it. `--set` takes one item of a list at a time:
`--set tools=Read --set "tools=Bash(git log *)"`.

In the web UI and the IDEs, **Delete…** in the details of a component on Structure, or on its page, does what `--remove` does.

A patch file holds operations, which are written together or not at all:

```json
{
  "ops": [
    { "op": "remove", "id": "claude-code:skill:project:old-skill" },
    { "op": "setText", "id": "claude-code:agent:project:reviewer", "text": "Review the diff." },
    {
      "op": "setField",
      "id": "claude-code:agent:project:reviewer",
      "field": "tools",
      "value": null
    },
    {
      "op": "create",
      "vendor": "codex",
      "layer": "project",
      "kind": "skill",
      "name": "deploy",
      "fields": { "description": "Deploys the service to staging" },
      "text": "Run `make deploy`."
    }
  ]
}
```

`create` makes instructions (the name is the path, such as `.claude/rules/api.md`), skills, agents and
commands. A rule is created with `"kind": "rule"` and `"in"`, the id of its instruction. What a vendor
has no place for is refused with the reason, and so are components of custom sources, of the user
layer and of plugins.

## Lint

`dz lint` finds broken references, duplicated rules and [security risks](#security-rules). Every finding says what to do, and
`dz lint --fix` makes the changes that need no decision. A [policy of your team](#policy-of-a-team) adds which MCP
servers and permissions are fine.

<img src="assets/screens/cli-lint.svg" alt="dz lint: an error for a hook that runs a downloaded script, warnings for unrestricted shell access and an unpinned MCP server, each with its file and a recommendation" width="876">

## Security rules

`dz lint` looks for these risks in the harness of the repository, and with `--user` also in your own settings:

| Rule                            | Level       | Finds                                                                                                                                                                                                                                       |
| ------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `security/remote-script-hook`   | error       | A hook that downloads a script and runs it                                                                                                                                                                                                  |
| `security/secret-in-config`     | error       | A literal secret in an MCP server or a hook                                                                                                                                                                                                 |
| `security/unrestricted-shell`   | warn, error | Claude Code: the whole `Bash` or `PowerShell` tool allowed, in the settings or in `allowed-tools` of a skill or command; an error with `bypassPermissions` in force. Codex: `danger-full-access`; an error with `approval_policy = "never"` |
| `security/unpinned-mcp-package` | warn        | An MCP server started with `npx`, `uvx` and the like without an exact version                                                                                                                                                               |
| `security/insecure-mcp-url`     | warn        | An MCP server at an `http://` address of another machine                                                                                                                                                                                    |
| `security/missing-hook-script`  | warn        | A hook of the repository whose script is not there. Commands that cannot be judged without running them are skipped                                                                                                                         |

To change a level or switch a rule off, in `.daedalyze/config.yaml`:

```yaml
lint:
  rules:
    security/unpinned-mcp-package: info # error, warn, info or off
```

To accept one finding and keep the rule:

```yaml
lint:
  exceptions:
    - rule: security/unpinned-mcp-package
      component: mcpServer:playwright # kind:name, vendor:kind:name or the id; or file: .mcp.json
      reason: Pinned by the image of the dev container
      until: 2027-03-01 # optional: from this day on it is a finding again
```

A reason is required. `dz lint` lists what is accepted, and warns of an exception that has ended (`exceptions/expired`) or matches nothing
(`exceptions/unused`).

## Policy of a team

A policy says what the harness of a repository may have. A breach is a finding of `dz lint`, so it is also in the web UI, in SARIF and in pull requests.

```yaml
# .daedalyze/config.yaml
policy:
  mcp_servers:
    allow: ["npm:@acme/*", "pypi:mcp-server-git", "https://mcp.acme.example/*"]
  permissions:
    deny: ["Bash(curl *)", "Read(.env)"]
  require:
    - { kind: hook, name: secret-scan }
```

**It checks and does not enforce.** It stops no agent on anybody's machine. For that, use the managed settings of the tool, such as
[those of Claude Code](https://code.claude.com/docs/en/settings).

| Rule                       | Level | Finds                                                                                             |
| -------------------------- | ----- | ------------------------------------------------------------------------------------------------- |
| `policy/mcp-server`        | error | An MCP server that is not in `allow`                                                              |
| `policy/permission`        | error | A forbidden permission that the agent has without being asked                                     |
| `policy/missing-component` | error | A required component that a tool of the repository lacks                                          |
| `policy/not-checked`       | info  | A part of the policy that cannot be checked for a tool                                            |
| `policy/looser-rule`       | info  | A rule that the repository sets lower than the [shared config](#one-policy-for-many-repositories) |

- **MCP servers** count by what they are, since a name is free to choose: `npm:<package>` and `pypi:<package>`, both also with `@<version>`,
  an address, or `command:<command line>` for all else. `*` stands for any text. An `npx` that also names another registry, runs a
  shell or gets `NODE_OPTIONS` is no longer just its package, and only `command:` can allow it. An empty list allows no server.
- **Permissions** are written as in the settings of Claude Code. A shared `deny` or `ask` rule for the same settles it, one in local settings
  does not. What Claude Code never asks for, such as reading a file, needs a `deny` rule. A finding names the place, not the rule, since rules
  may hold tokens. What cannot be said for a tool is `policy/not-checked`, with the reason.
  - **Codex** knows commands, `Bash(git push *)`, and `danger-full-access`, the sandbox switched off. A breach is an `allow` in
    `.codex/rules/*.rules`, or a config without a sandbox that the organization does not forbid. A shared `prefix_rule` with `prompt` or
    `forbidden` settles a command. Rules files are read, not run: one with more than plain rules is `policy/not-checked`.
  - **OpenCode** allows nearly everything without asking, so a forbidden permission needs a `deny` or `ask` rule under `permission` in `opencode.json`.
    The last rule that fits counts, those in the header of an agent after the others. Names of Claude Code and of OpenCode both work. Paths
    outside the repository, and paths for `Grep` and `Glob`, are `policy/not-checked`.
  - **Copilot CLI** takes no permissions from a repository, and those of a person are not read, so it is always `policy/not-checked`.
  - **Cursor** knows commands, `mcp__server__tool` and `insecure_none`, the sandbox switched off. A breach is an entry of `terminalAllowlist` or
    `mcpAllowlist` in `.cursor/permissions.json`, or that `type` in `.cursor/sandbox.json`. No file can forbid anything, and the Run Mode is set in the app, so without
    a breach it is `policy/not-checked`.
- **Required components** are `instruction`, `skill`, `agent`, `command`, `hook`, `mcpServer` or `plugin`, for every tool of the repository or those
  under `vendors: [claude-code]`. A hook is named by the script or program it starts. Local settings do not count.

An exception from `policy/mcp-server` names the package or address as `component`, one from `policy/permission` the allow rule of the settings, such as
`"Bash(curl https://docs.example/*)"`, or `"defaultMode: acceptEdits"`, for Codex `"prefix_rule: git push|pull"` or `"sandbox_mode: danger-full-access"`, for Cursor `"terminalAllowlist: curl"` or `"type: insecure_none"`, for OpenCode `"shell(curl *)"`, or the forbidden permission itself where the tool never asks.

**In a pull request** `dz report --base` goes by the rules, exceptions and policy of the base, so a change cannot excuse itself. What it changes
of them is listed apart and counts once it is merged. To let something new in, merge the exception first.

### One policy for many repositories

Keep the policy in the `.daedalyze/config.yaml` of a repository of its own, and name it with a full commit:

```yaml
extends: https://github.com/acme/harness-policy#7b787cd87a64076de0c893737e6bacd34e7d9b60
```

`dz policy update` loads that file with your git, shows the change and writes a copy to `.daedalyze/shared.yaml`. Commit both files: nothing else
uses the network, CI included. A branch or a tag is refused, since it can change. For a newer policy, change the commit and run the command again.

Only the sections `policy` and `lint` are taken over. The repository can add to them: a server must be in both lists, and forbidden
permissions and required components add up. A rule it sets lower is reported.

## Past sessions

`dz trace import` reads the logs of your past sessions, `dz coverage` says which components they used, and [`dz optimize`](#optimize)
turns that into a plan. The web UI and the IDEs can import new sessions by themselves when they open a repository, if you switch that on.

`dz coverage` calls a component never used from 5 sessions of its vendor on (`--min-sessions`), `dz optimize` proposes to remove it from 20 on.
Skills, agents and servers of your home directory count with `--user`.

<img src="assets/screens/cli-coverage.svg" alt="dz coverage: sessions, uses and the last use of every component" width="876">

## Optimize

`dz optimize` proposes what to remove, the largest saving first: skills, agents, commands and MCP servers that no
imported session used (from 20 sessions of the vendor on), and rules that another file brings into context anyway.
It needs no model and no network; run `dz trace import` first.

<img src="assets/screens/cli-optimize.svg" alt="dz optimize: three skills and an agent that none of 24 sessions used, and the tokens that removing each of them saves" width="876">

- Each proposal has its saving, what it is based on (`observed` in sessions or `computed` from the files) and its risk.
- The saving is the difference `dz budget` reports afterwards. The total is counted for all proposals together,
  so it can differ from their sum. Sizes that are not known, such as those of MCP servers, are not guessed.
- **Not proposed** lists what no session used but should not go on that ground alone, with the reason.
- **Only if you choose it** lists changes of when the model sees a text: a file of `.claude/rules` loaded only for work
  in the directories its rules name, and a long section without rules moved from an instruction to a new skill.
  `--apply` leaves them out unless `--only` names them. `--describe 6="..."` sets the description of the new skill.
- With fewer sessions than that it says how many a vendor has, and `dz coverage` shows what those used.
- `--only` and `--skip` pick proposals by number, name, `kind:name` or id, and can be repeated.
- `--verify` runs your scenarios as `dz run` does, once with the harness as it is and once with the plan, and compares the
  mean scores. It shows the cost and asks first; `--dry-run` only shows. `--runs`, `--scenario`, `--dataset`,
  `--max-cost` and `--yes` are those of `dz run`; `--tolerance 0.1` lets a score be a little lower. The exit code is 1
  when a scenario got worse and 2 when some could not be compared. With `--apply` nothing is written in either case.
- `--apply` shows the change and asks, or takes `--confirm <id>`, as `dz edit` does.

## Hints

`dz live`, `dz trace show`, the session page and the Live screen name what in a session is worth a second look: the same
part of a file read again, a call that keeps failing, an agent that is stuck, one result that takes a large part of the
context, calls that keep being denied, a hook that blocks most of its runs, a context full again soon after a compaction.
They are the same in all places and come from counts, sizes and digests, not from text.

The thresholds are in `.daedalyze/config.yaml`; `off` switches a hint off, and what is left out keeps its default:

```yaml
hints:
  reread: 3
  same_failure: 3
  stuck: 3
  heavy: { tokens: 20000, share: 0.2 }
  denied: 3
  hook_blocks: { count: 3, share: 0.5 }
  refilled: 15
```

## Trends

`dz trends` shows your imported sessions week by week: tokens at start, failed and denied tool calls, compactions and used components, for each
vendor on its own. Below are the commits that changed its harness. `--weeks` takes up to 52 weeks, 12 without it.

`dz trends --commit <ref>` puts up to 20 sessions before the commit next to up to 20 after it.

- It says what differs after a commit, not why. It also names what else changed between these sessions: the model, the version of the tool,
  other commits to the harness. To know whether a change of the harness helps, run the same tasks on both: `dz run --base <ref>`.
- Under five sessions a week or a side is marked **few**: one long session can move its values.
- A merge counts as one commit, at the time of the merge. Changes you did not commit and your personal files leave no mark.
- Import new sessions first with `dz trace import`. Sessions of Cursor are not read, so they have no trends.

## Budget

`dz budget` lists what each agent has in its context at session start, the largest first: its place, tokens and share.

<img src="assets/screens/cli-budget.svg" alt="dz budget: 774 tokens at session start of the main agent, by component, with the instructions as the largest part" width="876">

- A share is of the tokens your harness puts there, not of the window of the model: the files do not say how large that is. The prompt of the
  tool itself is not counted either.
- The size of the tool schemas of MCP servers is known only to a running server. Without it they get `?` and are in no share.
- `--measure-mcp` asks the servers that the files of the repository configure. It first shows what it starts or connects to and which variables go
  along, then asks; `--yes` skips the question. A program runs with your rights, not in a sandbox. No tool is called, and after the answer
  or a minute it is stopped.
- The size stays known, with its date, until the config of the server changes. Measure again after an update of the server. Where the agent loads
  schemas on demand, as Claude Code does without `alwaysLoad`, only the names of the tools count.
- Not asked, with the reason: servers from your home directory and of plugins, and those that need a header, a file with variables (`envFile`) or a login in the browser.
- Context and the page of a component show the same shares, and `--format json` has them as `share` (0 to 1) and `rank`.

## Several repositories

`dz overview ~/work/shop ~/work/billing` shows a line for each repository: the tools it is set up for, tokens at start and findings by level. Below it are crossed
budgets, and components of the same kind and name whose content differs:

```
skill deploy: text
  A  shop (.claude/skills/deploy/SKILL.md)
  A  docs (.agents/skills/deploy/SKILL.md)
  B  billing (.claude/skills/deploy/SKILL.md)
```

- It says that copies differ, not which one is right or older. The same name may also be two different things.
- It takes directories on this machine and clones nothing. For all in a directory: `dz overview ~/work/*/`, in PowerShell `dz overview C:\work\*`.
- Each repository is judged by its own `.daedalyze/config.yaml`, so the numbers are those of `dz lint` and `dz budget` there.
- Compared are the text, the files next to a `SKILL.md` and the settings; of environment variables and headers only the names. Repositories for
  different tools are compared by text alone, because each tool has its own format of settings.
- Not compared: `CLAUDE.md`, `AGENTS.md` and the like, which every repository writes for itself, hooks, which have no names, and personal files.
- A repository that cannot be read gets a line with the reason. The others are shown, and the exit code is 2. Findings do not change the exit code.
- `--format json` gives the same for a dashboard of your own.

## Doctor

`dz doctor` checks what the other commands need: Node.js, `.daedalyze/config.yaml`, the harness, the stores, the session
logs, the CLI that answers model calls, Docker with the sandbox image, and the credentials of each vendor.

- Each line is `ok`, `warning` or `problem`; the last two say what to do. What only `dz run` or a model call needs is a
  warning.
- The exit code is 1 with a problem and 0 with warnings alone.
- It changes nothing, uses no network and starts no vendor CLI. Of a key it says that it is set, never its value; whether
  the key works only shows in a run.
- `--store` and `--run-store` name other files to check.
- For each vendor it says where the files of the user are read from, and why: the usual directory, `--home`, or the variable of the vendor
  (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `COPILOT_HOME`). A variable that names no directory is a warning.

### A session in other tools

`dz trace export <id> --out session.json` writes an imported session as OpenTelemetry traces (OTLP in JSON), which tools for traces can
read. Nothing is sent: you load the file yourself.

- The session is one trace. Agents, model calls and tool calls are spans; a subagent is below the call that started it. Prompts, hooks,
  compactions and errors are events on the span they belong to.
- Names follow the GenAI semantic conventions of OpenTelemetry, release 0.1.0. What they have no name for starts with `daedalyze.`.
- The file has no texts, commands, messages or paths. It has the names of models, tools, agents, skills and MCP servers, sizes and tokens.
- What the log does not tell is not filled in. Claude Code and Codex do not log how long a model call took, so such a span has no length, and no log
  names the provider. A call without a result has `daedalyze.tool.unfinished`.
- The same session gives the same ids, so a second export does not become a second trace where the tool goes by ids.
- `--out -` writes to standard output. Only an earlier export is written over.

### Compare two machines

"The agent follows the rule for me, but not for you." The repository is the same, so the difference is on the machines:

1. One of you runs `dz snapshot --user --out ann.json` in the repository and passes the file on.
2. The other runs `dz doctor --user --against ann.json` in the same repository.

```
Compared with the snapshot of 2026-12-26 (linux, Daedalyze 0.4.0). 3 differences.
  1. Claude Code skill deploy (project) is overridden in the file by Claude Code skill deploy (user), not here
  2. Claude Code model: sonnet (user) here, opus (user) in the file
  3. Claude Code instruction ~/.claude/CLAUDE.md (user) is only here: loaded always, ~6 tokens
```

- First come another commit and harness files that are not committed, then overridden components, another model, permission mode or permission
  rules, other versions, missing
  components and those with another text or other settings. The exit code is 1 with differences.
- Without `--user` on both sides your settings outside the repository are not compared, and the output says so.
- The file has names, sizes and digests, no texts and no paths of your machine. Of the settings it has the values of the model and the
  permission mode only; permission rules are digests, so the output says how many are only on one side and from which layer, not which.
  `dz snapshot` shows the names of your own components and these values before it writes; `--hide-personal` puts numbers in place of
  the names and leaves out the values of your settings.
- The version of a vendor CLI is that of the newest imported session, so run `dz trace import` first.
- The model and the permissions are those the files give. What you choose for one session, by an option or a variable, is in no file. For Copilot
  CLI only its settings count, not what you have approved. For Cursor only `permissions.json` and `sandbox.json` count, not what is set in the app.
  For your own harness nothing is known, and the output says so.
- A file of Daedalyze 0.4.1 or older has no model and no permissions. It is still read, and the output says what was not compared.
- A difference is a fact, no proof of why an agent acted otherwise.

## Common options

| Option           | Meaning                                                                 |
| ---------------- | ----------------------------------------------------------------------- |
| `--launch <dir>` | The directory the vendor CLI starts in; it decides what loads at start  |
| `--user`         | Also read the user layer and the managed layer of this machine          |
| `--home <dir>`   | Another home directory for the user layer; leaves the managed layer out |
| `--format json`  | Machine-readable output, versioned by `formatVersion`                   |

## How fast it counts

Every size that `dz` shows rests on counting tokens, so that has to be quick. Up to 0.6.2 `dz` counted with
[js-tiktoken](https://github.com/dqbd/tiktoken). Since 0.6.3 it has a counter of its own, in TypeScript: the same numbers, about 35 times sooner. A
long line of `─`, or Chinese text without punctuation, no longer holds it up for seconds.

<img src="assets/screens/token-bench.svg" alt="Counting 214,198 tokens takes js-tiktoken 2.2 s, the counter in TypeScript 65 ms and the same algorithm in Blood 43 ms. For a word of 20,000 letters it is 17 s, 3.7 ms and 1.5 ms" width="880">

- **Most of the gain is the algorithm.** js-tiktoken looks through all pairs of a word again after each merge; a heap knows the next one.
- **The same in [Blood](https://github.com/anomalyco/blood)**, a new language, compiled to 10 KB of WebAssembly, merges 2.4 times as fast again. It is an
  experiment and off by default: [`DAEDALYZE_TOKENS=blood`](#experimental-the-token-counter-in-blood) switches it on.
- **The numbers are the same.** All three agree on over 500,000 random texts, and the tests compare them on every change.

<details>
<summary>The numbers as a table, and how they were measured</summary>
<br>

| Counter               | The docs, 0.96 MB | With loading, once | A line of 2,000 `─` | A word of 20,000 letters |
| --------------------- | ----------------: | -----------------: | ------------------: | -----------------------: |
| js-tiktoken 1.0.21    |             2.2 s |              2.6 s |               2.1 s |                     17 s |
| TypeScript            |             65 ms |             141 ms |             0.84 ms |                   3.7 ms |
| Blood 0.0.30, in Wasm |             43 ms |             122 ms |             0.33 ms |                   1.5 ms |

One desktop computer with Windows and Node.js 22.21, on 2027-01-02. The text is the Markdown in `docs/` of version 0.6.2. TypeScript and Blood are medians of five processes;
js-tiktoken ran in one, and the long words only once. A whole command does more than count, so it gains less.
`pnpm bench:tokens` in this repository measures it on your machine and draws the picture again.

</details>

## Experimental: the token counter in Blood

```sh
DAEDALYZE_TOKENS=blood dz scan          # PowerShell: $env:DAEDALYZE_TOKENS = "blood"; dz scan
```

- The local estimate is then counted by a small WebAssembly module written in [Blood](https://github.com/anomalyco/blood). The numbers are the
  same, and it takes about a third less time than the usual counter ([measured](#how-fast-it-counts)). On a small harness you will not notice.
- It works for every command that counts locally. `--tokens api` is not affected.
- The module comes compiled, so you need nothing else. It cannot reach files or the network: it only gets the text to count.
- If it fails, `dz` says so once on stderr and goes on with the usual counter.
- Blood is an early language that changes a lot, so this may change or go away in any version. Please
  [tell us](https://github.com/naruhin/daedalyze/issues) when something is wrong with it.

## Exit codes

| Code | Meaning                                                                       |
| ---- | ----------------------------------------------------------------------------- |
| 0    | ok                                                                            |
| 1    | findings or failing scenarios                                                 |
| 2    | partial: a cost limit or Ctrl+C stopped a run, or something could not be read |
| 3    | configuration or usage error                                                  |

`dz launch` gives back the exit code of the CLI it started.

## Screens of the web UI

The same UI opens with `dz ui`, in the VS Code extension and in the JetBrains plugin. `dz ui` uses the same port
for a repository every time, so that the browser keeps your settings; if the port is taken, it picks a free one.

The screens are in four groups: **Context**, **Structure** (Structure, Usage map, Vendors), **Sessions**
(Sessions, Live, Trends) and **Tests** (Tests, Rules). `?` opens the help: first steps, a glossary and the keys. Words with a
dotted underline explain themselves on a click.

<img src="assets/screens/context.png" alt="The Context screen: what matters now, a bar of the items the main agent loads with a skill marked as dead weight, budget limits and the fix queue" width="900">

The address keeps the screen with its filters and view, so a link or a reload brings back what you saw. A click with
Ctrl or Cmd opens it in a new tab.

`dz ui` and `dz serve` watch the files the harness is made of, imports and scenarios included. After a change the
screens refresh in place and a note says what happened: "CLAUDE.md changed, +320 tokens at start". While a
config is broken, the last good state stays and the UI says what is wrong. `--no-watch` switches this off;
Reload reads the files at any time.

- With `--tokens api` nothing is watched unless you add `--watch`: every save would send the changed text to
  the provider to be counted.
- With `--stdio` nothing is watched either: the editors watch the files themselves.

- **Context**: what matters now, what each agent carries at session start and what of it is used, and the
  Fix queue. **Fix…** and **Remove…** show the change of the files and write it once you confirm. **Set one** or
  **Change** beside the token limit writes `budgets` in the config. Many small items stand in the bar as one group.
- **Structure**: the whole harness as a graph folded into groups: vendor, kind, folders. Open a
  group to see what is inside. It draws what each agent loads, may invoke and may delegate to,
  plugins and file references. Orange links were used in the sessions, blue ones are set by the
  config, dashed grey ones are only possible. A group of more than 12 opens as a list in columns; the filter of the outline finds a
  component by name or path; `+`, `-` and `0` zoom. A node stays where you drag it, or move it with the
  arrow buttons in its details; **Save layout** keeps the places in `.daedalyze/layout.json` for
  everyone who works in the repository. Drag a tile of the shelf **Add** (agent, skill, command,
  instruction, hook, MCP server) onto a vendor to create it there, or click it; drag the arrow of a
  skill or agent to another agent to hand work on. Each shows the change of the files first.
- **Usage map**: agents, components in the same groups, sessions. Wires and rows are coloured from
  blue to red by the tokens they put into contexts, or by uses. Dashed wires are dead weight. Of many agents
  the twelve that carry most are drawn; **Draw all** adds the rest.
- **Sessions**: the imported sessions, and a page for each one.
- **Trends**: a chart for each value of the sessions by week, or a table, with a mark for each commit that changed the harness. Choose a
  commit to compare the sessions before and after it: [what the numbers mean](#trends).
- **Vendors**: what differs between the vendors configured in the repository. Shown only if there are two.
  Seven or more components in a row that only one vendor has are one line until you open them.
- **Tests** and **Rules**: scenarios, runs and the status of each rule, with the commands to copy. **Run** starts the chosen scenarios
  once you confirm the plan and the cost limit: [how it works](TESTING.md).
- **Live**: a session running now on the graph of its harness: every call as it is logged, nodes
  that grow with the tokens they add, failures and denials, a feed and what the context is made of.
  It only reads the log and stores nothing. **Notify me** has a switch for each event: a session waits for
  you, ended, may be stuck, is close to a compaction; Codex does not say when it needs a permission. An ended session can be replayed with pause, rewind and
  speed.

In the browser a click on a file copies its path. To open files instead, choose an editor under
Settings → Open files in (VS Code, Cursor, Windsurf, Zed, a JetBrains IDE).

### Structure, Usage map, Session and Vendors

<img src="assets/screens/structure.png" alt="The Structure screen: agents, skills, hooks, instructions and MCP servers of Claude Code and Codex as a graph" width="900">

<img src="assets/screens/usage-map.png" alt="The Usage map: wires from agents to components to sessions, coloured from blue to red by tokens" width="900">

<img src="assets/screens/session.png" alt="The page of one session: a summary, key moments and a timeline of the context" width="900">

<img src="assets/screens/vendors.png" alt="The Vendors screen: components of Claude Code and Codex side by side" width="900">

### Watch a session, or replay it

**Live** follows a running session of Claude Code, Codex, Copilot CLI or OpenCode on the graph of its harness: every call,
failure and denial, and the tokens each one added. Past sessions can be replayed with pause, rewind and speed.
It only reads the log and stores nothing.

- **Signals**: a session that waits for you, a call that runs far longer than usual, calls that keep failing, a context
  close to a compaction. **Notify me** tells you while you look elsewhere, with a switch for each event, in the browser, in
  VS Code and in JetBrains IDEs.
- **Hints**: files read again, results that fill the context, hooks that block most of their runs. They are on the page
  of a past session too.
- **As much as you want to see**: everything, what is in use, what is used a lot, or only the few components that do
  most of the work.
- **A map of running sessions**, each with the tools, skills and subagents it has called. You see at a glance who works,
  who waits for your answer and who was left an hour ago.
- **17 looks**, and [a way to make your own](LOOKS.md): `/look-create` in a clone of this repository.

<a href="https://naruhin.github.io/daedalyze/demo/?route=live&amp;vendor=claude-code&amp;session=demo"><img src="assets/screens/live.gif" alt="The Live screen: the main agent, its tools, skills and a subagent on a map, next to a feed with the tokens of each call" width="700"></a>

In the terminal: `dz live`. To start a session with it: `dz launch claude-code --live`, see [Launching](#launching).
