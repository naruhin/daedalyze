import { rm } from "node:fs/promises";

/**
 * Removes a temporary directory of a run or a model call. On Windows a process
 * that is still ending, or a virus scanner, can hold it for a moment. What was
 * made in it is paid for by then: a directory that stays must not lose it, so
 * this never throws. What a short wait does not free is tried again beside the work.
 */
export async function removeTemp(dir: string): Promise<void> {
  const options = { recursive: true, force: true } as const;
  try {
    await rm(dir, { ...options, maxRetries: 3, retryDelay: 100 });
  } catch {
    // Waits a little longer each time, 11 s in all; then it is left to the system.
    void rm(dir, { ...options, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  }
}
