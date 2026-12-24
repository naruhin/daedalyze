import { posix } from "node:path";
import type { HookNode, IRNode } from "@daedalyze/ir";
import type { RepoRef, SourceDiagnostic } from "./adapter.ts";
import { leavesRepo, listDir } from "./fs.ts";

/** What a vendor's hook commands mean. All directories are repo-relative, "" for the root. */
export interface HookScriptPlaces {
  /** Directories a relative path may start from. A script found in one of them is not missing. */
  from: (hook: HookNode) => readonly string[];
  /** Variables of the vendor, by name, and the directory each stands for. */
  variables?: Readonly<Record<string, string>>;
  /** The words of a hook that is started without a shell; undefined when a shell reads the command. */
  words?: (hook: HookNode) => string[] | undefined;
}

/**
 * Hooks that run a file of the repository which is not there. Only plain cases
 * count: the first command of the line, with a path that can be told without
 * running anything. The rest (other variables, substitutions, paths outside the
 * repository, installed or built files) is left alone rather than guessed.
 */
export async function missingHookScripts(
  repo: RepoRef,
  nodes: readonly IRNode[],
  places: HookScriptPlaces,
): Promise<SourceDiagnostic[]> {
  const found: SourceDiagnostic[] = [];
  const known = Object.entries(places.variables ?? {});
  // `git rev-parse` gives the root only when the root is that of a git repository.
  const isGitRoot = (await listDir(repo.root, "", [".git"])).length > 0;
  const dirs = [...known.map(([, dir]) => dir), ""];
  /** Puts a one-character mark in place of an expression that stands for a directory. */
  const mark = (text: string): string => {
    let marked = text;
    for (const [i, [name]] of known.entries())
      marked = marked.replace(
        new RegExp(`\\$(?:${name}(?![A-Za-z0-9_])|\\{${name}(?::-[^}]*)?\\})`, "g"),
        markOf(i),
      );
    return isGitRoot ? marked.replace(GIT_ROOT, markOf(known.length)) : marked;
  };

  for (const node of nodes) {
    if (node.kind !== "hook" || node.handler.type !== "command") continue;
    const words = places.words?.(node)?.map(mark) ?? firstCommand(mark(node.handler.command));
    for (const word of scriptsOf(words)) {
      const paths = placed(word, dirs, places.from(node));
      if (paths.length === 0 || (await anyExists(repo.root, paths))) continue;
      found.push({
        code: "missing-hook-script",
        message: `hook ${node.name} runs ${paths[0]}, which is not in the repository`,
        recommendation: "Add the script, fix the path, or remove the hook.",
        source: node.source,
        vendor: node.vendor,
        nodeId: node.id,
      });
    }
  }
  return found;
}

const FIRST_MARK = 0xe000;
const markOf = (index: number): string => String.fromCharCode(FIRST_MARK + index);
const GIT_ROOT = /\$\(git rev-parse --show-toplevel(?:\s+2>\s*\/dev\/null)?(?:\s*\|\|[^()]*)?\)/g;

/** Words of the first command of a shell line; empty when they cannot be told. */
function firstCommand(line: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    const next = line[i + 1];
    if (quote === "'") {
      if (c === quote) quote = undefined;
      else word += c;
      continue;
    }
    if (c === "`" || (c === "$" && next === "(")) return [];
    if (c === "\\") {
      // Before other characters it is as likely a Windows path as an escape.
      if (next === undefined || !/[\s"'$\\]/.test(next)) return [];
      if (next !== "\n") word = (word ?? "") + next;
      i++;
    } else if (quote) {
      if (c === quote) quote = undefined;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= "";
    } else if (c === "(" || c === ")") {
      return [];
    } else if (/[;|&<>\n]/.test(c)) {
      if (word !== undefined || words.length > 0) break;
      if (c !== "\n") return [];
    } else if (/\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else {
      word = (word ?? "") + c;
    }
  }
  if (quote) return [];
  return word === undefined ? words : [...words, word];
}

/** Commands that run the command after them. */
const PREFIX = /^(?:exec|command|nohup|time|sudo|env)$/;

/** Programs that run the file named next, and the options without a value that may come before it. */
const RUNNERS: readonly [name: RegExp, options: RegExp][] = [
  [/^(?:ba|z|da|k)?sh$/, /^-[eluxi]+$/],
  [/^(?:source|\.)$/, /^$/],
  [/^(?:python[\d.]*|py)$/, /^-(?:[uBEsSIO]+|[23][\d.]*)$/],
  [
    /^node$/,
    /^--(?:no-warnings|no-deprecation|enable-source-maps|experimental-(?:strip|transform)-types)$/,
  ],
  [/^bun$/, /^run$/],
  [/^uv$/, /^(?:run|--script|--quiet|-q|python[\d.]*)$/],
  [/^(?:tsx|ts-node|ruby|perl)$/, /^-w$/],
  [/^(?:pwsh|powershell)$/i, /^-(?:NoProfile|NoLogo|NonInteractive|File)$/i],
];

/** The words of a command that name a file it runs. */
function scriptsOf(words: readonly string[]): string[] {
  let start = 0;
  while (/^[A-Za-z_]\w*=/.test(words[start] ?? "") || PREFIX.test(words[start] ?? "")) start++;
  const program = words[start];
  if (!program) return [];
  const found = program.includes("/") ? [program] : [];
  const name = posix.basename(program).replace(/\.exe$/i, "");
  const options = RUNNERS.find(([runner]) => runner.test(name))?.[1];
  if (!options) return found;
  for (let i = start + 1; i < words.length; i++) {
    const word = words[i] as string;
    if (options.test(word)) continue;
    if (/^-(?:ExecutionPolicy|ep)$/i.test(word) && /^(?:pwsh|powershell)$/i.test(name)) {
      i++;
      continue;
    }
    // Without an extension it may be a module, a package script or a subcommand.
    if (!word.startsWith("-") && /\.[A-Za-z]\w*$/.test(word)) found.push(word);
    break;
  }
  return found;
}

/** Directories whose files are installed or built, so a checkout does not have them. */
const NOT_SOURCES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "venv",
  ".venv",
]);

/** Where in the repository a word may point; empty when it is not certain that it does. */
function placed(word: string, dirs: readonly string[], from: readonly string[]): string[] {
  const dir = dirs[word.charCodeAt(0) - FIRST_MARK];
  if (dir !== undefined && word[1] !== "/") return [];
  const rel = dir === undefined ? word : word.slice(1).replace(/^\/+/, "");
  if (dir === undefined && /^(?:\/|~|[A-Za-z]:)/.test(rel)) return [];
  if (/[$%*?[\]{}\\\uE000-\uF8FF]|:\/\//.test(rel)) return [];
  // `__NAME__`, to be filled in when the file is installed.
  if (/__[A-Z][A-Z0-9_]*__/.test(rel)) return [];
  const paths = (dir === undefined ? from : [dir]).map((base) => posix.join(base, rel));
  const certain = paths.every((path) => {
    const parts = path.split("/");
    return parts[0] !== ".." && !parts.some((part) => NOT_SOURCES.has(part));
  });
  return certain ? [...new Set(paths)] : [];
}

async function anyExists(root: string, paths: readonly string[]): Promise<boolean> {
  for (const path of paths) {
    const dir = posix.dirname(path) === "." ? "" : posix.dirname(path);
    // Behind a link that leads outside nothing is read.
    if (await leavesRepo(root, dir)) return true;
    if ((await listDir(root, dir, [posix.basename(path)])).length > 0) return true;
  }
  return false;
}
