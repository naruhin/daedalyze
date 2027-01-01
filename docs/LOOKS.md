# Adding a look to Live

A look is how the graph of the Live screen is drawn: as a lake, as a city of blocks, as frogs. The graph itself, its
words, clicks and camera are the same in all of them. A look is one file that draws on a canvas, and one entry in a
list.

With Claude Code, say what you want and it goes through this page for you:

```
/look-create an airport: components are gates, a call is a plane between them
```

Without it, follow the steps below by hand.

## 1. Describe it

Copy these lines and fill them in. They become the comment at the top of the file of the look.

```
Name:
World:                      where are we?
A component is:             what a node looks like; how the kinds differ
An agent is:                often larger or another shape; the main agent is the largest
No call on a link:          what hangs there while nothing happens
A running call is:          what moves, from the agent to the component
An answer has just come:    what lights up and fades in a few seconds
Not called yet:             pale, asleep, dark
Was called:                 awake, still
Works now:                  what moves in place
Ground:                     what lies under the graph; calm, darker or lighter than the nodes
A work with a link is a:    a push, a build or a pod under the graph: one word for "Click a ... with an arrow"
A compaction:               rings that press in on the agent, or a scene of its own
Sound:                      none, or what is heard while a call runs
```

An example, the look Frogs:

```
Name:                       Frogs
World:                      a chat full of bad stickers
A component is:             an ugly frog in a hoodie of its colour, with the thing and the face of its kind
An agent is:                a larger frog in headphones or dark glasses
No call on a link:          a dim thin line
A running call is:          the tongue of the agent, with flies on it
An answer has just come:    the line is bright and fades
Not called yet:             asleep, one eye not quite shut
Was called:                 awake, looks aside
Works now:                  stares, and its line trembles
Ground:                     the dark ground of a chat with faint doodles, and light under who works
A work with a link is a:    frog
Sound:                      none
```

## 2. Make the file

1. Copy [`looks/template.ts`](../packages/ui/src/screens/live/looks/template.ts) to `looks/<name>.ts` in the same
   folder, and rename its class. The template is a whole look: it works before you change a line.
2. Put your description in the place of the comment at the top.
3. Add the look to `ENTRIES` in [`looks/index.ts`](../packages/ui/src/screens/live/looks/index.ts): `value` (the name of
   the file: one word, lowercase), `label` on the button, `title` (what a call looks like, and what a component that
   works does), `door` (the word for a work with a link) and `make`. The button, the memory of the choice and the tests
   take it from there.
4. Draw. A look has these parts; all fields they get are described in
   [`looks/look.ts`](../packages/ui/src/screens/live/looks/look.ts), next to helpers for colours, lights, ways and
   layers.

| Part      | Needed | What it does                                                                                   |
| --------- | ------ | ---------------------------------------------------------------------------------------------- |
| `room`    | yes    | The share of the height for the graph: `1`, or less to leave room for scenery at the bottom    |
| `head`    | no     | The same at the top, for scenery above the graph; `under` gets its edge as `top`               |
| `own`     | no     | Colours of its own; without them the look follows the theme of the page                        |
| `way`     | no     | How a link runs: a curve by default, or `slantWay` and `pieceWay` for straight pieces          |
| `link`    | yes    | One link: `open` while a call runs, `warm` from 1 to 0 after the answer                        |
| `body`    | yes    | One component; returns the colour for the icon of its kind, or nothing to leave it out         |
| `take`    | no     | The finished graph without words, for effects over all of it, such as a reflection             |
| `under`   | yes    | What lies under the graph                                                                      |
| `squeeze` | no     | A compaction of an agent, for `squeezeMs` milliseconds; without it rings press in on the agent |

What the canvas adds itself, so leave room for it:

- **The icon of the kind**, in the colour `body` returns: in the middle of the component, about as large as its radius
  `r`.
- **The names** of the components begin right outside `r`, and an agent that works has rings around it. Stay within 1.1
  `r` of the middle in every direction, with roofs, ears and hats too: draw the body smaller instead.
- **The words of a call**, such as `running · 3s`, lie on the middle of its link, and many links are short. So the whole
  link has to show that a call runs, not one thing in the middle of it: colour all of it, and let several things ride on
  it (`signals` spreads them).

Two things a look may show, or leave out:

- **The weather** (`fill` of the scene): how full the context of the main agent is, from 0 to 1, where it is usually
  compacted. A look with a sky takes its painters from
  [`looks/weather.ts`](../packages/ui/src/screens/live/looks/weather.ts): evening, rain, lightning. Then its entry gets
  `weather`, the words that explain it under the graph. While nobody knows the limit, `fill` is 0 and the day stays clear.
- **A failure** (`failed` of a component): its last call failed, and the user has not opened it since. In Blocks the
  smoke of such a machine is red. The canvas puts a `✕` with the count on every look anyway.

## 3. Look at it

```sh
# Every kind, large and small, asleep, awake and at work, and a link in its three states
pnpm --filter @daedalyze/ui shot look --query look=<name> --size 1500,1000

# On the graph, with a made-up session that plays
pnpm --filter @daedalyze/ui shot live --query vendor=claude-code --query session=demo \
  --query level=all --query look=<name> --size 1500,1000 --motion --after 3000,6000
```

The pictures are in `packages/ui/shots/`; take one at a time. Without `--motion` they show the look with reduced motion:
a still frame. `--query full=0.97` fills the context, for the weather. To see it move, start `pnpm --filter @daedalyze/ui dev` and open `/demo.html?route=look&look=<name>`, or
`/demo.html?route=live&vendor=claude-code&session=demo&look=<name>`.

The map of the running sessions uses the look too, with nothing to add for it: every session is a main agent in all its
states, and around it, very small, stand up to 16 components it has called, with their links (`crowd.ts`). To see it: `/demo.html?route=live&view=map&look=<name>`.

On the sheet each kind is at work (large), was called and not called yet (next to it, from the top), and all three again
very small, as in a large harness. The works from `approval` to `test` stand on the graph only when a page around Live
sends them, so check them on the sheet.

## The rules

1. **What moves is happening now.** A link moves only while it is `open`, a component only while it is `active`, the
   ground only by the `now` and `busy` of its scene. With `still` (reduced motion) nothing moves, and it is still clear
   which call runs. The tests check this for every look.
2. **Nobody has to guess the state.** Not called, was called and at work differ at a glance, also when very small. A
   running call is the strongest thing on the screen; an answer that has just come is weaker than it.
3. **Every kind is told from the others:** by its icon, or by a drawing that says the same.
4. **The words stay readable.** Names lie on the ground right under the components: keep it calm and of one brightness,
   without fine patterns or large shapes that move.
5. **The scenery stays in its place.** What belongs to the world moves with the graph when the user drags it (`onMap`).
   Only a plain background stays with the screen (`onGround`).
6. **Paint a picture once.** What does not change goes into `Layers.once`, or into a canvas that is kept in a field of
   the class. Never keep it in a constant of the module: the browser may empty all canvases, and then a new look is
   made. Pixels that take long to compute may stay in one, as numbers (`gases` in `space.ts`). Take chance from
   `dice`, not from `Math.random`, so that every frame is the same.
7. **Everything is your own work, drawn by code.** No pictures, sounds, logos or characters of others, not even traced.

## Extras

- **The sign.** The line "Click a ... with an arrow" can be dressed as the look: `.lv-doors[data-look="<name>"]` in
  [`live.css`](../packages/ui/src/screens/live/live.css).
- **Sound.** Notes are written in [`sound/score.ts`](../packages/ui/src/screens/live/sound/score.ts): add the look to
  `Song` and `isSong`, its step, phrase and greeting, and its notes to `score`. Without a call there is silence;
  only a compaction may sound without one (`ALARM`). Start
  without a sound, and add it when the picture is done.

## 4. Before the pull request

- `pnpm format` puts the code in shape, and `pnpm check` passes. For the looks alone:

  ```sh
  pnpm exec vitest run packages/ui/test/live-looks.test.ts packages/ui/test/live-restore.test.tsx
  ```

- A line in `CHANGELOG.md` under Unreleased. If a line there counts the looks, count yours too.
- The sheet and one picture of the graph are in the pull request. They hold made-up data only.
