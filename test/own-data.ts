import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Tests keep their stores and caches in a directory of their own. Without it a test
 * that names no store opens the one of the developer, and a branch with a newer
 * format changes it, so that the released version cannot read it any more.
 */
export default function ownData(): () => void {
  const dir = mkdtempSync(join(tmpdir(), "dz-tests-"));
  // The workers start after this and inherit it.
  process.env.XDG_DATA_HOME = join(dir, "data");
  process.env.XDG_CACHE_HOME = join(dir, "cache");
  // Nor do they read what the developer's vendors keep elsewhere than in the home.
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME"]) delete process.env[name];
  return () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
