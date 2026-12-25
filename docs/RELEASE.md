# Release

Steps for the maintainer. One version covers every package, the IDE shells and the
action. `.github/workflows/release.yml` publishes on a version tag; the first npm release is
manual, because a trusted publisher can only be set on a package that already exists.

## Once

| What                  | Where                                                                                                                                                                                                                                                                                                                                                              | State             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| npm organisation      | `daedalyze` on npmjs.com, 2FA on the account                                                                                                                                                                                                                                                                                                                       | Done              |
| GitHub                | Public repository `naruhin/daedalyze`; `repository`, `homepage` and `bugs` in every published manifest                                                                                                                                                                                                                                                             | Done              |
| npm trusted publish   | After the first release, on each of the packages: Settings → Trusted Publisher → GitHub Actions, repository `naruhin/daedalyze`, workflow `release.yml`, no environment                                                                                                                                                                                            | Done (0.1.1-rc.0) |
| VS Code Marketplace   | A publisher on marketplace.visualstudio.com/manage (Microsoft account); its id `daedalyze` is the `publisher` of `shells/vscode/package.json`; on the publisher, Trusted Publishing → a policy for `naruhin` / `daedalyze` / `release.yml`, no environment; the repository variable `VSCE_PUBLISH` = `true`. No PAT: global Azure DevOps PATs retire on 2027-01-27 | Done              |
| Open VSX              | See [below](#open-vsx)                                                                                                                                                                                                                                                                                                                                             | Done              |
| JetBrains Marketplace | See [below](#jetbrains-marketplace)                                                                                                                                                                                                                                                                                                                                | Done              |

The release workflow publishes a shell only where it is set up, and skips all of them for a version
with a suffix: the marketplaces take only `major.minor.patch`. For a plain version it always attaches
the `.vsix` and the `.zip` of the JetBrains plugin to the GitHub release, so a shell can be uploaded by
hand later.

### Open VSX

The registry of Cursor, Windsurf, VSCodium and other forks. It takes the same `.vsix`.

Set up on 2026-12-23: 0.1.1 was uploaded by hand, the namespace `daedalyze` is verified, the trusted
publisher is added and `OVSX_PUBLISH` is `true`. The first release through it is still to come. The
steps, for the record:

1. Register at eclipse.org with the GitHub user name used on open-vsx.org. Sign in to
   [open-vsx.org](https://open-vsx.org) with GitHub, link the Eclipse account in the profile and accept
   the Publisher Agreement.
2. Settings → Access Tokens: create a token. In `shells/vscode`, with the token in `OVSX_PAT`:
   `pnpm exec ovsx create-namespace daedalyze`.
3. Save the token as the repository secret `OVSX_PAT`: the next release publishes. For a version
   already released, download its `.vsix` and run `pnpm exec ovsx publish <file>.vsix`.
4. Claim the namespace, otherwise the extension shows as unverified
   ([Namespace Access](https://github.com/eclipse-openvsx/openvsx/wiki/Namespace-Access)).
5. Then drop the token: a verified owner adds a trusted publisher in the settings on open-vsx.org
   (repository `naruhin/daedalyze`, workflow `release.yml`, no environment). Delete the secret
   `OVSX_PAT` and set the repository variable `OVSX_PUBLISH` = `true`.

### JetBrains Marketplace

Set up on 2026-12-24: 0.1.1 was uploaded by hand, approved and is
[public](https://plugins.jetbrains.com/plugin/37673-daedalyze); `JETBRAINS_TOKEN` is set. The first
upload by the workflow is still to come. The steps, for the record:

1. Sign in to [plugins.jetbrains.com](https://plugins.jetbrains.com) with a JetBrains account and
   create a vendor profile. The id `io.github.naruhin.daedalyze` cannot change after the first upload.
2. The first version is uploaded by hand: Upload plugin → `daedalyze-jetbrains-X.Y.Z.zip` of the GitHub
   release, license Apache-2.0, the repository as source code. JetBrains reviews it. A plugin
   uploaded as hidden stays hidden after the approval: make it public on its page.
3. Profile → My Tokens: create a token and save it as the repository secret `JETBRAINS_TOKEN`. Later
   releases are uploaded by the workflow. Add it after the tag of the version uploaded by hand: the
   Marketplace refuses the same version twice.
4. Optional, a signature of our own: a certificate made as in
   [Plugin Signing](https://plugins.jetbrains.com/docs/intellij/plugin-signing.html), in the secrets
   `JETBRAINS_CERTIFICATE_CHAIN`, `JETBRAINS_PRIVATE_KEY` and `JETBRAINS_PRIVATE_KEY_PASSWORD`.

Before a release, set the newest IDE in `verifyAlso` of `.github/workflows/ci.yml`: CI checks the plugin against it.
Locally `./gradlew verifyPlugin -PverifyAlso=<version>` in `shells/jetbrains` does it and takes about 7 GB. To move the pinned Node.js, change `VERSION` and `CHECKSUMS` in `NodeRuntime.kt`.

### The site on Vercel

The page of the project (`site/`) and the demo are built from this repository by `pnpm site`; `vercel.json` holds the
settings. A merge into `main` publishes, a pull request gets a preview, and a change that touches neither the site nor the
UI is not built. Not set up yet:

1. After `vercel.json` is on `main`: vercel.com → Add New → Project → import `naruhin/daedalyze`. Leave the root directory
   and the commands as they are. The name of the project is the address, `<name>.vercel.app`.
2. Settings → Environment Variables: "Enable access to System Environment Variables" has to be on. The build takes the
   address for search engines and link previews from there.
3. Look at the published page and the demo. Then on GitHub: Settings → Secrets and variables → Actions → Variables, `SITE_URL` =
   `https://<name>.vercel.app/` with the slash at the end, and run the workflow **Site** by hand.

From then on GitHub Pages sends every old address on to the same place on Vercel. Do not switch Pages off: released
versions and the README on npm link there. With a domain of our own, add it on Vercel and change `SITE_URL`.

## Every release

Before the version changes: the changelogs name every change since the last tag
(`git log --no-merges vA.B.C..main`), the READMEs of the root, the CLI, the action and both shells are true for
the new version, and the images in `docs/assets/screens/` show the current UI. The npm packages, the `.vsix`
and the plugin carry their README with them, so it cannot be corrected after the tag.

After a change of the workflow, release an `X.Y.Z-rc.N` first: it goes through everything except the shells.

1. `pnpm release:version X.Y.Z` sets the version in every `package.json`, in `VERSION` of the
   CLI and in `gradle.properties` of the JetBrains plugin (a test fails if they ever differ). Add `## X.Y.Z (date)` to `CHANGELOG.md`; in
   `shells/vscode/CHANGELOG.md` and `shells/jetbrains/CHANGELOG.md` move `## X.Y.Z (unreleased)` to
   the date. The newest section of the latter becomes the change notes of the plugin.
2. `pnpm build` rebuilds the action bundle; commit `action/dist/` with the version change. CI
   fails if the committed bundle differs from the sources.
3. `main` takes changes only through a pull request. After the merge, tag the commit on `main`:
   `git switch main && git pull && git tag vX.Y.Z && git push origin vX.Y.Z`. The workflow checks that the tag matches the
   version, runs `pnpm check`, builds, publishes the npm packages with provenance and the
   IDE shells that are set up, moves the action's major tag `vX` and creates the GitHub release with
   the `.vsix` and the plugin's `.zip` attached. A version with a suffix (`0.2.0-rc.1`) goes to the npm
   tag `next` and does not move the major tag.

A failed release can be run again with **Re-run failed jobs**: versions already in the registry are
skipped. Only `jetbrains-marketplace` fails on a version it already has.

### Jobs of the workflow

| Job                     | Does                                                              | Rights             |
| ----------------------- | ----------------------------------------------------------------- | ------------------ |
| `check`                 | The tag against the version, `pnpm check`                         | read               |
| `build`                 | Packs the npm packages and the `.vsix`, installs and runs them    | read               |
| `jetbrains`             | Tests and packages the plugin                                     | read               |
| `npm`                   | Publishes the tarballs of `build`; installs no dependencies       | `id-token`         |
| `vscode-marketplaces`   | Publishes the `.vsix` of `build`; installs only `vsce` and `ovsx` | `id-token`         |
| `jetbrains-marketplace` | Builds the plugin again and uploads it                            | the secret's token |
| `github`                | The major tag, the GitHub release with the `.vsix` and the `.zip` | `contents: write`  |

Nothing is published unless the first three pass. After `npm` the rest are independent: a marketplace
that is down does not stop the others. Trusted publishers are bound to the file name `release.yml` and to no
environment, so neither may change without changing them on npm, the Marketplace and Open VSX.

Actions are pinned by commit; Dependabot moves the pins and the npm dependencies once a month. Its pull
request fails on a stale `action/dist` when it moves something the action bundles: run `pnpm build` on its
branch and commit the bundle. The version of npm is pinned in the `npm` job
and is moved by hand.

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

## A new package

A package that is not on npm yet, such as `@daedalyze/adapter-copilot-cli`, cannot be published by the workflow: a trusted
publisher is set on a package that exists. Before the tag of the first release with it, publish it once by hand
(`pnpm release:publish` skips the ones that are there), then set its trusted publisher. The first version of a
new package may take some minutes to appear (the upload answers 202, the registry shows `0.0.0-stage` meanwhile): wait for it
before the tag.

## What the scripts do

- `pnpm build:packages`: one `tsc` run over the published packages into `packages/*/dist`, the
  web UI into `packages/cli/ui`, the root `LICENSE` into every package (ignored by git).
- `pnpm release:publish`: for each package in `scripts/published.ts`, in dependency order,
  `pnpm pack` (swaps `workspace:*` for the version, applies `publishConfig`) and `npm publish` of
  the tarball. Extra flags go to `npm publish` (`--dry-run`, `--otp=…`). `--packed` takes the tarballs
  already in `.release/`.

## Action

Users reference `naruhin/daedalyze/action@v0` (the major tag) or an exact `@vX.Y.Z`. GitHub
Marketplace lists only actions whose `action.yml` is at the root of a repository of its own, so
a listing there would need a separate repository fed with `action/` on release; using the action
does not.
