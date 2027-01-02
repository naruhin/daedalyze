# Collections of skills can be checked with the one command that lint names

- From running the tool on collections (#158). Most keep their skills in `skills/` at the root or offer plugins, and `dz lint` said only that nothing is analysed.
- `dz describe` did enough already: it finds the components of all six collections tried. What was missing is its name in the findings.
  `sources/undeclared-directory` and `sources/unread-plugins` now give the exact command; for several plugins it names the directory they share.
- After it every skill was reported as `dead/unreferenced-instructed`, 53 of 53 in `marketingskills`: a described file counts as read only when something points
  at it, and the skills of a collection are loaded by the tool of whoever installs them. New field `offered: true` of a custom source says so
  (`ext.offered` of the nodes). `dz describe` and the form write it for `skills/` at the root and for directories of plugins, and the command says so.
  Directories with a dot, such as `.ai/`, never get it.
- Checked: new tests, and the whole path on copies of six collections (`marketingskills`, `scientific-agent-skills`, `wshobson/agents`, `jscpd`,
  `obsidian-skills`, `superpowers`). Five have no finding left; the sixth has 108 equal descriptions of agents that several of its plugins carry.
- Decision: no `dz lint --as-installed`. It would be a second way to say what the config says.
- Left: rules of one vendor are not applied to a described collection. Copied to `.claude/skills/`, `scientific-agent-skills` has 95 findings about
  `allowed-tools` (`security/unrestricted-shell`) that are not seen this way. Copies of one agent in several plugins might be one finding.
