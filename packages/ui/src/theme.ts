/**
 * The colour theme of the UI. CSS reacts only to `<html data-theme>`; see
 * theme.css, docs/design/calm.md and docs/design/daedalyze.md.
 * - "ide" (the default in an editor): the calm look in the colours of the editor theme,
 *   or of the system's light or dark scheme in the browser.
 * - "light", "dark": the calm look with its own fixed palette.
 * - "daedalyze" (the default in the browser): the brand theme, graphite with a red accent and condensed headings.
 */

export const THEMES = ["ide", "light", "dark", "daedalyze"] as const;
export type ThemeName = (typeof THEMES)[number];
/** In an editor the panel takes its colours; the browser page shows the brand. */
export const DEFAULT_THEME: ThemeName = "ide";
export const BROWSER_THEME: ThemeName = "daedalyze";

/** Name of a theme in menus; "ide" says what it follows in this shell. */
export function themeLabel(theme: ThemeName, host: string): string {
  switch (theme) {
    case "ide":
      return host === "vscode" ? "Follow editor" : "Follow system";
    case "light":
      return "Light";
    case "dark":
      return "Dark";
    case "daedalyze":
      return "Daedalyze";
  }
}

/** One line on each theme, for menus and the palette. */
export function themeHint(theme: ThemeName, host: string): string {
  switch (theme) {
    case "ide":
      return host === "vscode" ? "The colours of the editor theme" : "Light or dark, as the system";
    case "light":
      return "Light grey and white, a blue accent";
    case "dark":
      return "Dark grey, a blue accent";
    case "daedalyze":
      return "Graphite, a red accent";
  }
}

/** localStorage key of the choice in the browser and the demo. */
export const THEME_KEY = "daedalyze.theme";

export const isTheme = (value: unknown): value is ThemeName =>
  (THEMES as readonly unknown[]).includes(value);

/** A theme from a saved value or a link; "redline" is the old name of "daedalyze". */
export const toTheme = (value: unknown): ThemeName | undefined =>
  value === "redline" ? "daedalyze" : isTheme(value) ? value : undefined;

export interface ThemeSources {
  /** Where the bundle runs: in VS Code the extension sets the attribute from its setting. */
  host: "vscode" | "browser" | "test";
  /** `?theme=` of the page address (demo, screenshots). */
  query?: string | null;
  /** `data-theme` already on `<html>`: set by the shell, or the static default. */
  attribute?: string | null;
  /** The choice saved in the browser. */
  stored?: string | null;
}

/**
 * The theme at start: `?theme=` first; in VS Code the attribute the extension
 * wrote from `daedalyze.theme`; elsewhere the saved choice, then the
 * attribute (the page itself says "daedalyze"); else the default of the host.
 */
export function initialTheme({ host, query, attribute, stored }: ThemeSources): ThemeName {
  const fallback = host === "browser" ? BROWSER_THEME : DEFAULT_THEME;
  const saved = host === "vscode" ? undefined : toTheme(stored);
  return toTheme(query) ?? saved ?? toTheme(attribute) ?? fallback;
}

/** Sets the attribute the CSS keys on. */
export function applyTheme(theme: ThemeName): void {
  if (typeof document === "undefined") return;
  if (document.documentElement.dataset.theme !== theme) {
    document.documentElement.dataset.theme = theme;
  }
}

/** The saved choice, if storage is reachable (it is not in some sandboxed frames). */
export function storedTheme(): string | null {
  try {
    return globalThis.localStorage?.getItem(THEME_KEY) ?? null;
  } catch {
    return null;
  }
}

/**
 * Keeps the choice across reloads in the browser and the demo. In VS Code the
 * setting `daedalyze.theme` is the lasting choice; a switch in the header
 * holds for the session of the panel.
 */
export function saveTheme(theme: ThemeName, host: ThemeSources["host"]): void {
  if (host === "vscode") return;
  try {
    globalThis.localStorage?.setItem(THEME_KEY, theme);
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}
