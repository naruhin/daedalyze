import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HeadlessModel, HostCommand, ModelCall, ModelReply } from "@daedalyze/adapter-kit";
import type { z } from "zod";
import { removeTemp } from "./temp.ts";

/**
 * Model calls of the judge and of `dataset generate`. By default they go
 * through a vendor CLI on the host with the user's own login (SPEC: "Model calls");
 * tests pass a fake. Every call costs money, so the commands that
 * make them show what they will send and ask first.
 */

/** One model call; throws when it fails. An error may carry `costUsd`. */
export type ModelFn = (call: ModelCall, signal?: AbortSignal) => Promise<ModelReply>;

/** A model id pinned for a task, and how to call it. */
export interface PinnedModel {
  model: string;
  call: ModelFn;
}

export interface HostExit {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Starts a host command in `cwd`; replaceable in tests. */
export type HostSpawn = (
  command: HostCommand,
  options: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal },
) => Promise<HostExit>;

export const hostSpawn: HostSpawn = (command, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(command.command, command.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", (error: NodeJS.ErrnoException) =>
      reject(
        error.code === "ENOENT"
          ? new Error(`${command.command} is not installed or not on PATH`)
          : error,
      ),
    );
    child.on("close", (code) =>
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
    child.stdin.on("error", () => {
      // The command quit before reading its input; its exit says why.
    });
    child.stdin.end(command.stdin);
  });

export interface HostModelOptions {
  spawn?: HostSpawn;
  hostEnv?: NodeJS.ProcessEnv;
  /** Per call; default 5 minutes. */
  timeoutMs?: number;
}

/**
 * A vendor CLI as a model. Each call starts in its own empty temporary
 * directory, so no project files, settings or hooks are in reach.
 */
export function hostModel(spec: HeadlessModel, options: HostModelOptions = {}): ModelFn {
  const run = options.spawn ?? hostSpawn;
  const hostEnv = options.hostEnv ?? process.env;
  const timeoutMs = options.timeoutMs ?? 300_000;
  return async (call, signal) => {
    const cwd = await mkdtemp(join(tmpdir(), "dz-model-"));
    try {
      const command = spec.command(call, hostEnv);
      const timeout = AbortSignal.timeout(timeoutMs);
      const exit = await run(command, {
        cwd,
        env: { ...hostEnv, ...command.env },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      return spec.parse(exit);
    } finally {
      await removeTemp(cwd);
    }
  };
}

/** The cost an error of a model call carries, if the CLI reported one. */
export const errorCost = (error: unknown): number =>
  typeof (error as { costUsd?: unknown })?.costUsd === "number"
    ? (error as { costUsd: number }).costUsd
    : 0;

/**
 * The JSON object of a reply: the whole text, a fenced block, or the span
 * from the first `{` to the last `}`; validated against `schema`.
 */
export function jsonReply<T>(text: string, schema: z.ZodType<T>): T {
  const candidates = [text.trim()];
  const fenced = /```(?:json)?\s*\n([\s\S]*?)\n?```/.exec(text);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  let invalid: string | undefined;
  for (const candidate of candidates) {
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      continue;
    }
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    invalid = result.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
  }
  throw new Error(invalid ? `reply does not match the format: ${invalid}` : "reply is not JSON");
}
