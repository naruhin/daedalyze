# Cursor adapter (I12)

- `packages/adapter-cursor`: `detect`, `parse`, `resolveContext`, `diagnose` for the repository, the user layer, local plugins, the enabled plugins of Claude Code
  and the hooks of an organization. No writing, no sessions, no runs. Fixtures: `fixtures/cursor`, `fixtures/cursor-user`, and a golden for `basic`.
- Moved from the Copilot adapter to `adapter-kit`, since both need them: `places.ts`, `json-source.ts`, `makeUnique`, `globList`.
- New optional field of the adapter contract: `notInFiles`, a sentence shown by `dz scan`, `dz budget` and the Context screen.
- The UI no longer asks to import sessions of a tool whose logs are not read.
- `drift` leaves out what is overridden or has the text of another file, and pairs equal texts first. This changes results of Copilot CLI too.
- `context/never-loaded` no longer repeats what `sources/invalid-metadata` says.
- Both IDE shells start, refresh and open files for `.cursor/` too, and for the files of Copilot CLI in `.github/`, which they did not follow either. Of `~/.cursor` and
  `~/.copilot` they open only what the adapters read.
- The example "a tool that Daedalyze does not read" is about Windsurf now.
- Decided: the editor counts, not `cursor-agent`. Cursor stands apart when only files of other tools are there, as Copilot CLI does.
- Decided: no traces and no Live from the transcripts; the reasons are in `SPEC.md`, "Cursor sessions and runs".
- Checked: conformance suite; the headers of all rules in imageflow, the-seo-framework and v3-admin-vite against the result by hand, two more
  public repositories scanned; Context, Structure and Vendors in a browser; the writing commands on a repository with Cursor only.
- Left: a comparison with a running Cursor (needs an account); the first publication of the package by hand before the next release (`docs/RELEASE.md`).
