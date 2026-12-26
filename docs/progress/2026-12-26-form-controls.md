# Checkboxes and radio buttons in the colours of the theme

- `packages/ui/src/theme.css` draws them for every screen, instead of `accent-color` in one form.
- Reason: Opera GX paints its own and leaves out `accent-color`; they were white and blue in the dark theme (seen by the user).
- Checked: the workflow form in headless Opera GX (dark, light, with the focus on a checkbox) and in Edge. With forced colours the
  browser draws them again.
