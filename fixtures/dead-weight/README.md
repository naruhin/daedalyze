# dead-weight

A harness of which a known part is not needed, for `dz optimize`. `session.jsonl` is one synthetic session; tests
import copies of it with the repository path in place of `/w/shop`.

| Component                              | State                                                        |
| -------------------------------------- | ------------------------------------------------------------ |
| skill `old-changelog`                  | never used                                                   |
| agent `legacy-porter`                  | never used                                                   |
| command `import-csv`                   | never used                                                   |
| MCP server `wiki`                      | never used, size not known                                   |
| first rule of `.claude/rules/generated.md` | repeats a rule of `CLAUDE.md`                            |
| skill `api-style`                      | never used, but the agent `reviewer` lists it                |
| hook `./scripts/guard.sh`              | never ran, which proves nothing                              |
| skill `release-checklist`, agent `reviewer`, MCP server `tracker` | used in the session               |
