# npm fails at once in the sandbox, and written cases have room

- Runs of `dz prove` on `http-server` hung until their time limit now and then. The log showed single commands of 60 to 180 s.
  Behind a proxy that answers 403, `npm install` in a project with dependencies does not give up: it loops at full CPU, also
  with `fetch-retries` at 0. `npx` and `npm install <package>` do fail at once.
- The container now gets `npm_config_offline=true`. The same command then fails in under a second. No registry was ever open, so
  nothing that worked is lost. The list of refused hosts no longer names the npm registry.
- Cases written by the model get `max_turns: 30`. They had the usual 10, and `test-driven-development` ran out of them after the
  test and before the code. A case accepted earlier keeps its limit.
- Checked in the image of the sandbox without a network, and with real runs.
- Left: other package managers were not tried.
