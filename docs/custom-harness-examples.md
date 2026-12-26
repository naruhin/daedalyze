# Custom harness: examples by layout

Pick the layout closest to yours, copy its `.daedalyze/config.yaml` and change the paths. What each field means is in
[Describing a custom harness](custom-harness.md). The files of every example are in
[`fixtures/custom-examples`](../fixtures/custom-examples); tests read them, so the configs here work as they are.

Then run `dz scan` to see what was found, and `dz lint` for what was left out.

## A directory of its own, for several tools

Markdown files in `.ai/`. `CLAUDE.md` and `AGENTS.md` only say where to look.

```text
.ai/agents/reviewer.md
.ai/policies/style.md
.ai/skills/release-notes/SKILL.md
AGENTS.md
CLAUDE.md
```

```yaml
# neutral-directory
sources:
  - adapter: custom
    id: team
    root: .ai
    entities:
      agent:
        files: ["agents/*.md"]
        edges: { canInvoke: skills, references: reads }
      skill:
        files: ["skills/*/SKILL.md"]
      instruction:
        files: ["policies/*.md"]
```

## Everything in one file

Agents, skills, hooks and MCP servers are lists or maps in one YAML file (TOML and JSON work the same way).

```text
.team/harness.yaml
CLAUDE.md
scripts/check.sh
```

```yaml
# one-file
sources:
  - adapter: custom
    id: team
    root: .team
    entities:
      agent:
        files: [harness.yaml]
        entries: agents
        fields: { description: role }
        edges: { canInvoke: skills }
      skill:
        files: [harness.yaml]
        entries: skills
      hook:
        files: [harness.yaml] # read from `hooks`
      mcpServer:
        files: [harness.yaml]
        entries: servers
```

## A source and the copies made from it

A script writes the files of the vendors. `dz drift` shows where a copy is behind; the script is never run.

```text
.ai/agents/reviewer.md
.ai/skills/release-notes/SKILL.md
.claude/agents/reviewer.md
.claude/skills/release-notes/SKILL.md
CLAUDE.md
```

```yaml
# generated-copies
sources:
  - adapter: custom
    id: source # the originals; the copies in .claude/ belong to claude-code
    root: .ai
    entities:
      agent:
        files: ["agents/*.md"]
      skill:
        files: ["skills/*/SKILL.md"]
```

## A harness in every package

One source for all packages. Two agents of the same name are told apart by their path.

```text
.ai/policies/style.md
CLAUDE.md
apps/api/.ai/agents/reviewer.md
apps/api/CLAUDE.md
apps/web/.ai/agents/reviewer.md
apps/web/CLAUDE.md
```

```yaml
# monorepo
sources:
  - adapter: custom
    id: team
    root: . # every .ai/ of the repository, names are told apart by path
    entities:
      agent:
        files: ["**/.ai/agents/*.md"]
      instruction:
        files: ["**/.ai/policies/*.md"]
```

## Files that a hook prints

`.claude/settings.json` has a `SessionStart` hook with `cat "$CLAUDE_PROJECT_DIR"/.ai/policies/*.md`. These files count
as part of every session start.

```text
.ai/policies/style.md
.claude/settings.json
```

```yaml
# printed-by-a-hook
sources:
  - adapter: custom
    id: team
    root: .ai
    usedBy: [claude-code]
    entities:
      instruction:
        files: ["policies/*.md"]
```

## Plain prompts with an index

`index.yaml` gives short names to paths. A file without a `name` is called as its file.

```text
AGENTS.md
prompts/index.yaml
prompts/shared/words-of-the-domain.md
prompts/tasks/explain.md
```

```yaml
# prompts-with-an-index
sources:
  - adapter: custom
    id: prompts
    root: prompts
    index: { file: index.yaml, entries: prompts } # short names for the paths
    entities:
      command:
        files: ["tasks/*.md"]
        edges: { references: uses }
      document:
        files: ["shared/*.md"]
        docKind: reference
```

## A tool that Daedalyze does not read

The files of Windsurf, Cline or Roo Code, described as a source. Rules are checked and compared with other tools; what is
in the context at start is not known, so nothing is counted, and `dz lint` says so.

```text
.windsurf/rules/style.md
```

```yaml
# tool-without-an-adapter
sources:
  - adapter: custom
    id: windsurf-files
    root: .windsurf
    usedBy: [windsurf] # not read by Daedalyze itself
    entities:
      instruction:
        files: ["rules/**/*.md"]
```

## A harness in the home directory

Yours alone, for all repositories. `~/.claude/CLAUDE.md` may point at it as well.

```text
CLAUDE.md
~/.ai/agents/reviewer.md
~/.ai/policies/style.md
~/.claude/CLAUDE.md
```

```yaml
# home-directory
sources:
  - adapter: custom
    id: mine
    root: ~/.ai # read only together with your personal files (--user)
    entities:
      agent:
        files: ["agents/*.md"]
      instruction:
        files: ["policies/*.md"]
```

## What cannot be described

A harness written in code, such as LangGraph or an agent SDK: its prompts and agents exist only when it runs, and nothing
of a repository is run.
