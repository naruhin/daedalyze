# Describing a custom harness

A harness that no vendor defines, such as a `.ai/` directory of your own, is described in
`.daedalyze/config.yaml`. Each entry of `sources` with `adapter: custom` is shown as a vendor named by its
`id`. Files are only read; hooks, scripts and generators are never run.

`dz lint` says what a source leaves out (`sources/*`): a glob without files, metadata that cannot be read,
a link that is not followed. `dz scan` shows what was found.

Ready configs for eight layouts are in [Examples by layout](custom-harness-examples.md).

## Markdown files with frontmatter

```yaml
sources:
  - adapter: custom
    id: team
    root: .ai # globs are relative to it; inside the repository, or `~/...` (see below)
    entities:
      agent:
        files: ["agents/*.md"]
        exclude: ["agents/README.md"]
        fields: { description: role, model: meta.model } # IR field: your field
        rules: constraints # a list of strings, each one becomes a rule
        edges: { canInvoke: skills, references: reads } # lists of names or paths
      skill:
        files: ["skills/*/SKILL.md"]
      instruction:
        files: ["policies/*.md"]
      document:
        - { files: ["context/*.md"], docKind: context }
        - { files: ["knowledge/**/*.md"], docKind: knowledge }
```

- Kinds: `agent`, `skill`, `command`, `instruction`, `document`, `hook`, `mcpServer`.
- Fields: `name`, `description`, `status`, `triggers`, `tools`, `model`; for hooks and MCP servers also
  `event`, `matcher`, `command`, `args`, `url`. A field without a mapping is read under its own name.
- Edges: `canInvoke` (skills, commands), `canDelegate` (agents), `canUse` (MCP servers), `references`.

## YAML, TOML and JSON files

One component per file needs nothing special:

```yaml
agent:
  files: ["agents/*.{yaml,toml,json}"]
```

Several components in one file need `entries`, the field that lists them. It holds a list, or a map with
the names as keys; `.` is the top level of the file. Several kinds can read the same file:

```yaml
agent:
  files: [harness.yaml]
  entries: agents
skill:
  files: [harness.yaml]
  entries: catalog.skills
```

JSON may have comments. TOML gives no positions, so its components point at the whole file. An `instruction`
or `document` in one of these formats is taken as a plain file unless `fields`, `entries`, `rules` or
`edges` is set.

## Hooks and MCP servers

```yaml
hook:
  files: [hooks.json] # read from `hooks`, unless `entries` says otherwise
mcpServer:
  files: [mcp.json] # read from `mcpServers`
```

Hooks are a list with an `event` in each entry, or a map `event -> entries`. An entry is a command, a set of
fields, or a group `{ matcher, hooks: [...] }`. The security rules of `dz lint` check them.
A relative path of a script may start from the root of the repository, the `root` of the source or the
directory of the file with the hook; it is reported as missing when it is in none of them.

They are not part of the context: only the vendor files made from them take effect.

## Who uses it

```yaml
- adapter: custom
  id: team
  root: .ai
  usedBy: [claude-code, codex] # optional
```

No tool loads such files by itself: its agent reads them when something points there. `dz budget` shows that for
every tool under "read only when a link is followed", with the size of each file and what leads to it, and does
not add it to the size at start. A file that a hook prints when a session starts (`cat .ai/policies/style.md`) is in
the context, so it is counted at start.

`usedBy` limits this to the tools you name. It also tells `dz coverage` in whose sessions to look for a file that
nobody opened; without it, all sessions count. `dz lint` reports a name that is unknown or has no files here. A tool
without an adapter, such as `usedBy: [windsurf]`, may load the files by itself, so they are not called unused.

## A harness in your home directory

```yaml
- adapter: custom
  id: mine
  root: ~/.ai
  entities:
    agent: { files: ["agents/*.md"] }
    instruction: { files: ["policies/*.md"] }
```

It is read only when both are true: the config names it, and your personal files are read too (`--user`, or the
setting in the UI and the IDE). Without that `dz lint` says that it was left out (`sources/home-not-read`). A `~/.ai`
that no config names is never looked at.

- `root` names a directory in the home directory, not the home directory itself. Places of keys and private data
  (`~/.ssh`, `~/.aws`, `~/.codex/sessions`, ...) are refused, also behind a link.
- A path to it counts when it is written as `~/.ai/...` or `$HOME/.ai/...`: in the repository, in your own
  `~/.claude/CLAUDE.md` or `~/.codex/AGENTS.md`, or in a hook.
- The config is shared and your home directory is not. On a machine without `~/.ai` you get a note, not an error.
- Other repositories may use it as well, so a component that nothing points at here is a note. Nothing in the home
  directory is ever changed.

## Limits

- A harness written in code (LangGraph, an agent SDK) cannot be described.
- `root` and links that lead outside the repository are not read, except for a declared `~/...`. The same holds for
  the home directory: `~/.ai` as a link to another disk is not followed.
- A file that a vendor has in its own layout too, as with `root: .claude`, is counted once, as the vendor's.
  `dz lint` says so (`sources/shared-files`). A file that `CLAUDE.md` only imports with `@` stays in the source.
- What a hook prints is told from its command: `cat .ai/policies/style.md` points at the file. What a script prints
  is not known, and `dz lint` says that instead of calling a component unused.
