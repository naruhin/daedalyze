# Phase 0 tasks after the first run on a real harness

Put this in `docs/TASKS.md`. Each task is done in a separate agent session and ends with a
green `pnpm check`. Before starting, the agent reads `docs/SPEC.md`, `README.md` and this file.

## Status

| Task                                     | State (2026-12-20)                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1. IR 0.2.0                              | Done. `scope` was also moved to the common node fields (nested skills need it)                                            |
| 2. Workspace roots and the user layer    | Done for Claude Code; for Codex, launch directory semantics without the user layer. Differences from the plan are in SPEC |
| 3. The `custom` adapter                  | Done, `linkReferences` is in `adapter-kit`                                                                                |
| 4. Rule selection                        | Done; an imperative mood signal was added to the markers, see "Rule selection" in SPEC                                    |
| After the four tasks, step 2 (`scan.ts`) | Done                                                                                                                      |
| After the four tasks, steps 1 and 3      | Waiting for the real workspace: add the config and repeat the run                                                         |

## What the run showed

On a real workspace the Claude Code adapter found 3 instructions, 4 hooks and 6 MCP servers, and not
a single agent or skill. The reasons:

1. **The harness is in a neutral layout**, not in a vendor's format: a `.ai/` directory with
   `agents/*.md`, `skills/*.md`, `policies/`, `context/`, `references/`, `knowledge/` and an
   `_index.yaml` manifest. The vendor files (`CLAUDE.md`, `AGENTS.md`) are generated from the manifest
   and only point to `.ai/`.
2. **The contents of `.ai/` enter the context by instruction**: `CLAUDE.md` tells the model to read
   a file ("Always read", a "task type → files" table). This is neither `always` nor `on-invoke`:
   loading depends on whether the model complied.
3. **The workspace consists of several repositories** with their own `.claude/` in nested directories.
4. **The user layer** (`~/.claude`: skills, plugins, settings.json) is not read.
5. **Any list item counts as a rule**: 82 "rules" from three files, most of them reference items
   like `**Stack**: ...`.

Entities of the neutral layout have richer frontmatter than the vendor's:

- agent: `name`, `role`, `status` (`active`, `proposed`, `deprecated`), `owns`, `reads`, `skills`,
  `constraints`, `escalates_to`, `invoked_by`;
- skill: `name`, `summary`, `applies_to_agents`, `task_types`, `trigger_phrases`, `inputs`,
  `outputs`, `preconditions`, `safety_flags`, `related_skills`.

These fields give explicit edges between nodes, with no guessing.

## Task 1. IR 0.2.0

Changes in `packages/ir`:

- `NodeKind` gets `document`: a knowledge, context or reference file. The node is `DocumentNode` with
  an optional `docKind: string` (the adapter sets the value: `context`, `reference`, `knowledge`).
- `EdgeType` gets `references`: the node refers to the file of another node.
- `LoadMode` gets `instructed`: the content enters the context only if the model follows the
  instruction to read the file. Document the difference from `on-invoke` in a comment on the schema.
- `AgentNode` gets `status?: "active" | "proposed" | "deprecated"`.
- `SkillNode` gets `triggers?: string[]`.
- `IR_SCHEMA_VERSION` becomes `0.2.0`.

Related work:

- `defaultResolveContext` does not include `instructed` nodes in any phase. Add a function
  `instructedBy(ir, nodeId)` to `adapter-kit` that returns the nodes with a `references` edge
  to the given node.
- `pnpm schema`, `pnpm test:update`, review the diff of the golden files.
- Update the section "Data model: Harness IR" in `docs/SPEC.md`.

Done when: the `ir` tests cover the new kinds and the new mode; the old golden files changed only in
`schemaVersion`.

## Task 2. Workspace roots and the user layer

Before implementing, check against the current Claude Code and Codex documentation how exactly the
vendor handles nested configuration directories and where it reads the user layer from. Record
differences from the description below in `docs/SPEC.md` instead of bending the code to fit it.

- `adapter-kit`: `discoverRoots(repo)` returns the repo-relative directories with signs of a harness
  (`.claude/`, `.codex/`, `.agents/`, `.opencode/`, `CLAUDE.md`, `AGENTS.md`), skipping
  ignored directories.
- `RepoRef` gets `launchDir?: string` (repo-relative, the root by default) and
  `homeDir?: string` (the user's home directory by default; replaced in tests).
- The Claude Code adapter reads `.claude/` of the launch directory as it does now, and adds `.claude/`
  of nested roots with `load: "conditional"` and `scope.paths: ["<dir>/**"]`.
- The `user` layer: when `layers` contains `user`, the adapter reads instructions, skills,
  agents, commands and the hooks from `settings.json` from `homeDir`. At this step plugins are only
  listed as `plugin` nodes, without parsing their contents. `source.file` of such nodes starts with `~/`.
- The conformance suite can check that files with the `~/` prefix exist, through `homeDir`.
- Never read `.credentials.json`, `history.jsonl`, or the `projects/` and `sessions/` directories.

The fixture `fixtures/workspace`: a root `CLAUDE.md`, two nested projects (one with its own
`.claude/skills`), a fake home directory `home/.claude` with a skill and `settings.json`.

Done when: nested skills and `user` layer nodes are found on the fixture; changing `launchDir` changes
`load` of the nested project's instructions and skills.

## Task 3. The `custom` adapter

A new package `packages/adapter-custom`: it builds the IR from an arbitrary layout described in
`.daedalyze/config.yaml` of the parsed repository. The config schema is written in Zod.

An example config for the layout from the run:

```yaml
sources:
  - adapter: custom
    id: ai-spec # becomes the vendor of the nodes
    root: ai-specs/.ai
    entities:
      agent:
        files: ["agents/*.md"]
        exclude: ["agents/agents.md"]
        fields: { description: role, status: status }
        rules: constraints # list of strings in the frontmatter -> rule nodes
        edges:
          canInvoke: skills
          references: reads
          canDelegate: escalates_to
      skill:
        files: ["skills/*.md"]
        exclude: ["skills/skills.md"]
        fields: { description: summary, triggers: trigger_phrases }
        edges:
          references: related_skills
      instruction:
        files: ["policies/*.md"]
      document:
        - { files: ["context/*.md"], docKind: context }
        - { files: ["references/*.md"], docKind: reference }
        - { files: ["knowledge/**/*.md"], docKind: knowledge }
    index: # optional: a "short name -> path" manifest
      file: _index.yaml
      entries: spec_files
      pathField: path
```

Behavior:

- Node name: `name` from the frontmatter, otherwise the file name without its extension.
- All nodes get `load: "instructed"` and the `project` layer.
- Values in the edge lists are resolved to nodes by name, by file name and through `index`.
  A hyphen and an underscore compare as equal (`coding_standards` = `coding-standards`).
- Unresolved names are not lost: they are written to `ext.unresolved` of the source node.
- `rules` turns frontmatter strings into `rule` nodes with a `contains` edge from the agent. The bodies
  of instructions go through the usual rule extraction.
- `detect` returns a result only if the config exists and at least one glob matched something.
- Templates with `{{...}}` placeholders in the name (the `_templates` directory) are skipped.

Linking to vendor files, in `adapter-kit`:

- `linkReferences(ir, repo)`: goes through the bodies of `instruction` nodes of all vendors, finds paths
  in backticks and Markdown links, and if a path (or a file name) points unambiguously to the file of
  another node, adds a `references` edge. It is called after `mergeIR`.
- Ambiguous matches by file name alone do not create an edge.

The fixture `fixtures/custom-spec`: a synthetic `.ai/` (3 agents, one `deprecated`; 4 skills;
2 policies; one file each of context, reference and knowledge; `_index.yaml`), a root `CLAUDE.md`
with an "Always read" section and a routing table, one dangling reference in `reads`. The contents
are made up, with no data from the real project.

Done when: the golden file of the fixture contains agents, skills, documents and the edges `canInvoke`,
`canDelegate`, `references`; the dangling reference is in `ext.unresolved`; after `mergeIR` and
`linkReferences` there are edges from `CLAUDE.md` (vendor `claude-code`) to `ai-spec` nodes.

## Task 4. Rule selection

At the moment `extractRules` takes every top-level list item. Requirements have to be separated from
reference items while staying deterministic.

- Give every extracted item `ext.ruleConfidence`: `high` or `low`.
- `high` if the item contains a directive marker: `must`, `never`, `always`, `do not`, `don't`,
  `should`, `only`, `avoid`, `всегда`, `никогда`, `нельзя`, `запрещено`, `должен`, `нужно`,
  `обязательно`. The list of markers can be extended in the config.
- `low` if the item looks like a definition (`**Label**: value`), consists only of a path, a link
  or code, or has no markers.
- A mode in the config: `rules.mode: strict | all`, `strict` by default (only `high` items
  get into the IR).
- Items of numbered lists inside sections with a heading like "Steps", "Шаги" or "Verification"
  do not count as rules.

Done when: on a fixture with a list like `**Stack**: ...` and a list of requirements, `strict` mode
extracts only the requirements; tests cover both modes and extending the markers.

The exact granularity of rules remains an open question of the spec; classification by a model will
come in the `--deep` set.

## After the four tasks

1. Put the config from task 3 into `.daedalyze/config.yaml` of the real workspace.
2. Update `scripts/scan.ts`: add the `custom` adapter, `mergeIR`, `linkReferences`, and output of the
   roots from `discoverRoots` and the contents of `ext.unresolved`.
3. Repeat the run and compare with what is expected: about 22 agents, 45 skills, 6 policies, context
   documents, references and the knowledge base, 4 nested skills, user layer nodes.

## Groundwork for phase 1

The first trace-based check for this harness: compliance with the instructions to read. The rule
"Always read `<file>`" is checked deterministically: did the session contain a Read call with that path.
The same goes for the routing table: were the files assigned to the task type opened. The report:
the share of sessions in which each `instructed` node was actually read, and the nodes that were never
read.
