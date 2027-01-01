# Live: the map shows what each session has called

- All sessions on the map looked alike: the coast and the trees of an island came from the id of the session, and an agent
  stood alone. Now the components a session has called stand around it: tools, MCP servers, skills, commands and subagents,
  larger with more calls; the agent itself grows too. A link moves while a call runs. In Blocks they are machines with paths
  to the robot, and the island grows to carry them.
- Hooks and instructions are left out: they come with the harness and made all sessions alike again.
- `live/crews` (`packages/server/src/live-crew.ts`) tells it for all running sessions, at most 16 components each. It is asked
  only while the map is on screen. The server follows the logs as for an open session and folds only what is new into one
  `LiveModel` per session; an answer after the first one takes no longer than reading what was added.
- The page looks every two seconds, and most calls are shorter: a component whose calls have grown since the last look
  counts as in use until the next one.
- The logs of long sessions are read in parts of 16 MB now (`JsonlTail.read(limit)`), also for an open session. A log of
  430 MB took 700 MB of heap at once before, now 200 MB, with the same events.
- A place around an agent belongs to one component for as long as it is shown (`slots.ts`), so nothing jumps when another
  one is called.
- Checked: `packages/server/test/live.test.ts`, `packages/ui/test/live-map.test.tsx` (every look), by eye all looks in the
  demo, light and dark, wide and narrow.
- Left: a session only the page around Live tells of stands without components, since its log is not read here.
