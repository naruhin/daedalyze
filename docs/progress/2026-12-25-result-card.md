# The result card of `dz prove`

- `dz prove ... --card result.svg` writes the result as a picture, `--format markdown` prints it for a pull request or a README.
  Details are in `SPEC.md`, "dz prove".
- The numbers are gathered once, in `packages/cli/src/prove-result.ts`; terminal, Markdown, card and JSON show the same ones.
  The JSON output and the terminal now also have the models and the version of the vendor CLI.
- One SVG for both themes: it has its own ground and follows `prefers-color-scheme`. A reader whose GitHub theme differs from
  the one of the system gets the other scheme, which is readable on both.
- The verdict has a sign and a word, not only a colour. The spread is a line over each bar and is also written out.
- The command names the component by its name: an id holds the path of a file. A directory given with `--launch` shows as
  `<dir>` for the same reason.
- `--card` is checked before the runs are paid for, and does not overwrite a file that is not a card.
- How it was checked: tests with a scripted agent, among them a skill with `&` and `<script>` in its name and the command of
  the card run again; the cards of each verdict looked at in a browser, light and dark.
- Left: a card in a README on GitHub. That waits for a run with a real model (C9): a made-up result has no place there.
