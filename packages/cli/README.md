# Daedalyze CLI

See, measure, lint and test the agent harness of a repository — instructions, rules, skills, agents,
hooks and MCP servers of Claude Code, Codex and GitHub Copilot CLI — and connect it with what past
sessions actually used. The files of Cursor are read too.

```sh
npm install -g @daedalyze/cli     # Node 22.15 or later; commands: daedalyze, or dz for short

dz                      # start screen: the harness at a glance, what matters now, the next command
dz doctor               # is everything ready: Node.js, config, stores, logs, Docker, credentials; what to do if not
dz scan                 # components by vendor, layer and load mode, with token estimates
dz lint                 # static findings; --format text|json|sarif; --fix for the fixes that need no decision
dz budget               # what every agent loads at session start; --base main for the change
dz drift                # components that differ between the vendors of the repository
dz optimize             # what to remove so that sessions start with fewer tokens; --apply writes it once you confirm
dz init --blueprint chain   # start with agents that plan, build and review, and scenarios to test them
dz new skill my-skill   # create a skill, agent, command, instruction, hook or MCP server for the vendors of the repository
dz launch --without <component>   # try a session without it, in a git worktree
dz handoff <component> <agent>   # a step in its text that hands work to an agent
dz transfer <component> --to codex   # carry it over to another vendor: names what is lost, shows the change
dz edit <component>     # change or remove a component: shows the change, writes it once you confirm
dz trace import         # import local session logs (sizes and digests only, never prompt text)
dz coverage             # which components the sessions used, and which never
dz trends               # past sessions week by week, and before and after a commit that changed the harness
dz overview ~/work/*/   # several repositories in one table
dz launch --live        # check the harness, start claude, codex or copilot in this terminal, open Live next to it
dz live                 # follow a running session: calls, agents and tokens as they come
dz report --base main   # lint, budget change and drift for a pull request (Markdown, JSON, SARIF)
dz ui                   # the web UI in your browser, on 127.0.0.1
dz dataset validate     # check the scenarios in .daedalyze/scenarios
dz run --dry-run        # plan and cost estimate of running the scenarios
dz run                  # run them with the real vendor CLI in Docker and grade them; --model twice compares models
dz prove my-skill       # does it help? The same cases with it and without it, and a verdict
```

Only `dz run`, `dz prove`, `dz optimize --verify`, `dz dataset generate`, `dz rules suggest` and **Run** on the Tests screen of the web UI call a model. Each first
shows what it will do and send, and asks for confirmation. The first three and the Tests screen start the vendor CLI in a Docker sandbox on a
copy of the repository. Token counts
are a local estimate unless you ask for `--tokens api`, which sends the counted files to the
Anthropic count-tokens endpoint.

Only `dz init`, `dz new`, `dz handoff`, `dz transfer`, `dz edit`, `dz lint --fix`, `dz optimize --apply`, and Fix, New component, Hand work to and Copy to in the web UI change the harness: they show
the change and write it once you confirm. Apart from these runs, Daedalyze never runs the hooks of the repository it analyses, and it
never runs its MCP servers. The exception is `dz launch`: it starts the vendor CLI on your machine, as you would, and asks
before the first start in a repository. Imported sessions stay in your user cache directory, run results in
your user data directory.

Source, issues and documentation: <https://github.com/naruhin/daedalyze>.

License: Apache-2.0.
