import { isBuiltin } from "@daedalyze/adapter-kit";
import { describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const agents = adapter.builtins?.agents;
const skills = adapter.builtins?.skills;

describe("built-in names of Claude Code by version", () => {
  it("follows the releases a name shipped in", () => {
    expect(isBuiltin("pr-comments", skills, "1.0.60")).toBe(true);
    expect(isBuiltin("pr-comments", skills, "2.1.200")).toBe(false);
    expect(isBuiltin("Bash", agents, "2.1.0")).toBe(true);
    expect(isBuiltin("Bash", agents, "2.1.200")).toBe(false);
    expect(isBuiltin("Explore", agents, "1.0.128")).toBe(false);
    expect(isBuiltin("Explore", agents, "2.1.353")).toBe(true);
    expect(isBuiltin("workflow-authoring", skills, "2.1.100")).toBe(false);
    expect(isBuiltin("workflow-authoring", skills, "2.1.353")).toBe(true);
  });

  it("keeps a name whose later absence came from reading bytecode, and init everywhere", () => {
    expect(isBuiltin("claude", agents, "2.1.353")).toBe(true);
    expect(isBuiltin("slides", skills, "2.1.353")).toBe(true);
    expect(isBuiltin("init", skills, "1.0.0")).toBe(true);
  });

  it("counts every name as built in when the session has no version", () => {
    expect(isBuiltin("pr-comments", skills)).toBe(true);
  });
});
