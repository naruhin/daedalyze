# The Live screen has looks, levels of detail, signals and sound

- **Looks.** The graph of Live can be drawn in 14 ways, chosen above it and remembered by the browser. `Classic` is
  closest to the graph as it was; the others are Lake, Space, Neon, Circuit, Blocks, Metro, Reef, Ink, Isles, Concert,
  Cat, OIIA and Frogs. Each is one class with the interface `Look` (`packages/ui/src/screens/live/looks/look.ts`) and
  draws links, bodies and the ground on the same canvas; positions, sizes, labels and clicks stay in `LiveCanvas.tsx`.
  Everything is drawn by code: there are no images and no recordings, so nothing of others is in the repository. That
  is also true for the cat of OIIA, a small software renderer (`looks/tabby.ts`), and for its voice
  (`sound/voices.ts`).
- **What moves is happening now.** A link moves only while a call runs on it, a component only while it works, and all
  of it stands still while the session waits. `packages/ui/test/live-looks.test.ts` holds every look to this, also
  with `prefers-reduced-motion`.
- **How much is shown.** "Show unused" is replaced by four levels: Everything, In use, Used a lot, Main only
  (`detail.ts`). A component can be taken off the graph and put back; a search finds it and the camera flies there.
  What works now or needs the user is shown at every level. Labels no longer lie on each other or on nodes
  (`labels.ts`).
- **Signals.** A session that waits for the user, a call that runs far longer than usual and calls that keep failing
  are named in the corner of the graph with a lamp; a click flies there (`alerts.ts`).
- **Sound.** Concert, Cat and OIIA play while calls run, made with Web Audio; a button next to the looks switches it
  off, and the browser remembers it. The other looks are silent. In Concert every kind of component has its part, so
  the sound says what works.
- **A page around the UI.** When the UI is in a frame of a page named by `--frame-ancestor`, that page may send work
  done outside of the session (an approval, a push, a build, a deploy, a pod, a test) and it stands under the graph; a
  click is told back to the page, and so is a click on "Terminal" (`shell/host.ts`, `works.ts`). Without a frame no
  message is read or sent, and neither the works nor the button exist.
- **After a loss of the graphics memory** (a game starts, the driver restarts) the browser empties every canvas, also
  the pictures a look painted once: the blocks and the ground were gone. `LiveCanvas.tsx` listens to `contextrestored`
  and makes the look anew (`packages/ui/test/live-restore.test.tsx`).
- Checked: `pnpm check`; every look in Chrome on Windows on a running session, in a frame of another local page; the
  screen without a frame: no works and no Terminal button. The sound was measured offline (level, clipping, vowels).
- Decision to confirm: the first look is Blocks until another is chosen (`FIRST` in `looks/index.ts`).
- Left: the looks were not tried in the VS Code and JetBrains panels.
