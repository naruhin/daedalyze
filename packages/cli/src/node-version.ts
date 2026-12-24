/**
 * The Node.js version the CLI needs. No imports: an older Node fails while it
 * loads the other modules (`node:zlib` has no zstd there), so `bin.ts` asks
 * this one first.
 */
export const NODE_NEEDED = "22.15";
export const NODE_ADVICE = `Install Node.js ${NODE_NEEDED} or later from https://nodejs.org or with your version manager.`;

export function nodeIsOld(version: string): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  const [needMajor = 0, needMinor = 0] = NODE_NEEDED.split(".").map(Number);
  return major < needMajor || (major === needMajor && minor < needMinor);
}
