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
import type { Layer } from "@daedalyze/ir";
import { parse as parseJsonc } from "jsonc-parser";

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
  if (!confined) {
    for (const settings of ruling)
      for (const tool of SHELLS) {
        const index = whole(settings, "allow", tool);
        if (index < 0 || guarded(tool)) continue;
        found.push(
          report(settings, ["permissions", "allow", index], {
            message: `every ${tool} command runs without asking: the whole tool is in permissions.allow`,
            recommendation: `Allow the commands you need, such as ${tool}(npm test *), or keep commands in a sandbox (sandbox.enabled with allowUnsandboxedCommands: false).`,
          }),
        );
      }
  }

  // Any file can forbid the mode.
  if (files.some((s) => s.permissions.disableBypassPermissionsMode === "disable")) return found;
  if (guarded("Bash")) return found;
  const bypasses = (s: Settings) => s.permissions.defaultMode === "bypassPermissions";
  const ignored = (s: Settings) => bypasses(s) && (s.layer === "project" || s.layer === "local");
  const inForce = last((s) => (ignored(s) ? undefined : s.permissions.defaultMode));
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
