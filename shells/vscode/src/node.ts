/**
 * Finding a Node.js that can run the analysis server. The server needs
 * `node:sqlite` without a flag (22.13) and zstd in `node:zlib` (22.15).
 */

export const MIN_NODE: readonly [number, number, number] = [22, 15, 0];
export const MIN_NODE_TEXT = `${MIN_NODE[0]}.${MIN_NODE[1]}`;
const INSTALL = `Install Node.js ${MIN_NODE[0]} LTS or newer from https://nodejs.org`;

export type NodeVersion = [number, number, number];

/** Parses the output of `node -p process.versions.node` (`22.15.1`, `v22.15.1`, with a newline). */
export function parseNodeVersion(text: string): NodeVersion | undefined {
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)/.exec(text);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isSupportedNode(version: NodeVersion): boolean {
  for (let i = 0; i < 3; i++) {
    const a = version[i] ?? 0;
    const b = MIN_NODE[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

/** The result of running `<command> -p process.versions.node`. */
export type NodeProbe = { output: string } | { error: string };

export type NodeCheck = { ok: true; version: string } | { ok: false; message: string };

/**
 * Judges a probe of `command`. `configured`: the command comes from the
 * `daedalyze.nodePath` setting rather than the `PATH`.
 */
export function checkNode(command: string, configured: boolean, probe: NodeProbe): NodeCheck {
  const where = configured ? `daedalyze.nodePath (${command})` : "`node` on the PATH";
  if ("error" in probe) {
    return {
      ok: false,
      message: configured
        ? `Daedalyze could not run ${where}: ${probe.error}. Fix the setting or clear it to use \`node\` on the PATH.`
        : `Daedalyze needs Node.js ${MIN_NODE_TEXT} or newer to run its analysis server, but ${where} was not found. ${INSTALL}, or set daedalyze.nodePath.`,
    };
  }
  const version = parseNodeVersion(probe.output);
  if (!version) {
    return {
      ok: false,
      message: `Daedalyze could not read the version of ${where} (got "${probe.output.trim().slice(0, 80)}"). Point daedalyze.nodePath to a Node.js ${MIN_NODE_TEXT}+ executable.`,
    };
  }
  const text = version.join(".");
  if (!isSupportedNode(version)) {
    return {
      ok: false,
      message: `Daedalyze needs Node.js ${MIN_NODE_TEXT} or newer (for node:sqlite and zstd), but ${where} is v${text}. ${INSTALL}, or point daedalyze.nodePath to a newer node.`,
    };
  }
  return { ok: true, version: text };
}
