# Commands and screens

`daedalyze` and `dz` are the same command. `dz <command> --help` lists every option.

```sh
# See and measure
dz scan   [path]             # inventory by vendor, kind and load mode, with token estimates
dz lint   [path]             # static findings; --format text|json|sarif, --fail-on error|warn|info|never
dz budget [path]             # context at session start for the main agent and every agent
dz budget [path] --base main # change against a git ref, per vendor, agent and component
dz drift  [path]             # components that differ between the vendors; --all, --fail-on
dz graph  [path]             # --format json|dot|mermaid, --rules to include rule nodes

# Past sessions
dz trace import [path]       # import Claude Code and Codex session logs of the repository
dz trace list [path]         # imported sessions, newest first
dz trace show <id> [path]    # timeline of one session
dz coverage [path]           # which components the sessions used; unknown components

# Running sessions (Claude Code)
dz live [path] --list        # sessions running now in the repository
dz live [path]               # follow one: tools, skills, agents, hooks and tokens as they come
dz live [path] --new         # wait for the next session; --session <id> picks a running one

# Test
dz dataset validate [path]           # check scenario files against the format and the harness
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
dz run [path] --ablate <component>   # also run them without a skill, rule, agent, hook...
dz coverage [path] --source runs     # scenario × component over stored runs; vendor scores
dz runs [path]                       # stored batches of runs
dz runs compare [path]               # did a repeat run give the same scores? --tolerance 0.25

# Serve and report
dz serve [path]              # local server: HTTP and WebSocket on 127.0.0.1, or --stdio
dz ui [path]                 # the same server, opens the web UI
dz report [path] --base main # lint, budget change and drift for a pull request; markdown|json, --sarif
```

## Common options

| Option           | Meaning                                                                 |
| ---------------- | ----------------------------------------------------------------------- |
| `--launch <dir>` | The directory the vendor CLI starts in; it decides what loads at start  |
| `--user`         | Also read the user layer and the managed layer of this machine          |
| `--home <dir>`   | Another home directory for the user layer; leaves the managed layer out |
| `--format json`  | Machine-readable output, versioned by `formatVersion`                   |

## Exit codes

| Code | Meaning                                          |
| ---- | ------------------------------------------------ |
| 0    | ok                                               |
| 1    | findings or failing scenarios                    |
| 2    | a partial run: a cost limit or Ctrl+C stopped it |
| 3    | configuration or usage error                     |

## Screens of the web UI

The same UI opens with `dz ui`, in the VS Code extension and in the JetBrains plugin.

- **Context**: what each agent carries at session start and what of it is used.
- **Structure**: the whole harness as a graph folded into groups: vendor, kind, folders. Open a
  group to see what is inside. It draws what each agent loads, may invoke and may delegate to,
  plugins and file references. Orange links were used in the sessions, blue ones are set by the
  config, dashed grey ones are only possible.
- **Usage map**: agents, components in the same groups, sessions. Wires and rows are coloured from
  blue to red by the tokens they put into contexts, or by uses. Dashed wires are dead weight.
- **Sessions**: the imported sessions, and a page for each one.
- **Vendors**: what differs between the vendors configured in the repository.
- **Tests** and **Rules**: scenarios, runs and the status of each rule, with the commands to copy.
- **Live**: a session running now on the graph of its harness: every call as it is logged, nodes
  that grow with the tokens they add, failures and denials, a feed and what the context is made of.
  It only reads the log and stores nothing. An ended session can be replayed with pause, rewind and
  speed.

In the browser a click on a file copies its path. To open files instead, choose an editor under
Settings → Open files in (VS Code, Cursor, Windsurf, Zed, a JetBrains IDE).
