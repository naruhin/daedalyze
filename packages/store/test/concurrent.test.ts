import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const here = fileURLToPath(new URL("..", import.meta.url));
const index = pathToFileURL(join(here, "src", "index.ts")).href;

/** Opens every store in a process of its own, at the given time; resolves to its stderr on failure. */
function openStores(dir: string, at: number): Promise<string> {
  const code = `
    const { LabelStore, RunStore, TraceStore } = await import(${JSON.stringify(index)});
    await new Promise((r) => setTimeout(r, ${at} - Date.now()));
    (await RunStore.open(${JSON.stringify(join(dir, "runs.sqlite"))})).close();
    (await LabelStore.open(${JSON.stringify(join(dir, "labels.sqlite"))})).close();
    (await TraceStore.open(${JSON.stringify(join(dir, "store.sqlite"))})).close();
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", code],
      { cwd: here, stdio: ["ignore", "ignore", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (exit) => resolve(exit === 0 ? "" : stderr));
  });
}

it("lets several processes open new stores at the same time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dz-store-"));
  try {
    const at = Date.now() + 2500;
    const failures = await Promise.all(Array.from({ length: 5 }, () => openStores(dir, at)));
    expect(failures.filter(Boolean)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
