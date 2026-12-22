import { describe, expect, it } from "vitest";
import { checkNode, isSupportedNode, parseNodeVersion } from "../src/node.ts";

describe("parseNodeVersion", () => {
  it("reads process.versions.node and node --version output", () => {
    expect(parseNodeVersion("22.13.1\n")).toEqual([22, 13, 1]);
    expect(parseNodeVersion("v24.0.0")).toEqual([24, 0, 0]);
    expect(parseNodeVersion("  20.18.0-pre")).toEqual([20, 18, 0]);
  });

  it("rejects anything else", () => {
    expect(parseNodeVersion("")).toBeUndefined();
    expect(parseNodeVersion("node: command not found")).toBeUndefined();
    expect(parseNodeVersion("22.13")).toBeUndefined();
  });
});

describe("isSupportedNode", () => {
  it("needs 22.13 for node:sqlite without a flag", () => {
    expect(isSupportedNode([22, 13, 0])).toBe(true);
    expect(isSupportedNode([22, 21, 0])).toBe(true);
    expect(isSupportedNode([23, 0, 0])).toBe(true);
    expect(isSupportedNode([22, 12, 9])).toBe(false);
    expect(isSupportedNode([20, 18, 0])).toBe(false);
  });
});

describe("checkNode", () => {
  it("accepts a new enough node", () => {
    expect(checkNode("node", false, { output: "22.13.0\n" })).toEqual({
      ok: true,
      version: "22.13.0",
    });
  });

  it("says what to install when node is missing from the PATH", () => {
    const result = checkNode("node", false, { error: "not found" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("Node.js 22.13 or newer");
    expect(result.message).toContain("https://nodejs.org");
    expect(result.message).toContain("daedalyze.nodePath");
  });

  it("names the configured path when it cannot run", () => {
    const result = checkNode("C:/tools/node.exe", true, { error: "spawn EACCES" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("C:/tools/node.exe");
  });

  it("reports an old version", () => {
    const result = checkNode("node", false, { output: "20.18.1" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("v20.18.1");
      expect(result.message).toContain("node:sqlite");
    }
  });

  it("reports output that is not a version", () => {
    const result = checkNode("node", false, { output: "hello" });
    expect(result.ok).toBe(false);
  });
});
