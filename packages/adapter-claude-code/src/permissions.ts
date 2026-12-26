import {
  asStringList,
  HOME_PREFIX,
  type LayerSet,
  launchDirOf,
  listManagedDir,
  managedFile,
  type RepoRef,
  readHomeText,
  readManagedText,
  readText,
  type SourceDiagnostic,
} from "@daedalyze/adapter-kit";
import type { IRNode, Layer } from "@daedalyze/ir";
import { parse as parseJsonc } from "jsonc-parser";
import { ruleOf, toolList } from "./grants.ts";

/**
 * Whether the settings let the agent run any shell command unasked
 * (documentation of December 2026):
 * - Rules of all files add up; deny goes before ask, ask before allow. A rule for
 *   the whole tool is `Bash` or `Bash(*)`, the same for `PowerShell`. An ask rule
 *   prompts in `bypassPermissions` too.
 * - `defaultMode` is a single value: managed, local, project, user. Since 2.1.257
 *   `bypassPermissions` is ignored in project and local settings.
 * - The sandbox holds commands only when `allowUnsandboxedCommands` is off:
 *   otherwise an allow rule also approves a retry outside of it.
 * - A subagent with `permissionMode: bypassPermissions` skips the questions only
 *   when the session does, so agents are not looked at.
 * - `allowed-tools` of a skill or command allows while that one is active, in
 *   `-p` also in a folder nobody has trusted. Deny and ask rules go before it,
 *   and `allowManagedPermissionRulesOnly` switches it off.
 *
 * Only what concerns the whole shell is taken from the rules. Rules for single
 * commands may hold tokens and never leave this module.
 */

const VENDOR = "claude-code";
const SHELLS = ["Bash", "PowerShell"] as const;

export interface Settings {
  file: string;
  layer: Layer;
  text: string;
  permissions: Record<string, unknown>;
  sandbox: Record<string, unknown>;
  managedRulesOnly: unknown;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Files that are read, the weakest first. */
export async function settingsFiles(repo: RepoRef, layers: LayerSet): Promise<Settings[]> {
  const found: Settings[] = [];
  const add = (file: string, layer: Layer, text: string | null) => {
    const root: unknown = text === null ? undefined : parseJsonc(text);
    if (text === null || !isRecord(root)) return;
    found.push({
      file,
      layer,
      text,
      permissions: isRecord(root.permissions) ? root.permissions : {},
      sandbox: isRecord(root.sandbox) ? root.sandbox : {},
      managedRulesOnly: root.allowManagedPermissionRulesOnly,
    });
  };
  const launch = launchDirOf(repo);
  const dir = `${launch === "" ? "" : `${launch}/`}.claude`;
  if (layers.includes("user")) {
    const rel = ".claude/settings.json";
    add(`${HOME_PREFIX}${rel}`, "user", await readHomeText(repo, rel));
  }
  for (const [name, layer] of [
    ["settings.json", "project"],
    ["settings.local.json", "local"],
  ] as const) {
    const file = `${dir}/${name}`;
    if (layers.includes(layer)) add(file, layer, await readText(repo.root, file));
  }
  if (layers.includes("managed")) {
    const parts = (await listManagedDir(repo, VENDOR, "managed-settings.d"))
      .filter((e) => !e.isDirectory && e.name.endsWith(".json") && !e.name.startsWith("."))
      .map((e) => `managed-settings.d/${e.name}`)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const rel of ["managed-settings.json", ...parts])
      add(managedFile(VENDOR, rel), "managed", await readManagedText(repo, VENDOR, rel));
  }
  return found;
}

export async function unrestrictedShell(
  repo: RepoRef,
  nodes: readonly IRNode[],
  layers: LayerSet,
  rangeOf: (text: string, path: (string | number)[]) => [number, number],
): Promise<SourceDiagnostic[]> {
  const files = await settingsFiles(repo, layers);
  const last = (value: (settings: Settings) => unknown) =>
    files.findLast((settings) => value(settings) !== undefined);
  const setting = (value: (settings: Settings) => unknown): unknown => {
    const file = last(value);
    return file && value(file);
  };
  const report = (
    settings: Settings,
    path: (string | number)[],
    finding: Pick<SourceDiagnostic, "level" | "message" | "recommendation">,
  ): SourceDiagnostic => ({
    code: "unrestricted-shell",
    vendor: VENDOR,
    source: { file: settings.file, range: rangeOf(settings.text, path) },
    ...finding,
  });

  const managedOnly = setting((s) => s.managedRulesOnly) === true;
  const ruling = managedOnly ? files.filter((s) => s.layer === "managed") : files;
  const whole = (settings: Settings, effect: string, tool: string): number =>
    // Positions in the file are needed, so nothing is filtered out before.
    Array.isArray(settings.permissions[effect])
      ? (settings.permissions[effect] as unknown[]).findIndex(
          (rule) => rule === tool || rule === `${tool}(*)`,
        )
      : -1;
  const guarded = (tool: string) =>
    ruling.some((s) => whole(s, "deny", tool) >= 0 || whole(s, "ask", tool) >= 0) ||
    // `*` in deny and ask is every tool; in allow it is skipped by the vendor.
    ruling.some((s) =>
      ["deny", "ask"].some((effect) => asStringList(s.permissions[effect])?.includes("*")),
    );
  const confined =
    setting((s) => s.sandbox.enabled) === true &&
    setting((s) => s.sandbox.allowUnsandboxedCommands) === false;

  const found: SourceDiagnostic[] = [];
  /** Open for the whole session already, so a skill adds nothing. */
  const open = new Set<string>();
  if (!confined) {
    for (const settings of ruling)
      for (const tool of SHELLS) {
        const index = whole(settings, "allow", tool);
        if (index < 0 || guarded(tool)) continue;
        open.add(tool);
        found.push(
          report(settings, ["permissions", "allow", index], {
            message: `every ${tool} command runs without asking: the whole tool is in permissions.allow`,
            recommendation: `Allow the commands you need, such as ${tool}(npm test *), or keep commands in a sandbox (sandbox.enabled with allowUnsandboxedCommands: false).`,
          }),
        );
      }
  }

  const bypasses = (s: Settings) => s.permissions.defaultMode === "bypassPermissions";
  const ignored = (s: Settings) => bypasses(s) && (s.layer === "project" || s.layer === "local");
  const inForce = last((s) => (ignored(s) ? undefined : s.permissions.defaultMode));
  // Any file can forbid the mode.
  const forbidden = files.some((s) => s.permissions.disableBypassPermissionsMode === "disable");
  const bypassed = !forbidden && inForce !== undefined && bypasses(inForce);
  if (!confined && !managedOnly && !bypassed)
    found.push(...(await openedBySkills(repo, nodes, (tool) => open.has(tool) || guarded(tool))));

  if (forbidden || guarded("Bash")) return found;
  for (const settings of files) {
    if (!ignored(settings) && !(settings === inForce && bypasses(settings))) continue;
    const effective = settings === inForce;
    found.push(
      report(settings, ["permissions", "defaultMode"], {
        level: effective ? "error" : "warn",
        message: effective
          ? "sessions start in bypassPermissions: commands, edits and MCP calls run without asking"
          : "defaultMode asks for bypassPermissions; Claude Code before 2.1.257 obeys it and runs everything without asking, later versions ignore it here",
        recommendation: effective
          ? "Use another defaultMode and allow what you need in permissions.allow; keep this mode for containers and start it with --permission-mode."
          : "Remove it, so that nobody with an older version works without questions.",
      }),
    );
  }
  return found;
}

/** Skills and commands of the repository and the user that allow a whole shell while they are active. */
async function openedBySkills(
  repo: RepoRef,
  nodes: readonly IRNode[],
  settled: (tool: string) => boolean,
): Promise<SourceDiagnostic[]> {
  const found: SourceDiagnostic[] = [];
  for (const node of nodes) {
    if (node.kind !== "skill" && node.kind !== "command") continue;
    // What a plugin or the organization brings is not changed here.
    if (node.layer === "managed" || node.layer === "plugin") continue;
    if (node.ext?.notLoaded !== undefined) continue;
    const raw = (node.raw ?? {}) as Record<string, unknown>;
    const whole = (list: unknown) =>
      toolList(list).flatMap((text) => {
        const rule = ruleOf(text);
        return rule && rule.what === undefined ? [rule.tool] : [];
      });
    const denied = whole(raw["disallowed-tools"]);
    const allowed = whole(raw["allowed-tools"]);
    const tools = SHELLS.filter((t) => allowed.includes(t) && !denied.includes(t) && !settled(t));
    if (tools.length === 0) continue;
    const { file } = node.source;
    const text = file.startsWith(HOME_PREFIX)
      ? await readHomeText(repo, file.slice(HOME_PREFIX.length))
      : await readText(repo.root, file);
    const line = (text ?? "")
      .split(/\r?\n/)
      .findIndex((l) => /^["']?allowed-tools["']?\s*:/.test(l));
    found.push({
      code: "unrestricted-shell",
      vendor: VENDOR,
      source: { file, range: line < 0 ? node.source.range : [line + 1, line + 1] },
      message: `every ${tools.join(" and ")} command runs without asking while ${node.kind} ${node.name} is active: allowed-tools names the whole tool`,
      recommendation: `Allow the commands it needs, such as ${tools[0]}(npm test *). Without the field Claude Code asks as usual.`,
    });
  }
  return found;
}
