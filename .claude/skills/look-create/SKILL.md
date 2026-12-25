---

name: look-create
description: Create a new look (theme) for the graph of the Live screen from a description in plain words, draw it, show pictures and change it until the person likes it. Use when someone wants a new look, theme, style or skin for Live, or wants to change one they are making.
argument-hint: "[what the world looks like]"
---

# Create a look for Live

The wish: $ARGUMENTS

`docs/LOOKS.md` holds the description to fill in, the steps, the commands and the rules. Read it first, then
`packages/ui/src/screens/live/looks/template.ts` and `look.ts`. The titles in `looks/index.ts` say what the other looks
are: for a wish close to one of them, read that one too.

1. **Describe.** Fill in the description from `docs/LOOKS.md`. Decide yourself what the wish leaves open. Ask only when
   there is no world at all to start from, and then once. Show the filled description, and go on without waiting: a
   picture says more. If the wish names a character, a brand, a film or a picture of somebody else, say that the
   repository takes only own drawings, and propose a world with the same mood.
2. **Make the file.** On `main`, start a branch `feat/look-<name>`; on another branch, stay there. Copy the template,
   add the entry to `ENTRIES`, and take a picture of the sheet before drawing: it has to work already.
3. **Draw** in this order, with a picture after each: the components, the links, the ground.
4. **Look at every picture yourself** before you show it, against the rules in `docs/LOOKS.md`:
   - Are not called, was called and at work different, also in the very small ones?
   - Can each kind be told from the others?
   - Is the link with a running call the first thing the eye finds, also where it is short and words lie on it?
   - On the graph: are all names readable, and does nothing lie on something else?
   - Is it recognisable as the world of the wish, without reading the title?

   Fix what fails, then go on.
5. **Show** the person the sheet and the graph (paths of the pictures), with two or three sentences on what is what, and
   ask what to change. Repeat from step 3 until they like it. Offer a sound only then.
6. **Finish.** Add the line to `CHANGELOG.md`, run `pnpm format` and `pnpm check`, and report what was made and what the
   checks said. Commit, push or open a pull request only when the person asks for it.

Change only the file of the look, its entry, and when needed its sign in `live.css` and its notes in `sound/score.ts`. A
wish that needs more than that is a change of the Live screen: say so before you make it.
