import {
  asString,
  type Base,
  countLines,
  globList,
  isRecord,
  type LayerSet,
  launchPathOf,
  markNotLoaded,
  nodeId,
  type OnUnread,
  type Place,
  placeOf,
  type RuleOptions,
  readText,
  rulesOf,
  underDir,
  walk,
} from "@daedalyze/adapter-kit";
import type { Edge, InstructionNode, IRNode, Layer } from "@daedalyze/ir";
import { headerOf, VENDOR } from "./common.ts";

/**
 * Rules and Markdown files as Cursor finds them (documentation of December
 * 2026; where it is silent, the code of `cursor-agent` 2026.12.23):
 * - `.cursor/rules/**\/*.mdc`. `alwaysApply: true` loads at start; `globs` with a
 *   matching file; a `description` alone is listed for the model to choose;
 *   without any of them only the user brings the rule in, by a mention. A rule
 *   without a header does not load, and neither does one that ends in `.md`.
 * - AGENTS.md and CLAUDE.md, whatever stands in their header, with
 *   CLAUDE.local.md next to it, and `.cursorrules` of the root. Of files with the
 *   same text the one closest to the root counts. Only their first 100 KB load.
 * - All of them from the opened folder and the folders above it. Below it they
 *   count for the files of their own directory.
 * - `@file` in any of them stays as it is written; nothing is imported.
 * - Not files of the repository, so not known here: rules of a team and rules a
 *   user sets in the app. `~/.cursor/rules` is not read by the editor.
 */
const WHOLE = ["AGENTS.md", "CLAUDE.md", "CLAUDE.local.md"] as const;
export const WHOLE_FILE = /(?:^|\/)(?:AGENTS|CLAUDE|CLAUDE\.local)\.md$/;
export const RULE_DIR = ".cursor/rules";
const RULES = /^((?:.*\/)?\.cursor\/rules)(?:\/|$)/;
const LEGACY = ".cursorrules";
const MAX_BYTES = 100 * 1024;

/** What brings a rule in, in `ext.applies`. */
type Applies = "always" | "files" | "described" | "mentioned";

export interface Instructions {
  nodes: IRNode[];
  edges: Edge[];
}

const ownerOf = (file: string, tail: string): string =>
  file === tail ? "" : file.slice(0, -tail.length - 1);

export async function instructionsOf(
  places: {
    repo: Place | null;
    home: Place | null;
    /** Files and directories of rules in plugins. */
    plugins: readonly Base[];
  },
  launch: string,
  options: { rules: RuleOptions; layers: LayerSet; onUnread: OnUnread },
): Promise<Instructions> {
  const nodes: IRNode[] = [];
  const edges: Edge[] = [];

  const add = (
    { place, dir }: Base,
    text: string,
    layer: Layer,
    how: { load: InstructionNode["load"]; paths?: string[]; notLoaded?: string; ext?: object },
  ): InstructionNode => {
    const file = place.show(dir);
    const { data, body, bodyStartLine } = headerOf(text);
    const { load, paths } = how;
    const ext = {
      ...how.ext,
      ...(asString(data.description) ? { description: asString(data.description) } : {}),
    };
    const node: InstructionNode = {
      id: nodeId(VENDOR, "instruction", layer, file),
      kind: "instruction",
      name: file,
      vendor: VENDOR,
      layer,
      source: { file, range: [1, countLines(text)] },
      load,
      ...(paths ? { scope: { paths } } : {}),
      raw: data,
      ...(Object.keys(ext).length > 0 ? { ext } : {}),
    };
    if (how.notLoaded) markNotLoaded(node, how.notLoaded);
    const rules = rulesOf(node, body, bodyStartLine, options.rules);
    if (node.scope) for (const rule of rules.nodes) rule.scope = node.scope;
    nodes.push(node, ...rules.nodes);
    edges.push(...rules.edges);
    return node;
  };

  /** `owner`: the directory a nested rule belongs to; null for one that counts everywhere. */
  const addRule = async (base: Base, layer: Layer, owner: string | null, notLoaded?: string) => {
    const text = await base.place.read(base.dir);
    if (text === null) return;
    const { data, present } = headerOf(text);
    const globs = globList(data.globs);
    const applies: Applies =
      data.alwaysApply === true
        ? "always"
        : globs.length > 0
          ? "files"
          : asString(data.description)
            ? "described"
            : "mentioned";
    const why = notLoaded ?? (present ? undefined : "no-metadata");
    const more = { ext: { applies }, ...(why ? { notLoaded: why } : {}) };
    if (applies === "described" || applies === "mentioned")
      add(base, text, layer, { load: "on-invoke", ...more });
    else if (applies === "always" && owner === null)
      add(base, text, layer, { load: "always", ...more });
    else {
      const paths = applies === "always" ? ["**"] : globs.map((glob) => glob.replace(/^\.?\//, ""));
      // Whether patterns of a nested rule start from its directory is not documented.
      add(base, text, layer, {
        load: "conditional",
        paths: owner === null ? paths : underDir(owner, paths),
        ...more,
      });
    }
  };

  const { repo, home } = places;
  if (repo) {
    const bases = new Set<string>();
    const whole: string[] = [];
    const isOurs = (path: string) => WHOLE_FILE.test(path) || RULES.test(path);
    for (const path of await walk(repo.root, "", isOurs)) {
      const base = RULES.exec(path)?.[1];
      if (base) bases.add(base);
      // `.claude/CLAUDE.md` is not read, nor what lies in another hidden directory.
      else if (!/(?:^|\/)\.[^/]+\//.test(path)) whole.push(path);
    }

    const legacy = await repo.read(LEGACY);
    if (legacy !== null)
      add({ place: repo, dir: LEGACY }, legacy, "project", {
        load: "always",
        ext: { applies: "always" },
      });

    for (const base of [...bases].sort()) {
      const owner = ownerOf(base, RULE_DIR);
      const where = placeOf(owner, launch);
      if (where === "aside") continue;
      for (const file of await repo.files(base, options.onUnread)) {
        if (file.endsWith(".mdc"))
          await addRule({ place: repo, dir: file }, "project", where === "below" ? owner : null);
        // A README is not meant as a rule.
        else if (/\.md$/i.test(file) && !/(?:^|\/)README\.md$/i.test(file))
          await addRule({ place: repo, dir: file }, "project", null, "not-mdc");
      }
    }

    const depth = (file: string) => file.split("/").length;
    const rank = (file: string) => WHOLE.findIndex((name) => file.endsWith(name));
    whole.sort((a, b) => depth(a) - depth(b) || rank(a) - rank(b) || (a < b ? -1 : 1));
    const kept: { dir: string; text: string; id: string }[] = [];
    for (const file of whole) {
      const isLocal = file.endsWith("CLAUDE.local.md");
      if (isLocal && !options.layers.includes("local")) continue;
      const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
      const where = placeOf(dir, launch);
      const text = where === "aside" ? null : await readText(repo.root, file);
      if (text === null) continue;
      const cut = Buffer.byteLength(text) > MAX_BYTES ? { truncatedToBytes: MAX_BYTES } : undefined;
      const node = add({ place: repo, dir: file }, text, isLocal ? "local" : "project", {
        load: where === "below" ? "conditional" : "always",
        ...(where === "below" ? { paths: [`${dir}/**`] } : {}),
        ...(cut ? { ext: cut } : {}),
      });
      const same = kept.find(
        (k) => k.text === text.trim() && launchPathOf(dir).some((above) => above === k.dir),
      );
      if (same) markNotLoaded(node, "same-text", { sameAs: same.id });
      else kept.push({ dir, text: text.trim(), id: node.id });
    }
  }

  for (const file of home ? await home.files(RULE_DIR) : [])
    if (home && file.endsWith(".mdc"))
      await addRule({ place: home, dir: file }, "user", null, "not-in-editor");
  for (const { place, dir } of places.plugins) {
    const files = /\.(?:mdc?|markdown)$/.test(dir) ? [dir] : await place.files(dir);
    for (const file of files)
      if (/\.(?:mdc?|markdown)$/.test(file)) await addRule({ place, dir: file }, "plugin", null);
  }

  // The rules of a file go with it.
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const { from, to } of edges) {
    const [file, rule] = [byId.get(from), byId.get(to)];
    if (file && rule) rule.load = file.load;
  }
  return { nodes, edges };
}

/** Whether the model gets to see it in its list. */
export const isListed = (node: InstructionNode): boolean =>
  node.load === "on-invoke" && isRecord(node.ext) && node.ext.applies === "described";
