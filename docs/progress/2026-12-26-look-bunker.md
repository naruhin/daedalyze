# Live has a look with a shelter, and a look can draw a compaction

- New look Bunker (`packages/ui/src/screens/live/looks/bunker.ts`): the main agent is the keeper in a round command post, every
  kind of component is a room with its machine, couriers run through the tunnel of a running call. A room nobody called is dark
  and empty. Tools of all vendors get a room by the beginning of their name (`TOOL_ROOMS`): terminal, library, radar, periscope,
  board with plans; all others a workshop. Above the graph is the dead land with the hatch.
- The contract of a look has two new optional parts: `squeeze` draws a compaction, `squeezeMs` says for how long. Looks without
  them keep the rings that press in on the agent. In Bunker raiders break through the rock and carry the context away in crates;
  the holes open where no room stands. With reduced motion the scene stands in its middle.
- `head` leaves room above the graph, as `room` does below it, and `under` gets the upper edge of the graph as `top`.
- Sound: song `bunker` in `sound/score.ts`, with eight new voices. A compaction is the first thing that sounds without a call: only
  in a song with an entry in `ALARM`, and only when it is seen, not when the player jumps over it.
- The sheet of a look (`?route=look`) shows the compaction of a look that has one, and with `tools=Bash,Read` rooms of tools.
- Checked: tests of the rules for all looks, new tests of the compaction, pictures of the sheet and of the demo session in Chrome.
  The songs were rendered in headless Chrome and their levels compared with Concert; nobody has listened to them yet. A frame with 40
  components costs 10.5 ms without a graphics card (Frogs: 8.6 ms).
- Decision: the wish was the style of a known game. The repository takes only own drawings, so the look has the mood of a shelter
  from the fifties and no names, characters or signs of others.
- Left: a look at it in Opera GX, VS Code and JetBrains, and on a real session with a compaction.
