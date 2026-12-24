# Calm: the calm look of the Daedalyze UI

The calm look of the web UI (`packages/ui`) in the VS Code panel, in JCEF and in the browser. The
reference is IDE settings and extension panels: neutral gray surfaces, one blue accent, rounded
corners, the IDE's interface font, sentence case. The Daedalyze brand theme
(`docs/design/daedalyze.md`) is optional: the same layout with its own palette, heading font and cards
on Context.

## Themes

| `data-theme` | Name in the menu                       | Colors                                                                                 |
| ------------ | -------------------------------------- | -------------------------------------------------------------------------------------- |
| `ide`        | Follow editor (VS Code), Follow system | the `--vscode-*` variables; where they are missing, the palette below by the OS scheme |
| `light`      | Light                                  | the light palette, editor variables are not used                                       |
| `dark`       | Dark                                   | the dark palette, editor variables are not used                                        |
| `daedalyze`  | Daedalyze                              | the fixed palette of the brand theme                                                   |

- In the IDE extension the default is `ide`: the editor's colors, including those of a high-contrast
  theme. In the web interface (`daedalyze ui`) the default is `daedalyze`.
- The choice is in the settings menu of the header (the sliders icon) and in the command palette
  ("Theme: …"). In the browser it is stored in `localStorage` (`daedalyze.theme`). In VS Code it
  applies to the open panel; the item "Keep it in settings…" opens the `daedalyze.theme` setting.
- `?theme=ide|light|dark|daedalyze` in the demo address picks the theme for screenshots.

## Palette

Set once in `:root` through `light-dark()`: the scheme comes from `color-scheme` (the OS in `ide`,
fixed in `light` and `dark`; in VS Code, from the class `body.vscode-light|dark`). At build time
Lightning CSS expands `light-dark()` into the variables `--lightningcss-light|dark`.

| Role                        | Light                                   | Dark                                    |
| --------------------------- | --------------------------------------- | --------------------------------------- |
| page `--dz-bg`              | `#ffffff`                               | `#1c1c1e`                               |
| rails `--dz-panel`          | `#f5f5f7`                               | `#161618`                               |
| card `--dz-card`            | `#ffffff`                               | `#2c2c2e`                               |
| menu `--dz-raised`          | `#ffffff`                               | `#2c2c2e`                               |
| field `--dz-input`          | `#ffffff`                               | `#2c2c2e`                               |
| hover `--dz-hover`          | `#f0f0f2`                               | `#2c2c2e`                               |
| selection `--dz-selected`   | `#dcebfd`                               | `#153a63`                               |
| line `--dz-border`          | `#e5e5ea`                               | `#303033`                               |
| border `--dz-border-strong` | `#d2d2d7`                               | `#424245`                               |
| text `--dz-fg`              | `#1d1d1f`                               | `#f5f5f7`                               |
| secondary `--dz-muted`      | `#636368`                               | `#a1a1a6`                               |
| accent                      | `#0071e3`                               | `#0a84ff`                               |
| button                      | `#0071e3`                               | `#0071e3`                               |
| link                        | `#0066cc`                               | `#409cff`                               |
| error / warning / info / ok | `#c9001a` `#8f5200` `#0066cc` `#1d7a35` | `#ff6961` `#ffb340` `#64b5ff` `#30db5b` |

The reference is macOS: neutral grays, the system blue and the system colors in their text variants.
Secondary text is at least 5.2:1, links and level colors at least 4.7:1 on any surface, white on the
button 4.7:1. In the `ide` theme a card is the page background with 3.5% of the text color, so it
stands out slightly from the page in any editor theme.

## Rules

1. **One accent.** Blue marks the primary button, a pressed filter, focus, links and the menu item
   under the cursor. The current tab and the selected segment are gray. Finding levels differ by hue,
   icon and word.
2. **Sentence case.** No all caps and no condensed font. The system font (SF on macOS, Segoe UI
   Variable on Windows). The page title is 26 px / 700, large numbers are 22–34 px with tracking
   slightly below zero; sections are 14 px / 600.
3. **Fill instead of a border.** Buttons, chips and search use `--dz-control-fill`. In a high-contrast
   editor theme `--dz-fill-edge` (`--vscode-contrastBorder`) brings the border back.
4. **Segments as in macOS.** A gray tray, the selected item is raised (`--dz-thumb`, a soft shadow).
5. **Popups are translucent.** Menus and the command palette have a background blur and a large soft
   shadow; with `prefers-reduced-transparency` and `prefers-contrast: more`, a solid background.
6. **Rounded corners.** 6 px on small elements, 8 px on buttons, segments and tabs, 10 px on areas,
   12 px on popups, pills for counters and chips.

## Rows instead of cards

Lists in the calm look are tables: shared columns, rows separated by a 1 px line. Borders remain
on popups and on input fields.

- **Context.** The metrics are one strip without tiles. Components are rows of "kind, name and load
  reason, usage, tokens". List views: Details, What-if, Treemap.
- **Fix queue.** The first finding comes right below the filters; the keys are below the list; the
  reason for the place in the queue is in the tooltip of the number on the right.
- **Sessions.** A table with column names; the outcome is a dot and a word.
- **Vendors.** Two sides of one table. Only differences have color; "same" is in secondary text.
- **Session page.** The header has no card; key moments have no borders, except the current one.
- **Usage map.** An expanded group is a heading without a border; rows are a fill and a kind stripe.
- **Navigation.** Four groups in the top bar; the screens of the current group are a row under it, with the gray
  fill of a selected segment. Its height is `--dz-subnav-h`: what fills the window subtracts it.
- **Terms.** An explained word has a dotted underline, not the color of a link. Its text opens in a popup.
- **Not in config.** The interface says "Not in config", not "Ghost".
- **Provenance marks** (`logs`, `config`, `est`) are an icon and a word without a border.
- **Bad news is never in the accent color** (dead weight, 0 uses): blue here means links.

## CSS structure

- `src/theme.css`: tokens and base component rules.
- `src/calm.css`: the row layout (the section above), shared by all themes. Selectors start
  with `:root:root` to win over the screens' CSS in any file order. The Context component rows
  are limited by `:not([data-theme="daedalyze"])`: the brand theme shows them as cards.
- `src/brand.css`: the Daedalyze theme (`docs/design/daedalyze.md`).
- Text in the markup is never written in all caps.
