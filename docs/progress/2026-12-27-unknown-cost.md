# The cost of a run that was cut off is not zero

- Claude Code tells the cost in its last line. A run killed by a timeout had none, and it counted as $0: with a limit of $0.30 six
  timeouts in a row all ran (tried with the scripted vendor), while runs of $0.20 stopped after two.
- `packages/runner/src/cost.ts`: `costUnknown` on a run, `unpriced` in totals, and `CostGuess` for the limits (tokens at the
  price of the other runs, else the average of past runs, else all that was left). Run store version 6 keeps it; older runs without a cost
  that did not end on an error of their own are read as unknown.
- One wording for the CLI, the comment of the action and the Tests screen: `spentText` and `spentShort` in `protocol.ts`.
- Checked with the scripted vendor, the price by tokens too. Not tried with a real timeout, which costs money.
- Decision: runs of Codex and Copilot CLI, which never tell a cost, still count for nothing in the limits. Counting them as all that was left
  would stop every batch after its first run.
