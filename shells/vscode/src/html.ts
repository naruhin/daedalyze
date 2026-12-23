import { randomBytes } from "node:crypto";

/** A fresh CSP nonce: 128 random bits, base64. */
export function makeNonce(): string {
  return randomBytes(16).toString("base64");
}

/** The Content-Security-Policy of the webview: only our own nonce-tagged scripts run. */
export function contentSecurityPolicy(cspSource: string, nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `img-src ${cspSource} data:`,
    `font-src ${cspSource}`,
  ].join("; ");
}

/** Colour themes of the UI: `<html data-theme>` (packages/ui/src/theme.ts). */
const UI_THEMES = ["ide", "light", "dark", "daedalyze"] as const;
export type UiTheme = (typeof UI_THEMES)[number];

/**
 * The theme for the webview: the setting `daedalyze.theme` when it names a
 * theme, else "ide", the colours of the editor theme (a high-contrast editor
 * theme included). "redline" is the name "daedalyze" had in 0.1.0.
 */
export function resolveTheme(explicit: unknown): UiTheme {
  if (explicit === "redline") return "daedalyze";
  return (UI_THEMES as readonly unknown[]).includes(explicit) ? (explicit as UiTheme) : "ide";
}

export interface HtmlOptions {
  cspSource: string;
  nonce: string;
  /** Maps a bundle-relative path (`assets/index.js`) to a webview URI. */
  asset(path: string): string;
  /** Set as `<html data-theme>`, so the page starts in the right theme without a flash. */
  theme?: UiTheme;
}

const escapeAttribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** A bundle-relative URL: `./assets/x.js`, `assets/x.js`; not `https:`, `data:`, `//host`, `#id`, `/x`. */
function relativeAsset(url: string): string | undefined {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) || url.startsWith("/") || url.startsWith("#")) {
    return undefined;
  }
  const path = url.replace(/^\.\//, "").replace(/[?#].*$/, "");
  if (path === "" || path.split("/").some((segment) => segment === ".." || segment === ".")) {
    return undefined;
  }
  return path;
}

/**
 * Turns the `index.html` of the UI bundle (built with relative `./assets/…`
 * URLs) into the webview page: asset URLs go through `asWebviewUri`, every
 * script gets the nonce, `crossorigin` is dropped (webview resources are
 * served by VS Code, not by a CORS-aware origin) and a strict CSP is added.
 */
export function webviewHtml(html: string, options: HtmlOptions): string {
  const csp = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(
    contentSecurityPolicy(options.cspSource, options.nonce),
  )}">`;
  let out = html
    // Only our policy applies.
    .replace(/<meta[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>\s*/gi, "")
    .replace(/\s+crossorigin(=("[^"]*"|'[^']*'|[^\s>]*))?(?=[\s>/])/gi, "")
    .replace(
      /(<(?:script|link|img|source)\b[^>]*?\s(?:src|href)=)(["'])([^"']*)\2/gi,
      (whole, prefix: string, quote: string, url: string) => {
        const path = relativeAsset(url);
        return path === undefined
          ? whole
          : `${prefix}${quote}${escapeAttribute(options.asset(path))}${quote}`;
      },
    )
    .replace(/<script\b(?![^>]*\snonce=)/gi, `<script nonce="${options.nonce}"`);
  if (options.theme) out = withTheme(out, options.theme);
  out = /<head[^>]*>/i.test(out)
    ? out.replace(/<head[^>]*>/i, (head) => `${head}\n    ${csp}`)
    : `${csp}\n${out}`;
  return out;
}

/** Sets `data-theme` on the `<html>` tag, replacing the bundle's static default. */
function withTheme(html: string, theme: UiTheme): string {
  if (!/<html\b/i.test(html)) return html;
  return html.replace(/<html\b([^>]*)>/i, (_tag, attributes: string) => {
    const rest = attributes.replace(/\s+data-theme=("[^"]*"|'[^']*'|[^\s>]*)/gi, "");
    return `<html${rest} data-theme="${theme}">`;
  });
}

/** A page without scripts, for when the UI bundle cannot be loaded. */
export function messageHtml(cspSource: string, title: string, text: string): string {
  const escapeText = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'">
    <title>${escapeText(title)}</title>
    <style>
      body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 1.5rem; }
      code { font-family: var(--vscode-editor-font-family); }
    </style>
  </head>
  <body>
    <h2>${escapeText(title)}</h2>
    <p>${escapeText(text)}</p>
  </body>
</html>`;
}
