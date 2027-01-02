<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-header-dark.svg">
    <img src="docs/assets/readme-header-light.svg" alt="Daedalyze · Harness DevTools" width="640">
  </picture>
</p>

<h1 align="center">Find the skills your coding agent never uses</h1>

<p align="center">
  See what Claude Code, Codex, Copilot CLI and OpenCode load into every session,<br>
  what your past sessions really used, and what you can remove.<br>
  Free and open source. Runs on your machine, no account, no telemetry.
</p>

```sh
npx @daedalyze/cli
```

<p align="center">
  <a href="https://naruhin.github.io/daedalyze/demo/"><b>Try the demo in your browser</b></a> ·
  <a href="#what-real-runs-showed">Results</a> ·
  <a href="docs/README.md">Docs</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@daedalyze/cli"><img src="https://img.shields.io/npm/v/@daedalyze/cli?label=npm&color=d7263d" alt="npm version"></a>
  <a href="https://github.com/naruhin/daedalyze/actions/workflows/ci.yml"><img src="https://github.com/naruhin/daedalyze/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=daedalyze.daedalyze-vscode"><img src="https://img.shields.io/badge/VS_Code-Marketplace-d7263d" alt="VS Code Marketplace"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/naruhin/daedalyze" alt="License: Apache-2.0"></a>
</p>

<p align="center">
  <img src="docs/assets/screens/start.gif" alt="Three commands: what each agent loads, the import of 24 past sessions, and three skills and an agent that none of them used" width="876">
</p>

## Try it

You need Node.js 22.15 or later, and a repository with a `CLAUDE.md`, an `AGENTS.md` or skills in it:

```sh
npx @daedalyze/cli                 # what your agents load, and what is wrong with it
npx @daedalyze/cli trace import    # read the logs of your past sessions
npx @daedalyze/cli coverage        # what they used, and what they never did
```

Are your skills in your home directory? Use `coverage --user`. "Never used" takes at least 5 past sessions in the repository. From 20 on,
`optimize` says what to remove and how many tokens that saves.

None of these calls a model or changes your files. To keep it, run `npm install -g @daedalyze/cli`; the command is then `dz`.

## What you find out

**What only costs tokens.** Skills and agents that every session loads and no past session used.

<img src="docs/assets/screens/cli-optimize.svg" alt="Four proposals that save 182 tokens at the start of each session, with the evidence and the risk of each" width="876">

**What is broken or risky.** Dead references, duplicated rules, hooks that run a downloaded script, MCP servers without a pinned version.

<img src="docs/assets/screens/cli-lint.svg" alt="An error for a hook that runs a downloaded script, and warnings with a fix for each" width="876">

**What a pull request changes.** The [GitHub Action](action/README.md) says in one comment how many tokens it adds to every session and what
became risky.

<sub>The pictures show a made-up repository. All these files around an agent are called its harness; the docs use that word.</sub>

## Does a skill help?

Take it away and see whether the work gets worse:

```sh
dz prove my-skill --dry-run    # the plan; runs nothing
dz prove my-skill              # the same tasks with the skill and without it
```

The real agent does each task in a Docker sandbox, on a copy of your repository. Your own tests or a second model grade the result. You get
a verdict: helps, harms, no difference, not used, or not enough data.

This needs Docker and calls a model, so it costs money. It shows the plan first and waits for your yes. [How to test a skill](docs/TESTING.md)

## What real runs showed

**A skill that is never called cannot help.** We gave Claude Code ordinary requests that fit 16 popular skills, without naming them.
Five skills were called every time, three of these with the start text of their plugin. Two were never called. Five of the 16:

| Skill                                  | Called when it should be |
| -------------------------------------- | -----------------------: |
| `web-design-guidelines` (Vercel)       |                 12 of 12 |
| `frontend-design` (Anthropic)          |                  6 of 12 |
| `vercel-react-best-practices` (Vercel) |                  2 of 12 |
| `diagnosing-bugs` (Matt Pocock)        |                  0 of 12 |
| `security-audit` (Cloudflare)          |                  0 of 12 |

<sub>Claude Sonnet 5.6, four requests for each skill, three runs of each. [All 16 and how it was done](docs/RESULTS.md#sixteen-popular-skills)</sub>

**The answer depends on the question.** The same skill, `test-driven-development`, on the same four tasks:

| Who decided  | Question                           | With the skill | Without it |
| ------------ | ---------------------------------- | -------------: | ---------: |
| A model      | Does it work, and is there a test? |       20 of 20 |    5 of 20 |
| Hidden tests | Is the code right?                 |       18 of 20 |   20 of 20 |

The skill makes the agent write tests. These runs do not show that the code itself gets better.

<sub>Claude Sonnet 5.5, 80 runs. [Both tests](docs/RESULTS.md#one-skill-two-answers)</sub>

This is not a ranking: one model in each test, small samples, tasks written mostly by a model. The
[tasks and raw runs](https://github.com/naruhin/skill-call-test) are public.

## Where it works

|                                | Claude Code |    Codex     | Copilot CLI  |   OpenCode   |    Cursor     |
| ------------------------------ | :---------: | :----------: | :----------: | :----------: | :-----------: |
| What it loads, problems, fixes |     ✅      |      ✅      |      ✅      |      ✅      | from its docs |
| What past sessions used        |     ✅      |      ✅      |      ✅      |      ✅      |      no       |
| Tests with a real model        |     ✅      | not verified | not verified | not verified |      no       |

Use it in the terminal, in the browser with `dz ui`, in
[VS Code](https://marketplace.visualstudio.com/items?itemName=daedalyze.daedalyze-vscode), in
[JetBrains IDEs](https://plugins.jetbrains.com/plugin/37673-daedalyze), or in Cursor and Windsurf from
[Open VSX](https://open-vsx.org/extension/daedalyze/daedalyze-vscode). [Details and known gaps](docs/ADAPTERS.md)

## Limits

- It is a public preview. Commands and APIs may change before 1.0.
- Token counts are a local estimate and run low for Claude. `--tokens api` gives exact numbers and sends the counted files to Anthropic.
- "Never used" means never used in the sessions you imported. Your colleagues may need it.
- A few runs show only large differences.

## Privacy

Everything stays on your machine unless you choose a command that says otherwise. Importing sessions keeps sizes, digests, names and paths, never
the text of your prompts. Files with credentials are never opened. [What is read, stored and sent](docs/PRIVACY.md)

## More

[All commands](docs/CLI.md) · [Testing](docs/TESTING.md) · [Your own layout](docs/custom-harness.md) · [Changelog](CHANGELOG.md) ·
[Contributing](CONTRIBUTING.md)

Found a wrong finding, or something useful? [Open an issue](https://github.com/naruhin/daedalyze/issues): what `dz` says about real
repositories helps most.

[Apache-2.0](LICENSE)
