# A token counter of our own is the default, with a benchmark in the README

- `localCounter` counts with `packages/engine/src/tokens-o200k.ts`: byte pair merging with a heap and a hash table over the bytes of the tokens. The module
  in Blood (`DAEDALYZE_TOKENS=blood`) shares the tables and the cutting with it, and falls back to it. Of js-tiktoken only the table and the
  regular expression are used; its encoder is the reference in the tests.
- `pnpm bench:tokens` measures js-tiktoken, TypeScript and Blood and draws `docs/assets/screens/token-bench.svg`, which the README shows. It
  takes the docs of the tag v0.6.2, so that later runs count the same text.
- Checked: about 511,000 random texts gave the same number in all three; the tests compare the fixtures and 3,000 awkward texts for both counters.
- Correction: the docs of the day before said that an image in base64 takes js-tiktoken seconds. It does not: 20 KB took 22 ms, because digits
  cut it into short pieces. What took seconds: a line of 2,000 `─` (2.1 s) and 2,080 Chinese characters without punctuation (2.2 s).
- Left: the README says "the next release"; put the version there when it is released.
