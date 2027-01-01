# An experimental token counter in Blood, and no crash on `<|endoftext|>`

- `dz scan` of 0.6.2 ended with a stack trace when a skill held `<|endoftext|>`: js-tiktoken refuses special tokens by default.
  `localCounter` now counts them as text (`packages/engine/src/tokens.ts`).
- `DAEDALYZE_TOKENS=blood` switches the byte pair merging to `packages/engine/blood/tokens.blood`, compiled to WebAssembly (9.6 KB, no imports) and
  committed as base64 in `src/tokens-blood-wasm.ts`. The regular expression still runs in V8, so the Unicode tables are the same. When the module
  fails, js-tiktoken takes over, with a note on stderr.
- `pnpm --filter @daedalyze/engine build:blood` compiles it in Docker, with Blood 0.0.30 pinned by its checksum. Two builds gave the same bytes. CI does not compile: a
  test compares the hash of the sources with the one in the built file.
- Measured on the 170 Markdown files in `docs/` (0.95 MB, 211,747 tokens), Node.js 22.21, one Windows machine, after warming up:

  | Counter                          |     Docs | One word of 20,000 letters |
  | -------------------------------- | -------: | -------------------------: |
  | js-tiktoken 1.0.21               | 2,280 ms |                    17–25 s |
  | The same algorithm in TypeScript |    58 ms |                     3.4 ms |
  | The same algorithm in Blood      |    42 ms |                     1.5 ms |

  Nearly all of the gain is the algorithm (a heap in place of a search through all pairs), not the language. About 28 ms of both is the
  regular expression.
- Checked: about 495,000 random texts gave the same number in all three; the tests compare the fixtures and 3,000 awkward texts.
- js-tiktoken is imported with the one table we use: `action/dist/daedalyze.mjs` went from 8.2 to 4.9 MB.
- Left: js-tiktoken is still the default, so a very long word still holds up `dz` without the switch. The version in TypeScript would
  solve that for everybody without a pre-alpha language; it is not in the repository.
