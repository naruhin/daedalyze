# Live: the map of the running sessions in every look

- The map had the world of the look Blocks only. Now the looks stand over it as over the graph, and the choice is the same one
  (`daedalyze.live.look`): a session opened from the map is shown in the look of the map.
- `packages/ui/src/screens/live/crowd.ts` draws the map in any look with what the look has already: its main agent (`body`)
  for every session and its scenery (`under`). A new look needs nothing for the map. Blocks keeps its islands
  (`archipelago.ts`); both are a `World` for `SessionMap.tsx`.
- What a session does is said in the same way in every look: two arcs run around it while it works; a beacon with rings and a
  `!` or `?` while it is stopped until the user answers; a tick when it has finished; faint with `zz` when that was an hour
  ago or more.
- Every session has a colour of its own from its id; a taken colour is not given twice while others are free.
- The look is chosen in the menu the graph has.
- Checked: `packages/ui/test/live-map.test.tsx` compares two moments of every state in all looks, and that nothing is painted
  again while nothing moves; by eye all looks in the demo (`?route=live&view=map&look=<name>`), light and dark, wide and
  narrow.
- Left: the weather of a look stays clear on the map. How full the context is, is known only of an open session.
