/** What the command line of an MCP server says about the package it starts. */

import type { McpServerNode } from "@daedalyze/ir";
import { isSecretName, secretShape } from "./secrets.ts";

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

/** The words of a command line; some configs hold all of it in `command`. */
const wordsOf = (command: string, args: readonly string[]): string[] =>
  args.length === 0 ? command.trim().split(/\s+/) : [command, ...args];

/** Packages a server is started from without an exact version, as they may be shown. */
export function unpinnedPackages(command: string, args: readonly string[] = []): string[] {
  let words = wordsOf(command, args);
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

// ---------- what a server is, whatever it is called ----------

/** Options before the package that change neither what is downloaded nor what is run. */
const HARMLESS = new Set([
  "-y",
  "--yes",
  "-q",
  "--quiet",
  "--silent",
  "--prefer-online",
  "--bun",
  "--isolated",
  "--refresh",
  "--no-cache",
  "--no-progress",
]);

/** Variables that make a launcher take a package from elsewhere, or run something else first. */
const STEERING =
  /^(?:npm_|node_(?!env$)|yarn_|bun_|pnpm_|corepack_|uv_|pip_|pipx_|python(?!unbuffered$|ioencoding$|utf8$)|ld_|dyld_|path$|pathext$|bash_env$|env$|home$|userprofile$|appdata$|localappdata$|comspec$|shell$|prefix$|xdg_)/i;

const NPM_NAME = /^((?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*)(?:@([\w.^~<>=| *+-]+))?$/i;
const PYPI_NAME =
  /^([a-z0-9][\w.-]*?)\s*(?:\[[\w\s,.-]*\])?\s*(?:(?:[=~!<>]=?=?|@)[\w\s.*+!,<>=~-]+)?$/i;
/** npm and pip take a name with such an ending for a file. */
const ARCHIVE = /\.(?:tgz|tar|tar\.\w+|zip|whl)$/i;

/** `npm:name@version` or `pypi:name==version`; null for everything that is not of the registry. */
function registryPackage(spec: string, launcher: Launcher): string | null {
  if (launcher.python) {
    const name = PYPI_NAME.exec(spec)?.[1];
    if (!name || ARCHIVE.test(spec)) return null;
    const version = /(?:===?|@)\s*([\w.!+-]+)$/.exec(spec)?.[1];
    return `pypi:${pypiName(name)}${version ? `@${version}` : ""}`;
  }
  // `name@npm:other` runs the other one.
  const real = /^(?:@[^/@]+\/)?[^/@]+@npm:(.+)$/.exec(spec)?.[1] ?? spec;
  const [, name, version] = NPM_NAME.exec(real) ?? [];
  if (!name || ARCHIVE.test(real)) return null;
  return `npm:${name.toLowerCase()}${version ? `@${version}` : ""}`;
}

/** `Foo_Bar` and `foo-bar` are one package. */
export const pypiName = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, "-");

const lastPart = (name: string): string => name.slice(name.lastIndexOf("/") + 1);

/**
 * The packages a command line starts, or null when it cannot be said for sure
 * that nothing else is run: a path to the launcher, another registry, a shell
 * around it, a program that is not named like the package. The caller has the
 * whole command line then.
 */
function launchedPackages(
  command: string,
  args: readonly string[],
  env: readonly string[],
): string[] | null {
  if (env.some((name) => STEERING.test(name))) return null;
  if (args.length === 0 && /[;&|<>`$()"'\\]/.test(command)) return null;
  let words = wordsOf(command, args);
  if (/^cmd(?:\.exe)?$/i.test(words[0] ?? "")) {
    if (!/^\/c$/i.test(words[1] ?? "") || words.some((word) => /[&|<>^%"()\r\n]/.test(word)))
      return null;
    words = words.slice(2);
  }
  words = [(words[0] ?? "").replace(/\.(?:exe|cmd)$/i, "").toLowerCase(), ...words.slice(1)];
  const found = LAUNCHERS.find(([start]) => start.split(" ").every((word, i) => words[i] === word));
  if (!found) return null;
  const [start, launcher] = found;
  const rest = words.slice(start.split(" ").length);

  const named: string[] = [];
  const added: string[] = [];
  let i = 0;
  let closed = false;
  for (; i < rest.length; i++) {
    const word = rest[i] as string;
    if (word === "--") {
      closed = true;
      i++;
      break;
    }
    if (!word.startsWith("-")) break;
    if (HARMLESS.has(word)) continue;
    const equals = word.indexOf("=");
    const option = equals < 0 ? word : word.slice(0, equals);
    const value = equals < 0 ? rest[++i] : word.slice(equals + 1);
    if (value === undefined) return null;
    if (launcher.names.includes(option)) named.push(value);
    else if (launcher.adds?.includes(option)) added.push(...value.split(","));
    else if (!(option === "--python" && /^\d[\d.]*$/.test(value))) return null;
  }
  const program = rest[i];
  if (program === undefined) return null;
  // npm itself reads options behind the package too, until `--`.
  if (start.startsWith("npm ") && !closed) {
    const until = rest.indexOf("--", i);
    if (rest.slice(i, until < 0 ? undefined : until).some((word) => word.startsWith("-")))
      return null;
  }
  const packages = [...(named.length > 0 ? named : [program]), ...added].map((spec) =>
    registryPackage(spec, launcher),
  );
  if (packages.some((name) => name === null)) return null;
  // `npx -p <package> sh -c ...` runs the shell, not the package.
  const isNamed = (packages as string[]).some(
    (name) => lastPart(splitPackage(name).name) === program.toLowerCase(),
  );
  return named.length > 0 && !isNamed ? null : (packages as string[]);
}

/** `npm:@acme/server@1.2.3` in its name and its version. */
export function splitPackage(subject: string): { name: string; version?: string } {
  const [kind = "", ...rest] = subject.split(":");
  const spec = rest.join(":");
  const at = spec.indexOf("@", 1);
  return at < 0
    ? { name: subject }
    : { name: `${kind}:${spec.slice(0, at)}`, version: spec.slice(at + 1) };
}

/** An address without login, query and fragment; null when a variable decides about the host. */
export function plainAddress(address: string): string | null {
  const [, scheme, authority = ""] =
    /^\s*([a-z][a-z0-9+.-]*):[\\/]*([^\\/?#]*)/i.exec(address) ?? [];
  if (!scheme || /[$%{}<>]/.test(authority)) return null;
  try {
    const url = new URL(address);
    return url.host === "" ? null : `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return null;
  }
}

/** Arguments with the shape or the name of a secret are not shown. */
function shownWords(words: readonly string[]): string {
  let hide = false;
  return words
    .map((word) => {
      const [, option, value] = /^(--?[\w.-]+)=(.*)$/s.exec(word) ?? [];
      const secret = hide || secretShape(word) !== undefined;
      hide = !secret && /^--?[\w-]+$/.test(word) && isSecretName(word);
      if (option !== undefined && value !== undefined && isSecretName(option))
        return `${option}=***`;
      return secret ? "***" : word;
    })
    .join(" ")
    .replace(/\/\/[^/@\s]*@/g, "//")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * What an MCP server is, whatever its name: `npm:<package>[@<version>]`,
 * `pypi:<package>[@<version>]`, an address, or `command:<command line>` for
 * everything else. All of them have to be allowed.
 */
export function serverSubjects(node: McpServerNode): string[] {
  const subjects: string[] = [];
  if (node.command) {
    const { env } = (node.raw ?? {}) as { env?: unknown };
    const names = env && typeof env === "object" ? Object.keys(env) : [];
    const words = wordsOf(node.command, node.args ?? []);
    subjects.push(
      ...(launchedPackages(node.command, node.args ?? [], names) ?? [
        `command:${shownWords(words)}`,
      ]),
    );
  }
  if (node.url)
    subjects.push(
      plainAddress(node.url) ?? `address:${shownWords([node.url.split(/[?#]/)[0] ?? ""])}`,
    );
  return subjects.length > 0 ? subjects : ["unknown"];
}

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
