# Codex: whether the user has reviewed a hook

- `hook-review.ts` makes the hash Codex keeps of a reviewed hook and compares it with `[hooks.state]` of the user's config. A hook gets `ext.approval`:
  `given`, `missing`, `changed` or `unknown`. Hooks of the organization have none, they run without a review.
- `sources/hook-not-approved` (info) names the hooks that wait, one finding for a file. It comes only with `--user`: it is about this machine, not the
  repository.
- Decision: such a hook does not count as "not loaded". It is part of the harness and runs after one confirmation, so `drift`, `transfer`, the
  policy and the list of `dz launch` stay the same on every machine.
- `scripts/codex-hook-hashes.ts` records what a real Codex computes, with `codex app-server` in a container without network, and has it confirm its
  three states. 34 hooks, the same in 0.166 and 0.180 as here, on 0.180 with two more keys for hooks that call an MCP tool.
- Found on the way: numbers in `input` of such a hook enter the hash in a wrapper of `serde_json`; the user cannot switch off a hook of the organization,
  which was shown as disabled before.
- Left: the hash over all files of a plugin. A reviewed hook of a plugin is `unknown`.
