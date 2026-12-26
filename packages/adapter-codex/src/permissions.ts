import type { SourceDiagnostic } from "@daedalyze/adapter-kit";
import type { ConfigDir } from "./layers.ts";

/** A `config.toml`; the later one in a list wins. */
export interface CodexConfig {
  file: string;
  text: string;
  data: Record<string, unknown>;
}

/**
 * Whether commands run without the sandbox (documentation of December 2026).
 * `sandbox_mode` in any file takes the place of `default_permissions`. Without
 * approvals but in a sandbox (`approval_policy = "never"`) a command that needs
 * more is refused, so that alone is no finding. `limits` is what managed
 * requirements still allow. Agent files cannot change either.
 */
export function unrestrictedShell(
  vendor: string,
  configs: readonly CodexConfig[],
  limits = { fullAccess: true, neverAsk: true },
): SourceDiagnostic[] {
  if (!limits.fullAccess) return [];
  const last = (key: string) => configs.findLast((config) => config.data[key] !== undefined);
  const open = fullAccess(last);
  if (!open) return [];
  const { key, value, file, line } = open;
  const unasked = limits.neverAsk && last("approval_policy")?.data.approval_policy === "never";
  return [
    {
      code: "unrestricted-shell",
      level: unasked ? "error" : "warn",
      vendor,
      message: unasked
        ? `commands run without a sandbox (${key}) and without approval (approval_policy)`
        : `commands run without a sandbox: ${key} is "${value}"`,
      recommendation:
        'Use sandbox_mode = "workspace-write", with network_access or writable_roots where commands need more; keep full access for containers and start it with --sandbox.',
      source: { file, range: [line, line] },
    },
  ];
}

/** The setting that switches the sandbox off, when the organization lets it. */
export function openSandbox(
  dirs: readonly ConfigDir[],
  limits: { fullAccess: boolean; neverAsk: boolean },
): (CodexSetting & { layer: ConfigDir["layer"]; asks: boolean }) | undefined {
  const last = (key: string) => dirs.findLast(({ config }) => config?.data[key] !== undefined);
  const open = fullAccess((key) => last(key)?.config ?? undefined);
  const dir = open && last(open.key);
  if (!open || !dir || !limits.fullAccess) return undefined;
  const asks = last("approval_policy")?.config?.data.approval_policy === "untrusted";
  return { ...open, layer: dir.layer, asks };
}

interface CodexSetting {
  key: string;
  value: string;
  file: string;
  line: number;
}

function fullAccess(last: (key: string) => CodexConfig | undefined): CodexSetting | undefined {
  const key = last("sandbox_mode") ? "sandbox_mode" : "default_permissions";
  const config = last(key);
  const value = config?.data[key];
  if (!config || (value !== "danger-full-access" && value !== ":danger-full-access"))
    return undefined;
  return { key, value, file: config.file, line: lineOfKey(config.text, key) };
}

/** Line of a key at the top of a TOML file, before its first table. */
function lineOfKey(text: string, key: string): number {
  const index = text
    .split("\n")
    .findIndex((line) => new RegExp(`^\\s*["']?${key}["']?\\s*=`).test(line));
  return index < 0 ? 1 : index + 1;
}
