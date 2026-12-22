import { describe, expect, it } from "vitest";
import { CLAUDE_MODEL, model } from "../src/index.ts";

const call = { system: "Judge it.", prompt: "<criterion>x</criterion>", model: CLAUDE_MODEL };

describe("claude as a model", () => {
  it("sends the prompt on stdin with tools, MCP and the session file off", () => {
    const cmd = model.command({ ...call, effort: "low", maxCostUsd: 0.1 }, {});
    expect(cmd.command).toBe("claude");
    expect(cmd.stdin).toBe(call.prompt);
    expect(cmd.args).toEqual([
      "-p",
      "--output-format",
      "json",
      "--model",
      CLAUDE_MODEL,
      "--system-prompt",
      "Judge it.",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--disable-slash-commands",
      "--effort",
      "low",
      "--max-budget-usd",
      "0.1",
      "--tools",
      "",
    ]);
    expect(cmd.args).not.toContain("--bare");
    expect(cmd.env).toMatchObject({ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
  });

  it("runs bare with an API key, which skips the user's hooks and CLAUDE.md", () => {
    const cmd = model.command(call, { ANTHROPIC_API_KEY: "k" });
    expect(cmd.args.slice(0, 6)).toEqual([
      "-p",
      "--output-format",
      "json",
      "--model",
      CLAUDE_MODEL,
      "--bare",
    ]);
    expect(cmd.args.join(" ")).not.toContain("k ");
  });

  it("reads the result object and its cost", () => {
    const stdout = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: '{"verdict":"PASS"}',
      total_cost_usd: 0.012,
    });
    expect(model.parse({ code: 0, stdout, stderr: "" })).toEqual({
      text: '{"verdict":"PASS"}',
      costUsd: 0.012,
    });
  });

  it("throws on an error result, keeping its cost, and on output that is not a result", () => {
    const stdout = JSON.stringify({
      type: "result",
      subtype: "error_max_budget_usd",
      is_error: true,
      total_cost_usd: 0.1,
    });
    let error: unknown;
    try {
      model.parse({ code: 1, stdout, stderr: "" });
    } catch (e) {
      error = e;
    }
    expect((error as Error).message).toBe("claude: error_max_budget_usd");
    expect((error as { costUsd?: number }).costUsd).toBe(0.1);
    expect(() =>
      model.parse({ code: 1, stdout: "", stderr: "Invalid API key · Please run /login" }),
    ).toThrow("claude exited with 1: Invalid API key · Please run /login");
  });
});
