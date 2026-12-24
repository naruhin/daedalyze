# First steps, help and a shorter navigation

- Trust: numbers say whether the user layer is counted (`workspace/layers`, `HarnessService.layers`); a repository
  without a harness has a screen of its own; `trace/unknown-component` of a personal kind is a note while the user
  layer is not read; a duplicate rule needs files that load together; notes are folded and not counted.
- First run: one fact and one button, the result of the import, then "Getting started" on Context. `dz ui` derives
  its port from the path of the repository, since browser storage belongs to an origin with its port.
- Help: `glossary.ts`, `Term`, the help menu, whole words for kinds, commands in the way the UI was started.
- Navigation: four groups and a row of screens (`shell/Nav.tsx`). Addresses and `Alt+1`…`Alt+8` stay.
- IDEs: a walkthrough and welcome texts by case in VS Code, one notification per installation in JetBrains.
- Checked: `pnpm check`, `./gradlew test`, screenshots of the screens at 1400, 1280, 800 and 420 px. A test reads the
  manifest of the extension: its links, commands, context keys and pictures exist.
- Found on the way: the row of screens pushed the player of Live below the window; heights now subtract it.
- Decisions: no tour in popups and no telemetry; a step is done when the data says so. The user layer stays off until
  asked for. VS Code hides a welcome text behind any message of the view, so without Node.js there is no message.
- The images in `docs/assets/screens/` are retaken, `live.gif` too.
- Left: the walkthrough and the notification were not looked at in a running IDE.
