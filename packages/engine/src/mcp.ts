/** What the command line of an MCP server says about the package it starts. */

/** Options of a launcher that take the next word as their value. */
interface Launcher {
  /** Options that name the package, instead of the first plain word. */
  names: readonly string[];
  /** Options that name further packages. */
  adds?: readonly string[];
  /** Other options with a value. */
  values: readonly string[];
  python?: true;
}

const NPM: Launcher = {
  names: ["-p", "--package"],
  values: [
    "-c",
    "--call",
    "-w",
    "--workspace",
    "--registry",
    "--prefix",
    "--cache",
    "--userconfig",
    "--loglevel",
    "--node-options",
  ],
};
const UV: Launcher = {
  names: ["--from"],
  adds: ["--with", "-w"],
  values: [
    "-p",
    "--python",
    "--index",
    "--index-url",
    "-i",
    "--default-index",
    "--extra-index-url",
    "--find-links",
    "-f",
    "--with-editable",
    "--with-requirements",
    "--refresh-package",
    "--cache-dir",
    "--directory",
    "--project",
    "--env-file",
    "--config-file",
  ],
  python: true,
};
const PIPX: Launcher = {
  names: ["--spec"],
  adds: ["--with"],
  values: ["--python", "--index-url", "-i", "--pip-args"],
  python: true,
};

/** The first words of a command that downloads a package and runs it. */
const LAUNCHERS: readonly [words: string, launcher: Launcher][] = [
  ["npx", NPM],
  ["pnpx", NPM],
  ["bunx", NPM],
  ["npm exec", NPM],
  ["npm x", NPM],
  ["pnpm dlx", NPM],
  ["yarn dlx", NPM],
  ["bun x", NPM],
  ["uvx", UV],
  ["uv tool run", UV],
  ["pipx run", PIPX],
];

const programOf = (command: string): string =>
  (command.split(/[\\/]/).at(-1) ?? "").replace(/\.(?:exe|cmd|bat|ps1)$/i, "").toLowerCase();

/** Packages a server is started from without an exact version, as they may be shown. */
export function unpinnedPackages(command: string, args: readonly string[] = []): string[] {
  let words = args.length === 0 ? command.trim().split(/\s+/) : [command, ...args];
  if (programOf(words[0] ?? "") === "cmd") {
    words = words.slice(1);
    while (/^\/[a-z]$/i.test(words[0] ?? "")) words = words.slice(1);
  }
  if (programOf(words[0] ?? "") === "env") {
    words = words.slice(1);
    while (/^[A-Za-z_]\w*=/.test(words[0] ?? "")) words = words.slice(1);
  }
  words = [programOf(words[0] ?? ""), ...words.slice(1)];
  const found = LAUNCHERS.find(([start]) => start.split(" ").every((word, i) => words[i] === word));
  if (!found) return [];
  const [start, launcher] = found;
  return packagesOf(words.slice(start.split(" ").length), launcher)
    .filter((spec) => !isPinned(spec, launcher))
    .map(shown);
}

function packagesOf(words: readonly string[], launcher: Launcher): string[] {
  const named: string[] = [];
  const added: string[] = [];
  let first: string | undefined;
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string;
    // Only what is installed already, so nothing is downloaded.
    if (word === "--no-install" || word === "--no" || word === "--offline") return [];
    if (word === "--") {
      first = words[i + 1];
      break;
    }
    if (!word.startsWith("-")) {
      first = word;
      break;
    }
    const equals = word.indexOf("=");
    const option = equals < 0 ? word : word.slice(0, equals);
    const isName = launcher.names.includes(option);
    const isAdded = launcher.adds?.includes(option) ?? false;
    if (!isName && !isAdded && !launcher.values.includes(option)) continue;
    const value = equals < 0 ? words[++i] : word.slice(equals + 1);
    if (value === undefined) continue;
    if (isName) named.push(value);
    // `--with a,b` names two.
    else if (isAdded) added.push(...value.split(","));
  }
  return [...(named.length > 0 ? named : first === undefined ? [] : [first]), ...added];
}

const COMMIT = /^[0-9a-f]{40}$/i;
const NPM_VERSION = /^[v=]?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/;
const PYTHON_VERSION = /^v?\d[\w.!+-]*$/;

/** Also true where there is nothing to pin or to tell: local paths, archives, variables. */
function isPinned(spec: string, launcher: Launcher): boolean {
  if (spec === "" || /^(?:[.~/\\]|[A-Za-z]:[\\/]|file:)/.test(spec) || /[$%{<]/.test(spec))
    return true;
  if (/^git\+|^(?:github|gitlab|bitbucket):|\.git(?:[#@]|$)/.test(spec)) {
    const ref = launcher.python
      ? /^[^#]*\/[^@#]*@([^#]+)/.exec(spec.replace(/\/\/[^/@]*@/, "//"))?.[1]
      : /#(.+)$/.exec(spec)?.[1];
    return ref !== undefined && isFixedRef(ref);
  }
  if (/:\/\//.test(spec)) return true;
  if (launcher.python) {
    const version = /^[^=<>~!@]+(?:===?|@)\s*([^,;\s]+)\s*(?:;.*)?$/.exec(spec)?.[1];
    return version !== undefined && PYTHON_VERSION.test(version);
  }
  // `owner/repository` without a scope is a GitHub repository.
  if (/^[^@/]+\/[^/]+$/.test(spec)) {
    const ref = /#(.+)$/.exec(spec)?.[1];
    return ref !== undefined && isFixedRef(ref);
  }
  const at = spec.indexOf("@", 1);
  return at > 0 && NPM_VERSION.test(spec.slice(at + 1));
}

const isFixedRef = (ref: string): boolean => COMMIT.test(ref) || NPM_VERSION.test(ref);

/** Without the login of a repository address and without a query. */
const shown = (spec: string): string => spec.replace(/\/\/[^/@]*@/, "//").replace(/\?[^#]*/, "");

/**
 * Host of a plain `http:` address that is not on this machine; null for others.
 * A name without a dot (`http://mcp:3000`) is a container or a machine of the
 * local network, and with a variable in the host nothing can be told.
 */
export function insecureHost(address: string): string | null {
  if (!/^\s*http:\/\//i.test(address)) return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (/[$%{}<>]/.test(host) || /[${}]/.test(address.split("/")[2]?.split("@").at(-1) ?? ""))
    return null;
  if (host.startsWith("[")) return host === "[::1]" || host === "[::]" ? null : url.host;
  if (!host.includes(".") || /^127\./.test(host) || host === "0.0.0.0") return null;
  if (host.endsWith(".localhost") || host.endsWith(".docker.internal")) return null;
  return url.host;
}
