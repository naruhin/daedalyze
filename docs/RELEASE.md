# Release

Steps for the maintainer. One version covers every package, the VS Code extension and the
action. `.github/workflows/release.yml` publishes on a version tag; the first npm release is
manual, because a trusted publisher can only be set on a package that already exists.

## Once

| What                | Where                                                                                                                                                                                                                                                                                                                                                                                  | State             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| npm organisation    | `daedalyze` on npmjs.com, 2FA on the account                                                                                                                                                                                                                                                                                                                                           | Done              |
| GitHub              | Public repository `naruhin/daedalyze`; `repository`, `homepage` and `bugs` in every published manifest                                                                                                                                                                                                                                                                                 | Done              |
| npm trusted publish | After the first release, on each of the ten packages: Settings → Trusted Publisher → GitHub Actions, repository `naruhin/daedalyze`, workflow `release.yml`, no environment                                                                                                                                                                                                            | Done (0.1.1-rc.0) |
| VS Code Marketplace | A publisher on marketplace.visualstudio.com/manage (Microsoft account); its id into `publisher` of `shells/vscode/package.json` (now the placeholder `daedalyze`); on the publisher, Trusted Publishing → a policy for `naruhin` / `daedalyze` / `release.yml`, no environment; the repository variable `VSCE_PUBLISH` = `true`. No PAT: global Azure DevOps PATs retire on 2027-01-27 | Open              |
| Open VSX            | An eclipse.org account with the same GitHub user, open-vsx.org signed in with GitHub and linked to it, the Publisher Agreement, an access token as the repository secret `OVSX_PAT`, then `npx ovsx create-namespace <publisher> -p <token>`                                                                                                                                           | Open              |

Without `VSCE_PUBLISH` and `OVSX_PAT` the release workflow skips the extension. It skips it for a
version with a suffix too: the marketplaces take only `major.minor.patch` (a pre-release of the
extension would use `vsce publish --pre-release` with its own version, not handled yet).

## Every release

1. `pnpm release:version X.Y.Z` sets the version in every `package.json` and in `VERSION` of
   the CLI (a test fails if they ever differ). Add `## X.Y.Z (date)` to `CHANGELOG.md`; in
   `shells/vscode/CHANGELOG.md` move `## X.Y.Z (unreleased)` to the date.
2. `pnpm build` rebuilds the action bundle; commit `action/dist/` with the version change. CI
   fails if the committed bundle differs from the sources.
3. `git tag vX.Y.Z && git push origin main vX.Y.Z`. The workflow checks that the tag matches the
   version, runs `pnpm check`, builds, publishes the npm packages with provenance, the
   extension (when the secrets exist), moves the action's major tag `vX` and creates the GitHub
   release with the `.vsix` attached. A version with a suffix (`0.2.0-rc.1`) goes to the npm
   tag `next` and does not move the major tag.

A failed release can be run again: versions already in the registry are skipped.

## First release (manual, once)

```sh
npm whoami                            # logged in as an owner of @daedalyze
pnpm install && pnpm check
pnpm build && pnpm build:packages     # dist/ of every package, the UI into the CLI, LICENSE copies
pnpm release:publish --dry-run        # packs into .release/ and shows what npm would upload
pnpm release:publish                  # npm asks for the 2FA code on each package
npx @daedalyze/cli@0.1.0 --version    # from an empty directory
```

Then set the trusted publishers (table above), commit, and tag `v0.1.0` so the workflow creates
the GitHub release and the `v0` tag of the action; the npm step skips what is already published.

## What the scripts do

- `pnpm build:packages`: one `tsc` run over the published packages into `packages/*/dist`, the
  web UI into `packages/cli/ui`, the root `LICENSE` into every package (ignored by git).
- `pnpm release:publish`: for each package in `scripts/published.ts`, in dependency order,
  `pnpm pack` (swaps `workspace:*` for the version, applies `publishConfig`) and `npm publish` of
  the tarball. Extra flags go to `npm publish` (`--dry-run`, `--otp=…`).

## Action

Users reference `naruhin/daedalyze/action@v0` (the major tag) or an exact `@vX.Y.Z`. GitHub
Marketplace lists only actions whose `action.yml` is at the root of a repository of its own, so
a listing there would need a separate repository fed with `action/` on release; using the action
does not.

## Checked locally (0.1.0)

`pnpm release:publish --dry-run` packed all ten packages: `dist/`, `README.md` and `LICENSE` in
each, no `src/`, `ui/` in the CLI, `workspace:*` replaced with `0.1.0`. The tarballs installed with
npm into an empty project; `dz --version` printed `0.1.0` and `daedalyze scan` read a fixture.
