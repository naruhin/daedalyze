# `dz prove`: what the first real runs showed

A pilot with a real model on the made-up shop of `scripts/terminal-demo.ts`, skill `db-migration`: 6 cases written by a model
($0.02), then twice 6 runs (3 cases, one run per side; $0.42 and $0.52, about $0.09 per run with the judge). Claude Code in the
sandbox, no verdict expected from so few runs. The skill was used in all runs that should use it. Fixed on the way:

- On Windows the temporary directory of a model call could not be removed while a process of the CLI still held it. The error
  threw away the reply that was already paid for. Cleaning up (`packages/runner/src/temp.ts`) now tries again and never throws;
  model calls, runs and the image build use it.
- When the judge did not answer, all runs were started and paid for, and got no score. Now six failed calls in a row stop the
  batch, with the reason in the output.
- A run that ended in an error scored 0 in the comparison. In the pilot one run without the skill lost its connection, which
  looked like a gain by the skill. Such runs are left out and shown apart.
- The judge failed because `claude` was started inside another Claude Code session and inherited its variables together with
  `CLAUDE_CODE_OAUTH_TOKEN`. In a clean environment the same token works. Not changed.
- A generated criterion looked at the final reply only (changed since, see `2026-12-25-judge-sees-files.md`). An agent that writes a migration to a file and sums it up fails
  it, although the file has what is asked for. That happened in one of two runs with the skill.
- Left: the full run of 60 (C9).
