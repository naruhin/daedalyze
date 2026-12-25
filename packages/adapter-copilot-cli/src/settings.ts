import { asStringList, type RepoRef, readText } from "@daedalyze/adapter-kit";
import type { Layer } from "@daedalyze/ir";
import { type Json, jsonOf, type Source } from "./common.ts";

/** Settings of a repository, weakest first. Those of Claude Code give hooks and `disableAllHooks`. */
const FILES: readonly [file: string, layer: Layer, own: boolean][] = [
  [".claude/settings.json", "project", false],
  [".claude/settings.local.json", "local", false],
  [".github/copilot/settings.json", "project", true],
  [".github/copilot/settings.local.json", "local", true],
];

/** Lists of the settings that add up over the files. */
type ListKey =
  | "disabledSkills"
  | "disabledMcpServers"
  | "skillDirectories"
  | "agentDirectories"
  | "instructionDirectories"
  | "hookDirectories";

export interface Settings {
  files: (Source & { data: Json })[];
  disableAllHooks: boolean;
  list(key: ListKey): string[];
}

/** They are read from the root of the repository, wherever the session starts. */
export async function readSettings(repo: RepoRef, layers: readonly Layer[]): Promise<Settings> {
  const files: Settings["files"] = [];
  const own: Json[] = [];
  for (const [file, layer, isOwn] of FILES) {
    if (!layers.includes(layer)) continue;
    const text = await readText(repo.root, file);
    const data = text === null ? null : jsonOf(text);
    if (text === null || data === null) continue;
    files.push({ file, text, layer, data });
    if (isOwn) own.push(data);
  }
  const switches = files.flatMap(({ data }) =>
    typeof data.disableAllHooks === "boolean" ? [data.disableAllHooks] : [],
  );
  return {
    files,
    disableAllHooks: switches.at(-1) ?? false,
    list: (key) => [...new Set(own.flatMap((data) => asStringList(data[key]) ?? []))],
  };
}

/** A directory of the settings inside the repository, repo-relative; null for any other. */
export function insideRepo(dir: string): string | null {
  const path = dir
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  return path === "" || /^(?:\/|~|[A-Za-z]:)|(?:^|\/)\.\.(?:\/|$)/.test(path) ? null : path;
}
