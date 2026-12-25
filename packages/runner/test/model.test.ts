import { type ChildProcess, spawn as nodeSpawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import type { Readable } from "node:stream";
import type { HeadlessModel } from "@daedalyze/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type HostSpawn, hostModel, hostSpawn, jsonReply } from "../src/index.ts";

const Shape = z.object({ verdict: z.enum(["PASS", "FAIL"]) });

describe("jsonReply", () => {
  it("reads the whole text, a fenced block or the outer braces", () => {
    expect(jsonReply('{"verdict":"PASS"}', Shape)).toEqual({ verdict: "PASS" });
    expect(jsonReply('Sure.\n```json\n{"verdict":"FAIL"}\n```', Shape)).toEqual({
      verdict: "FAIL",
    });
    expect(jsonReply('Verdict follows {"verdict":"PASS"} done', Shape)).toEqual({
      verdict: "PASS",
    });
  });

  it("says why a reply is not usable", () => {
    expect(() => jsonReply("PASS", Shape)).toThrow("reply is not JSON");
    expect(() => jsonReply('{"verdict":"MAYBE"}', Shape)).toThrow(
      /reply does not match the format: verdict:/,
    );
  });
});

const echo: HeadlessModel = {
  defaultModel: "m",
  command: (call, env) => ({
    command: "echo-model",
    args: ["--model", call.model, ...(env.SECRET ? ["--keyed"] : [])],
    stdin: call.prompt,
    env: { EXTRA: "1" },
  }),
  parse: (exit) => {
    if (exit.code !== 0) throw new Error(`failed: ${exit.stderr}`);
    return { text: exit.stdout, costUsd: 0.5 };
  },
};

describe("hostModel", () => {
  it("starts the command in an empty temporary directory and removes it after", async () => {
    let seen: { cwd: string; files: string[]; env: NodeJS.ProcessEnv; args: string[] } | undefined;
    const spawn: HostSpawn = async (command, options) => {
      seen = {
        cwd: options.cwd,
        files: readdirSync(options.cwd),
        env: options.env,
        args: command.args,
      };
      return { code: 0, stdout: `got ${command.stdin}`, stderr: "" };
    };
    const call = hostModel(echo, { spawn, hostEnv: { SECRET: "k", PATH: "/bin" } });
    const reply = await call({ system: "s", prompt: "hello", model: "m1" });
    expect(reply).toEqual({ text: "got hello", costUsd: 0.5 });
    expect(seen?.files).toEqual([]);
    expect(seen?.args).toEqual(["--model", "m1", "--keyed"]);
    expect(seen?.env).toMatchObject({ SECRET: "k", PATH: "/bin", EXTRA: "1" });
    expect(existsSync(seen?.cwd ?? "")).toBe(false);
  });

  it("keeps the reply when a process still holds the directory", async () => {
    let dir = "";
    let held: ChildProcess | undefined;
    const spawn: HostSpawn = async (_command, options) => {
      dir = options.cwd;
      // Like a helper process the CLI leaves behind; Windows does not remove its directory.
      held = nodeSpawn(process.execPath, ["-e", "console.log(1); setTimeout(() => {}, 30_000)"], {
        cwd: dir,
        stdio: ["ignore", "pipe", "ignore"],
      });
      await once(held.stdout as Readable, "data");
      return { code: 0, stdout: "paid for", stderr: "" };
    };
    try {
      const reply = await hostModel(echo, { spawn, hostEnv: {} })({
        system: "",
        prompt: "",
        model: "m",
      });
      expect(reply.text).toContain("paid for");
    } finally {
      held?.kill();
    }
    await vi.waitFor(() => expect(existsSync(dir)).toBe(false), { timeout: 15_000, interval: 100 });
  }, 20_000);

  it("passes the parse error on", async () => {
    const spawn: HostSpawn = async () => ({ code: 1, stdout: "", stderr: "no login" });
    const call = hostModel(echo, { spawn, hostEnv: {} });
    await expect(call({ system: "", prompt: "", model: "m" })).rejects.toThrow("failed: no login");
  });
});

describe("hostSpawn", () => {
  it("writes the prompt to standard input and collects the output", async () => {
    const exit = await hostSpawn(
      {
        command: process.execPath,
        args: [
          "-e",
          "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(s.toUpperCase());process.stderr.write(process.env.DZ_T||'')})",
        ],
        stdin: "prompt text",
      },
      { cwd: process.cwd(), env: { ...process.env, DZ_T: "env ok" } },
    );
    expect(exit).toEqual({ code: 0, stdout: "PROMPT TEXT", stderr: "env ok" });
  });

  it("names a command that is not installed", async () => {
    await expect(
      hostSpawn(
        { command: "dz-no-such-command-xyz", args: [], stdin: "" },
        { cwd: process.cwd(), env: process.env },
      ),
    ).rejects.toThrow("dz-no-such-command-xyz is not installed or not on PATH");
  });
});
