const REDACTED = "<redacted>";
const isEnvReference = (value: unknown) =>
  typeof value === "string" && /^\$\{[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}$/.test(value);
const SECRET_FLAG = /(key|token|secret|password|passwd|auth|credential)/i;
const SECRET_VALUE = /^[A-Za-z0-9_\-+=]{24,}$/;

/**
 * An MCP server entry of a file outside the repository reduced to its shape.
 * Such entries often carry literal tokens: values of `env` and `headers` are replaced unless they reference a
 * variable, the URL loses its query and credentials, and arguments that look
 * like secrets (or follow a secret-looking flag) are replaced.
 */
export function redactServer(entry: unknown): Record<string, unknown> {
  const raw = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  if (typeof raw.type === "string") out.type = raw.type;
  if (typeof raw.command === "string") out.command = raw.command;
  if (Array.isArray(raw.args)) {
    out.args = raw.args.map((arg, i, all) => {
      if (typeof arg !== "string") return REDACTED;
      const previous = i > 0 ? all[i - 1] : undefined;
      const afterFlag =
        typeof previous === "string" && /^-/.test(previous) && SECRET_FLAG.test(previous);
      const inline = /^--?[^=]+=/.test(arg) && SECRET_FLAG.test(arg.split("=")[0] ?? "");
      if (inline) return `${arg.split("=")[0]}=${REDACTED}`;
      return afterFlag || SECRET_VALUE.test(arg) ? REDACTED : arg;
    });
  }
  if (typeof raw.url === "string") {
    try {
      const url = new URL(raw.url);
      out.url = `${url.protocol}//${url.host}${url.pathname}`;
    } catch {
      out.url = REDACTED;
    }
  }
  for (const key of ["env", "headers", "http_headers"] as const) {
    const map = raw[key];
    if (!map || typeof map !== "object" || Array.isArray(map)) continue;
    out[key] = Object.fromEntries(
      Object.entries(map).map(([k, v]) => [k, isEnvReference(v) ? v : REDACTED]),
    );
  }
  return out;
}
