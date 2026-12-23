import { redact } from "@daedalyze/runner";

/** Longest text of a call that is sent; the feed shows one line. */
const MAX = 300;

/** A longer text (a script in a heredoc) is not read to its end. */
const READ = 20_000;

const CUT = "[REDACTED]";

/** Secrets as commands and URLs carry them; `redact` knows the shapes of keys and tokens. */
const SECRETS: [RegExp, string][] = [
  // A key whose end is not in the command.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*/g, CUT],
  // Authorization: token abc
  [/\b((?:proxy-)?authorization\s*[:=]\s*)[^"'\r\n]+/gi, `$1${CUT}`],
  // GITHUB_TOKEN=abc, $env:DB_PASSWORD = "a b"
  [
    /\b(\w*(?:password|passwd|pwd|passphrase|secret|token|api_?key|access_?key|private_?key|credentials?)\w*\s*=\s*)("[^"]*"|'[^']*'|[^\s"'&;|]+)/gi,
    `$1${CUT}`,
  ],
  // --password abc, --api-key=abc
  [
    /((?<![\w-])--?[\w-]*(?:password|passwd|passphrase|secret|token|api-?key|access-?key|private-?key)(?:\s+|=))(?!-)("[^"]*"|'[^']*'|[^\s"']+)/gi,
    `$1${CUT}`,
  ],
  // curl -u user:abc
  [/(\s(?:-u|--user)[\s=]+["']?[^\s:"']+:)[^\s"']+/g, `$1${CUT}`],
  // ?key=abc&sig=abc
  [/([?&](?:key|sig|signature|code|auth|x-amz-[\w-]+)=)[^&\s"'#]+/gi, `$1${CUT}`],
];

/** A Windows path as Git Bash writes it: `C:\Users\me` is `/c/Users/me`. */
const bashPath = (path: string | undefined): string | undefined =>
  path && /^[a-z]:[\\/]/i.test(path) ? `/${path[0]?.toLowerCase()}${path.slice(2)}` : undefined;

/**
 * The text of a call as clients get it: one line without known secrets, e-mail
 * addresses and the user's paths, cut to a length for the screen. Secrets go
 * first, so that a cut cannot leave half of one. It knows common forms only.
 */
export function callText(
  text: string,
  paths: { root?: string; home?: string } = {},
  max = MAX,
): string {
  let out = text.slice(0, READ);
  for (const [re, by] of SECRETS) out = out.replace(re, by);
  const root = bashPath(paths.root);
  const home = bashPath(paths.home);
  out = redact(out, paths).text;
  if (root || home)
    out = redact(out, { ...(root ? { root } : {}), ...(home ? { home } : {}) }).text;
  out = out.replace(/\s+/g, " ").trim();
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}
