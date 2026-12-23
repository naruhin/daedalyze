import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  contentSecurityPolicy,
  makeNonce,
  messageHtml,
  resolveTheme,
  webviewHtml,
} from "../src/html.ts";

// Shape of packages/ui/dist/index.html as Vite builds it with base "./".
const BUILT = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Daedalyze</title>
    <script type="module" crossorigin src="./assets/index-BBcYa-9e.js"></script>
    <link rel="stylesheet" crossorigin href="./assets/style-NwegcioA.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

const SOURCE = "https://file+.vscode-resource.vscode-cdn.net";
const options = {
  cspSource: SOURCE,
  nonce: "abc123+/=",
  asset: (path: string) => `${SOURCE}/ext/media/ui/${path}`,
};

describe("webviewHtml", () => {
  const html = webviewHtml(BUILT, options);

  it("rewrites relative asset URLs to webview URIs", () => {
    expect(html).toContain(`src="${SOURCE}/ext/media/ui/assets/index-BBcYa-9e.js"`);
    expect(html).toContain(`href="${SOURCE}/ext/media/ui/assets/style-NwegcioA.css"`);
    expect(html).not.toContain("./assets/");
  });

  it("tags the script with the nonce and drops crossorigin", () => {
    expect(html).toMatch(/<script nonce="abc123\+\/=" type="module" src=/);
    expect(html).not.toContain("crossorigin");
  });

  it("adds a strict CSP as the first element of the head", () => {
    expect(html).toMatch(
      /<head>\s*<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-abc123\+\/='; style-src https:\/\/file\+\.vscode-resource\.vscode-cdn\.net 'unsafe-inline'; img-src https:\/\/file\+\.vscode-resource\.vscode-cdn\.net data:; font-src https:\/\/file\+\.vscode-resource\.vscode-cdn\.net">/,
    );
  });

  it("replaces an existing CSP and keeps absolute and data URLs", () => {
    const out = webviewHtml(
      `<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body><img src="data:image/png;base64,AA"><a href="https://example.com">x</a><script>1</script></body></html>`,
      options,
    );
    expect(out).not.toContain("default-src *");
    expect(out).toContain('src="data:image/png;base64,AA"');
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain('<script nonce="abc123+/=">1</script>');
  });

  it("does not map URLs that climb out of the bundle", () => {
    const out = webviewHtml('<head></head><script src="../secret.js"></script>', options);
    expect(out).toContain('src="../secret.js"');
  });

  it("handles the real UI build when present", () => {
    const file = new URL("../../../packages/ui/dist/index.html", import.meta.url);
    if (!existsSync(file)) return;
    const out = webviewHtml(readFileSync(file, "utf8"), options);
    expect(out).toContain("Content-Security-Policy");
    expect(out).not.toMatch(/(src|href)="\.\//);
    for (const tag of out.match(/<script\b[^>]*>/g) ?? []) expect(tag).toContain("nonce=");
  });
});

describe("theme", () => {
  it("sets data-theme on <html>, replacing the bundle's default", () => {
    const out = webviewHtml(
      '<!doctype html><html lang="en" data-theme="daedalyze"><head></head></html>',
      { ...options, theme: "ide" },
    );
    expect(out).toContain('<html lang="en" data-theme="ide">');
    expect(out.match(/data-theme=/g)).toHaveLength(1);
    expect(webviewHtml(BUILT, { ...options, theme: "daedalyze" })).toContain(
      '<html lang="en" data-theme="daedalyze">',
    );
  });

  it("leaves the page alone without a theme", () => {
    expect(webviewHtml(BUILT, options)).toContain('<html lang="en">');
  });

  it("follows the setting, else the editor's colours", () => {
    for (const theme of ["ide", "light", "dark", "daedalyze"]) {
      expect(resolveTheme(theme)).toBe(theme);
    }
    expect(resolveTheme(undefined)).toBe("ide");
    expect(resolveTheme("neon")).toBe("ide");
    // The old name of the brand theme, still in saved settings.
    expect(resolveTheme("redline")).toBe("daedalyze");
  });
});

describe("contentSecurityPolicy", () => {
  it("allows no default source and no inline scripts", () => {
    const csp = contentSecurityPolicy("vscode-src", "n");
    expect(csp.startsWith("default-src 'none'")).toBe(true);
    expect(csp).toContain("script-src 'nonce-n'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
  });
});

describe("makeNonce", () => {
  it("is random base64", () => {
    const a = makeNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(a.length).toBeGreaterThanOrEqual(22);
    expect(makeNonce()).not.toBe(a);
  });
});

describe("messageHtml", () => {
  it("escapes the text and allows no scripts", () => {
    const html = messageHtml("src", "Title <b>", "a <script>alert(1)</script>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("default-src 'none'");
  });
});
