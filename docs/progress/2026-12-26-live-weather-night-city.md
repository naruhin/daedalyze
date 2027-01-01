# Live: weather for the context, red smoke, Night city

- **Weather** (`packages/ui/src/screens/live/looks/weather.ts`): how full the context of the main agent is, drawn as the
  sky of a look. Up to 55% of the size where it is usually compacted the day is clear, then it gets dark; from 84% on
  clouds gather, and at 90%, where **Notify me** speaks too, there is a storm with rain and lightning. After the
  compaction it is day again. Blocks and Isles have all of it; Night city, where it is dark anyway, has rain and lightning.
- The size is the one the context panel shows (`headroomOf`). While nobody knows it, there is no weather: nothing is
  guessed. When a session is played again, the weather is that of the moment.
- The rule of the looks holds: rain falls, clouds drift and lightning strikes only while the session works. When it
  waits, only the dark stays. With reduced motion nothing moves.
- **Red smoke** in Blocks: the last call of this machine failed. It goes away when the user opens the machine or when a
  later call succeeds. It hangs still until the machine works again.
- **Night city**, the 16th look. A running call is a row of long trams, not one small one: the words of a call lie on the
  middle of its link and hid it.
- A look gets two new things: `fill` in its scene and `failed` in a component. `docs/LOOKS.md` says how to use them.
- The demo takes `?full=0.97`: how full the context is before its first step.
- Checked: `packages/ui/test/live-looks.test.ts` (when it rains, that nothing moves without work, the smoke) and
  `live.test.tsx` (the share of the limit, which components failed last); by eye on the demo in all three looks.
- Left: the other looks have no weather. Under water, in space or on paper it would say nothing at a glance.
