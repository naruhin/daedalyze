# Comparing two machines (I18)

- `dz snapshot` and `dz doctor --against`. The format and the comparison are in `packages/engine/src/snapshot.ts`, the commands in `packages/cli/src/snapshot.ts`.
- Principle 2 of the specification has a second exception: a snapshot may be passed on as a file.
- Decided: two digests for a component, one of the text and one of the settings, so that the output says which of them differs.
- Decided: uncommitted files carry a digest of their components. The same change on both machines is no difference.
- Decided: the launch directory comes from the file. A start elsewhere loads something else, which says nothing about the machine.
- Decided: a personal component that overrides another is named once, with what it overrides.
- Checked: two homes with a personal skill over that of the project; a second clone with CRLF in another directory; secrets, paths and texts looked for in the
  file; the digests of three fixtures are in `packages/cli/test/snapshots/`, so Windows, macOS and Linux in CI must agree on them.
- Left: permissions and the model are not compared, since the IR does not have them as components. A deleted harness file shows as a missing component, not as an
  uncommitted change.
