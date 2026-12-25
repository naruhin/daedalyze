import { realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { isOutsideRepo, toPosix } from "@daedalyze/adapter-kit";
import { nodeText, SourceReader, type TokenCounter } from "@daedalyze/engine";
import type { IRNode, LoadMode, NodeKind, SourceRef } from "@daedalyze/ir";
import type { Harness } from "./host.ts";

/** A component of the harness that two versions of a repository do not have in common. */
export interface ComponentChange {
  nodeId: string;
  vendor: string;
  kind: NodeKind;
  name: string;
  change: "added" | "removed" | "edited";
  /** When its text enters the context: an edited skill body costs nothing at session start. */
  load: LoadMode;
  /** Its place in the head; in the base for a removed one. */
  source: SourceRef;
  /** What differs in an edited one: `text`, `description`, `tools`. Names only, never values. */
  fields: string[];
  /** Tokens of the whole text; `null` when it has none or the size is not known. */
  base: number | null;
  head: number | null;
}

/** Fields that do not say what the component does. `raw` is looked at when nothing else differs. */
const ASIDE = new Set(["id", "name", "vendor", "kind", "layer", "source", "tokens", "raw", "ext"]);

/** The harness of the repository itself; a rule is part of the instruction it stands in. */
function componentsOf(harness: Harness): Map<string, IRNode> {
  const { nodes } = harness.ir;
  const instructions = new Set(
    nodes.filter((n) => n.kind === "instruction").map((n) => `${n.vendor}\0${n.source.file}`),
  );
  return new Map(
    nodes
      .filter(
        (n) =>
          n.kind !== "tool" &&
          !isOutsideRepo(n.source.file) &&
          !(n.kind === "rule" && instructions.has(`${n.vendor}\0${n.source.file}`)),
      )
      .map((n) => [n.id, n]),
  );
}

/** Behind a link: the base has no links, so such a file would seem to be new every time. */
function linked(root: string, file: string): boolean {
  try {
    return toPosix(relative(realpathSync(root), realpathSync(join(root, file)))) !== file;
  } catch {
    return false;
  }
}

function changedFields(before: IRNode, after: IRNode, textDiffers: boolean): string[] {
  const a = before as unknown as Record<string, unknown>;
  const b = after as unknown as Record<string, unknown>;
  const same = (key: string) => JSON.stringify(a[key]) === JSON.stringify(b[key]);
  const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => !ASIDE.has(key) && !(key === "text" && textDiffers) && !same(key),
  );
  if (textDiffers) fields.unshift("text");
  if (fields.length === 0 && !same("raw")) fields.push("settings");
  return fields;
}

/** Components added, removed and edited between two versions of a repository, the largest first. */
export async function componentChanges(
  base: Harness,
  head: Harness,
  counter: TokenCounter,
): Promise<ComponentChange[]> {
  const before = componentsOf(base);
  const after = componentsOf(head);
  const readers = { base: new SourceReader(base.repo), head: new SourceReader(head.repo) };
  const size = async (text: string | null): Promise<number | null> =>
    text === null ? null : ((await counter.count([text]))[0] ?? 0);

  const changes: ComponentChange[] = [];
  for (const id of new Set([...after.keys(), ...before.keys()])) {
    const b = before.get(id);
    const h = after.get(id);
    const node = (h ?? b) as IRNode;
    if (!b && linked(head.repo.root, node.source.file)) continue;
    const [bt, ht] = await Promise.all([
      b ? nodeText(b, "full", readers.base) : null,
      h ? nodeText(h, "full", readers.head) : null,
    ]);
    const fields = b && h ? changedFields(b, h, bt !== ht) : [];
    if (b && h && fields.length === 0) continue;
    changes.push({
      nodeId: id,
      vendor: node.vendor,
      kind: node.kind,
      name: node.name,
      change: !b ? "added" : !h ? "removed" : "edited",
      load: node.load,
      source: node.source,
      fields,
      base: await size(bt),
      head: await size(ht),
    });
  }
  const weight = (c: ComponentChange) => Math.abs((c.head ?? 0) - (c.base ?? 0));
  return changes.sort((x, y) => weight(y) - weight(x) || x.nodeId.localeCompare(y.nodeId));
}
