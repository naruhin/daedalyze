# Release

Steps for the maintainer. Every step that publishes needs the maintainer's own accounts; nothing
here runs in CI yet.

## Once

| What                | Where                                                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm organisation    | Create `daedalyze` on npmjs.com, so `@daedalyze/*` can be published                                                                                                    |
| VS Code Marketplace | A publisher in Azure DevOps; put its id into `shells/vscode/package.json` (`publisher`, now the placeholder `daedalyze`) and create a personal access token for `vsce` |
| Open VSX            | An account on open-vsx.org, the same namespace as the publisher, a token                                                                                               |
| GitHub              | The public repository; add `repository`, `homepage` and `bugs` to every published `package.json` and the extension manifest                                            |

## Every release

1. Set one version in every published package (`packages/{ir,adapter-kit,adapter-*,engine,store,server,cli}`),
   in `shells/vscode/package.json` and in `VERSION` of `packages/cli/src/index.ts`.
2. `pnpm install && pnpm check`.
3. `pnpm build && pnpm build:packages` — the UI, the extension, the action bundle, then every
   package's `dist/` and the UI copy in `packages/cli/ui/`.
4. Check what goes out: `pnpm -r --filter "./packages/*" pack --pack-destination ../../.release`
   and look into the tarballs (`dist/`, `ui/` in the CLI, `schema/` in `ir`, no `src/`).
5. npm: `pnpm -r --filter "./packages/*" publish --access public`. pnpm publishes in dependency
   order and replaces `workspace:*` with the version. `@daedalyze/ui` is private and is not
   published; the CLI carries its build.
6. Extension: check `CHANGELOG.md` of the extension, then `cd shells/vscode && pnpm package`
   (until `repository` is set, `vsce` needs `--allow-missing-repository`), then `npx vsce publish --packagePath <vsix>` and
   `npx ovsx publish <vsix> -p <token>`.
7. Action: commit `action/dist/` (it is built in step 3), tag the release `vX.Y.Z` and move the
   major tag `v1` to it. Users reference `<owner>/daedalyze/action@v1`.

## Checked locally

The tarballs of all nine packages install without network into an empty project
(`file:` tarballs and `overrides` in its `pnpm-workspace.yaml`). From there `dz --version`,
`daedalyze lint`, `dz budget` and `dz serve` (with the bundled UI) run, the libraries import, and
a strict TypeScript consumer type-checks against the published declarations.
