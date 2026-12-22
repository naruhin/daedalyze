/**
 * The colour theme of the UI. CSS reacts only to `<html data-theme>`; see
 * theme.css, docs/design/calm.md and docs/design/redline.md.
 * - "ide" (the default): the calm look in the colours of the editor theme,
 *   or of the system's light or dark scheme in the browser.
 * - "light", "dark": the calm look with its own fixed palette.
 * - "redline": black with a red accent, condensed upper-case display type.
 */

export const THEMES = ["ide", "light", "dark", "redline"] as const;
export type ThemeName = (typeof THEMES)[number];
export const DEFAULT_THEME: ThemeName = "ide";

/** Name of a theme in menus; "ide" says what it follows in this shell. */
export function themeLabel(theme: ThemeName, host: string): string {
  switch (theme) {
    case "ide":
      return host === "vscode" ? "Follow editor" : "Follow system";
    case "light":
      return "Light";
    case "dark":
      return "Dark";
    case "redline":
      return "Redline";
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
    case "redline":
      return "Black with a red accent";
  }
}

/** localStorage key of the choice in the browser and the demo. */
export const THEME_KEY = "daedalyze.theme";

export const isTheme = (value: unknown): value is ThemeName =>
  (THEMES as readonly unknown[]).includes(value);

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
 * attribute; else the default ("ide").
 */
export function initialTheme({ host, query, attribute, stored }: ThemeSources): ThemeName {
  if (isTheme(query)) return query;
  if (host === "vscode") return isTheme(attribute) ? attribute : DEFAULT_THEME;
  if (isTheme(stored)) return stored;
  return isTheme(attribute) ? attribute : DEFAULT_THEME;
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
