import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import {
  asString,
  type Base,
  countLines,
  isOutsideRepo,
  isRecord,
  type Json,
  join,
  jsonOf,
  lineAt,
  makeUnique,
  markNotLoaded,
  nodeId,
  type Place,
  placeOfDir,
  rangeOfJson,
  type SourceDiagnostic,
  wildcard,
} from "@daedalyze/adapter-kit";
import type { Edge, HookEvent, HookNode, IRNode, PluginNode } from "@daedalyze/ir";
import { VENDOR, type Version } from "./common.ts";
import type { Config, Doc } from "./config.ts";

/**
 * Plugins as OpenCode finds them (code of 2.6.7 and 1.19.6): the `.ts` and `.js`
 * files right in `plugin/` and `plugins/` of the config directories, and what
 * `plugin` and `plugins` of the config name. Version 2 also takes directories
 * there, and of the paths in the config only directories. A plugin written for
 * one version does nothing in the other.
 *
 * A plugin is code, and code is never run here. Which hooks it has is looked up
 * in its text by the names of the version in use, so one that builds them in
 * another way shows as one hook without a known event.
 */
const PLUGIN_DIRS = ["plugin", "plugins"] as const;
const IS_CODE = /\.(?:ts|js)$/;
const ENTRIES = ["server", "index"].flatMap((name) =>
  ["ts", "js", "mjs", "tsx"].map((ending) => `${name}.${ending}`),
);

const EVENTS: Readonly<Record<string, HookEvent>> = {
  "tool.execute.before": "pre-tool-use",
  "tool.execute.after": "post-tool-use",
  "chat.message": "prompt-submit",
  "session.prompt": "prompt-submit",
  "session.compaction": "pre-compact",
  "experimental.session.compacting": "pre-compact",
  "session.experimental.idle": "stop",
};
const HOOKS_1 = [
  "chat.message",
  "chat.params",
  "chat.headers",
  "permission.ask",
  "command.execute.before",
  "tool.execute.before",
  "tool.execute.after",
  "tool.definition",
  "shell.env",
  "experimental.chat.messages.transform",
  "experimental.chat.system.transform",
  "experimental.session.compacting",
  "experimental.compaction.autocontinue",
  "experimental.text.complete",
];
const HOOK_1 = new RegExp(
  `["'\`](${HOOKS_1.map((name) => name.replaceAll(".", "\\.")).join("|")})["'\`]\\]?\\s*[:(]`,
  "g",
);
const EVENT_1 = /(?:^|[\s,{])(?:async\s+)?(event)\s*(?::\s*(?:async\b|\(|function\b)|\(\s*\{)/g;
const HOOK_2 = /\b([a-z]+)\.hook\(\s*["'`]([\w.]+)["'`]/g;

/** Strings are matched first, so that `//` in an address starts no comment. */
const STRING_OR_COMMENT =
  /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const blank = (text: string) => text.replace(/[^\n]/g, " ");

/** The text with its comments blanked out; lines and offsets stay. */
const withoutComments = (text: string): string =>
  text.replace(STRING_OR_COMMENT, (found) => (found.startsWith("/") ? blank(found) : found));

/** What stands right in the object of the default export, without what is nested in it. */
function defaultExport(code: string): string {
  const plain = code.replace(STRING_OR_COMMENT, blank);
  const start = /\bexport\s+default\s+(?:[\w.]+\(\s*)?\{/.exec(plain);
  if (!start) return "";
  let depth = 1;
  let own = "";
  for (let i = start.index + start[0].length; i < plain.length && depth > 0; i++) {
    const char = plain[i] as string;
    if ("{[(".includes(char)) depth++;
    if (depth === 1) own += char;
    if ("}])".includes(char)) depth--;
  }
  return own;
}

/** Version 2 takes a default export with one of these functions, version 1 one with `server`. */
const SETUP = /(?:^|,)\s*(?:async\s+)?(?:setup|effect)\s*(?:[,:)}]|$)/;
const SERVER = /(?:^|,)\s*(?:async\s+)?server\s*(?:[,:)}]|$)/;

/** The version a plugin is written for; undefined when it is not clear, and for one that suits both. */
const isFor = (code: string): Version | undefined => {
  const exported = defaultExport(code);
  const isOld =
    /@opencode-ai\/plugin/.test(code) || code.search(HOOK_1) >= 0 || SERVER.test(exported);
  const isNew = /@opencode\/plugin/.test(code) || code.search(HOOK_2) >= 0 || SETUP.test(exported);
  return isOld === isNew ? undefined : isOld ? 1 : 2;
};

function hooksIn(text: string, version: Version): { rawEvent: string; line: number }[] {
  const found = new Map<string, number>();
  const add = (rawEvent: string, offset: number) => {
    if (!found.has(rawEvent)) found.set(rawEvent, lineAt(text, offset));
  };
  if (version === 2)
    for (const { index, 1: domain, 2: name } of text.matchAll(HOOK_2))
      add(`${domain}.${name}`, index);
  else {
    for (const { index, 1: name } of text.matchAll(HOOK_1)) add(name as string, index);
    for (const { index, 0: all, 1: name } of text.matchAll(EVENT_1))
      add(name as string, index + all.indexOf(name as string));
  }
  return [...found].map(([rawEvent, line]) => ({ rawEvent, line }));
}

interface Named {
  doc: Doc;
  path: (string | number)[];
  spec: string;
}

/** What the config names; `-id` in version 2 takes a plugin out. */
function namedIn(docs: readonly Doc[], version: Version): Named[] {
  return docs.flatMap((doc) =>
    (version === 2 ? ["plugin", "plugins"] : ["plugin"]).flatMap((key) => {
      const list = doc.data[key];
      if (!Array.isArray(list)) return [];
      return list.flatMap((entry: unknown, i): Named[] => {
        const spec = asString(
          Array.isArray(entry) ? entry[0] : isRecord(entry) ? entry.package : entry,
        );
        return spec ? [{ doc, path: [key, i], spec }] : [];
      });
    }),
  );
}

/** `@scope/name@1.2.3` */
const packageOf = (spec: string): { name: string; version?: string } => {
  const [, name = spec, version] = /^((?:@[^/@]+\/)?[^/@:]+)@([\w.^~<>=*-]+)$/.exec(spec) ?? [];
  return version ? { name, version } : { name };
};

export async function pluginsOf(
  { entries, docs }: Config,
  version: Version,
  places: { repo: Place; home: Place | null },
): Promise<{ nodes: IRNode[]; edges: Edge[]; diagnostics: SourceDiagnostic[] }> {
  const diagnostics: SourceDiagnostic[] = [];
  const plugins: PluginNode[] = [];
  const hooks: HookNode[] = [];
  const edges: Edge[] = [];
  const ids = new Map<PluginNode, string>();
  const seen = new Set<string>();

  const plugin = (
    name: string,
    place: Place,
    source: IRNode["source"],
    raw: Json,
    more: Partial<PluginNode> = {},
  ): PluginNode => {
    const node: PluginNode = {
      id: nodeId(VENDOR, "plugin", place.layer, name),
      kind: "plugin",
      name,
      vendor: VENDOR,
      layer: place.layer,
      source,
      load: "never",
      raw,
      ...more,
    };
    plugins.push(node);
    return node;
  };

  /** A plugin whose code is at hand. */
  const local = async (at: Base, code: string, more: { raw?: Json; declaredIn?: string } = {}) => {
    const file = at.place.show(code);
    if (seen.has(file)) return;
    seen.add(file);
    const text = await at.place.read(code);
    if (text === null) return;
    const source = withoutComments(text);
    const node = plugin(
      posix.basename(at.dir).replace(IS_CODE, ""),
      at.place,
      { file, range: [1, countLines(text)] },
      more.raw ?? {},
      more.declaredIn ? { ext: { declaredIn: more.declaredIn } } : {},
    );
    const [, id] = /\bid\s*:\s*["'`]([^"'`]+)["'`]/.exec(source) ?? [];
    if (id) ids.set(node, id);
    const written = isFor(source);
    if (written !== undefined && written !== version) {
      markNotLoaded(node, "other-version");
      return;
    }
    const found = hooksIn(source, version);
    const events = found.length > 0 ? found : [{ rawEvent: "plugin", line: 1 }];
    for (const { rawEvent, line } of events) {
      const hook: HookNode = {
        id: nodeId(VENDOR, "hook", at.place.layer, `${node.name}:${rawEvent}`),
        kind: "hook",
        name: `${node.name}:${rawEvent}`,
        vendor: VENDOR,
        layer: at.place.layer,
        source: { file, range: [line, line] },
        load: "never",
        raw: {},
        // Read from the text, so there may be more.
        ext: { eventsFrom: "text" },
        event: EVENTS[rawEvent] ?? "other",
        rawEvent,
        handler: { type: "code", file },
      };
      hooks.push(hook);
      edges.push({ type: "contains", from: node.id, to: hook.id });
    }
  };

  for (const entry of entries) {
    if (!("dir" in entry)) continue;
    const { place, dir } = entry.dir;
    for (const kind of PLUGIN_DIRS) {
      const base = join(dir, kind);
      for (const { name, isDirectory } of await place.list(base)) {
        const path = join(base, name);
        if (IS_CODE.test(name) && !isDirectory) await local({ place, dir: path }, path);
        else if (version === 2) {
          const code = await entryOf({ place, dir: path });
          if (code) await local({ place, dir: path }, code);
        }
      }
    }
  }

  const removed: string[] = [];
  for (const { doc, path, spec } of namedIn(docs, version)) {
    const { source, base } = doc;
    if (version === 2 && spec.startsWith("-")) {
      removed.push(spec.slice(1));
      continue;
    }
    // Names of built-in plugins.
    if (version === 2 && /^(?:opencode\.|\*$)/.test(spec)) continue;
    const isOutside = isOutsideRepo(source.file);
    const at = { file: source.file, range: rangeOfJson(source.text, path) };
    if (!/^(?:\.{1,2}[\\/]|~\/|[\\/]|[A-Za-z]:[\\/]|file:)/.test(spec)) {
      const shown = spec.replace(/\/\/[^/@]*@/, "//");
      const { name, version: release } = packageOf(shown);
      plugin(name, base.place, at, isOutside ? { package: shown } : { package: spec }, {
        ...(release ? { version: release } : {}),
        ext: { fromPackage: true },
      });
      continue;
    }
    const dir = spec.startsWith("file:") ? pathOfUrl(spec) : spec;
    const target = dir && placeOfDir(dir, base, places.repo, places.home);
    const report = (message: string, recommendation: string) => {
      if (isOutside) return;
      diagnostics.push({
        code: "nothing-matched",
        vendor: VENDOR,
        message: `plugin ${spec} of ${source.file}: ${message}`,
        recommendation,
        source: at,
      });
    };
    // Elsewhere on the disk, where nothing is read.
    if (!target) continue;
    const isFile = (await target.place.read(target.dir)) !== null;
    if (isFile && version === 2)
      report(
        "OpenCode 2 takes a directory here and leaves out a file",
        "Name the directory of the plugin, or move the file to .opencode/plugins/.",
      );
    else {
      const code = isFile ? target.dir : await entryOf(target);
      if (code) await local(target, code, { raw: { package: spec }, declaredIn: source.file });
      else
        report(
          "there is no plugin at this path",
          "Fix the path; it starts at the directory of the config file.",
        );
    }
  }

  for (const node of plugins) {
    const names = [node.name, ids.get(node) ?? node.name];
    if (!removed.some((target) => names.some((name) => wildcard(target, name)))) continue;
    markNotLoaded(node, "disabled");
    for (const hook of hooks)
      if (edges.some(({ from, to }) => from === node.id && to === hook.id))
        markNotLoaded(hook, "disabled");
  }
  return { nodes: unique(plugins, hooks, edges), edges, diagnostics };
}

/** Gives plugins of one name ids of their own, and the edges with them. */
function unique(plugins: PluginNode[], hooks: HookNode[], edges: Edge[]): IRNode[] {
  const nodes: IRNode[] = [...plugins, ...hooks];
  const ofFile = new Map(plugins.map((node) => [node.source.file, node]));
  makeUnique(nodes);
  edges.length = 0;
  for (const hook of hooks) {
    const from = ofFile.get(hook.source.file);
    if (from) edges.push({ type: "contains", from: from.id, to: hook.id });
  }
  return nodes;
}

const pathOfUrl = (url: string): string | null => {
  try {
    return fileURLToPath(url);
  } catch {
    return null;
  }
};

/** The file that starts a plugin kept as a directory. */
async function entryOf({ place, dir }: Base): Promise<string | null> {
  const manifest = await place.read(join(dir, "package.json"));
  const { exports, main } = (manifest && jsonOf(manifest)) || {};
  const named = [exportOf(exports, "./server"), exportOf(exports, "."), asString(main)];
  for (const name of [...named.filter((n) => n !== undefined), ...ENTRIES]) {
    const path = posix.normalize(join(dir, name));
    if (path.startsWith(`${dir}/`) && (await place.read(path)) !== null) return path;
  }
  return null;
}

function exportOf(exports: unknown, key: string): string | undefined {
  if (typeof exports === "string") return key === "." ? exports : undefined;
  if (!isRecord(exports)) return undefined;
  const value = exports[key];
  if (!isRecord(value)) return asString(value);
  return asString(value.import) ?? asString(value.default);
}
