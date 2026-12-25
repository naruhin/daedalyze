import { asStringList } from "@daedalyze/adapter-kit";
import type { Layer } from "@daedalyze/ir";
import { type Json, jsonOf, type Source } from "./common.ts";
import type { Place } from "./places.ts";

/** Settings of a repository, weakest first. */
const FILES: readonly [file: string, layer: Layer, own: boolean][] = [
  [".claude/settings.json", "project", false],
  [".claude/settings.local.json", "local", false],
  [".github/copilot/settings.json", "project", true],
  [".github/copilot/settings.local.json", "local", true],
];
const USER_FILE = ".copilot/settings.json";
const MANAGED_FILE = "managed-settings.json";

/** Lists that name what is off add up over the user and the repository. */
type OffList = "disabledSkills" | "disabledMcpServers";
/** Directories a repository names for itself. */
type RepoList =
  "skillDirectories" | "agentDirectories" | "instructionDirectories" | "hookDirectories";
type UserList = "skillDirectories" | "ignoredSkillsLocations";

export type SettingsFile = Source & { data: Json; place: Place };

export interface Settings {
  /** Weakest first: the user, the repository, the organization. */
  files: SettingsFile[];
  managed: Json;
  /**
   * Switched off by the repository. The documentation gives this setting to the
   * user too, but 1.0.129 runs the hooks all the same (see `test/reality`).
   */
  disableAllHooks: boolean;
  off(key: OffList): string[];
  repo(key: RepoList): string[];
  user(key: UserList): string[];
}

/**
 * Those of the repository are read from its root, wherever the session starts.
 * Of the files of Claude Code there count the hooks, `disableAllHooks` and the
 * plugins; its settings of the user are not read.
 */
export async function readSettings(
  places: { repo: Place; home: Place | null; managed: Place | null },
  layers: readonly Layer[],
): Promise<Settings> {
  const files: SettingsFile[] = [];
  const add = async (place: Place, rel: string, layer: Layer): Promise<Json | null> => {
    const text = await place.read(rel);
    const data = text === null ? null : jsonOf(text);
    if (text === null || data === null) return null;
    files.push({ file: place.show(rel), text, layer, data, place });
    return data;
  };
  const user = places.home && (await add(places.home, USER_FILE, "user"));
  const own: Json[] = [];
  const switches: boolean[] = [];
  for (const [file, layer, isOwn] of FILES) {
    const data = layers.includes(layer) ? await add(places.repo, file, layer) : null;
    if (!data) continue;
    if (isOwn) own.push(data);
    if (typeof data.disableAllHooks === "boolean") switches.push(data.disableAllHooks);
  }
  const managed = places.managed && (await add(places.managed, MANAGED_FILE, "managed"));
  const union = (from: readonly (Json | null)[], key: string) => [
    ...new Set(from.flatMap((data) => asStringList(data?.[key]) ?? [])),
  ];
  return {
    files,
    managed: managed ?? {},
    disableAllHooks: switches.at(-1) ?? false,
    off: (key) => union([user, ...own], key),
    repo: (key) => union(own, key),
    user: (key) => union([user], key),
  };
}

/** A path relative to the repository or a plugin, normalised; null for any that leaves it. */
export function insideRepo(dir: string): string | null {
  const path = dir
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  return path === "" || /^(?:\/|~|[A-Za-z]:)|(?:^|\/)\.\.(?:\/|$)/.test(path) ? null : path;
}
