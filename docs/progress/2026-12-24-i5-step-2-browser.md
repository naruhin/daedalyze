# I5, step 2: automatic refresh in the browser

**What changed**

- `dz ui` and `dz serve` watch the harness files. `--no-watch` switches it off. It is off by default with
  `--stdio` (the IDE shells watch themselves) and with `--tokens api`; `--watch` switches it on there.
- `workspace/changed` with the reason `files` carries the files and the tokens at session start of each
  vendor's main agent, before and after. `initialize` has `watch`; `workspace/watch` tells of its changes.
- UI: a note in the status panel ("CLAUDE.md changed, +320 tokens at start"), a message with Dismiss while the
  files cannot be watched or the config cannot be read, and the state next to Reload in the settings menu.

**How checked**

- `packages/ui/test/refresh.test.tsx`: the texts, and on seven screens that a refresh keeps the elements, the
  scroll position, a pressed toggle and the search text. Nothing had to be fixed there.
- `packages/server/test/watch.test.ts`: tokens over two changes in a row, a second vendor that appears.
- `packages/cli/test/cli.test.ts`: the four combinations of flags.

**Decisions**

- The tokens of a harness are counted when it is read. Counting the old one after the change would read the
  new text.
- The note uses the status panel of Import and Reload, which come first when both have something to say.

**Left:** a look in a real browser, the backlog, the pull request (step 3).
