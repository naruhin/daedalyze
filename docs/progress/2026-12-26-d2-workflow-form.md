# D2: workflows in the web UI

- **Workflow** in the form behind **+** (`packages/ui/src/shell/WorkflowBody.tsx`), "New workflow" in the palette, a button on the screen of an
  empty repository. The same as `dz init --blueprint`: who does what, what a vendor ensures, what only the texts ask for, the files.
- Protocol: `init/plan`, `blueprints` in `initialize`, and `init` instead of `ops` in `edit/preview` and `edit/apply`.
- Decision: the client names the blueprint and the vendors, and the server works out the files again at each step. So scenarios with contents from
  the client still cannot be written, and the id of the preview covers them.
- Backlog: the workflow canvas is planned again, with a first part as D4 after D3 (agreed with the user).
- Checked: tests; in headless Chrome from an empty repository to the ten written files, also 420 px wide.
- Left: not looked at in VS Code and JetBrains.
