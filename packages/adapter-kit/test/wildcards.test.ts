import { describe, expect, it } from "vitest";
import { pathMatcher, wildcard, wildcardsMeet } from "../src/index.ts";

describe("wildcard", () => {
  it("takes * for any text and all else as it is", () => {
    expect(wildcard("a*c", "abbc")).toBe(true);
    expect(wildcard("a*c", "ac")).toBe(true);
    expect(wildcard("a*c", "abd")).toBe(false);
    expect(wildcard("a.c", "abc")).toBe(false);
    expect(wildcard("*", "")).toBe(true);
    expect(wildcard("", "a")).toBe(false);
  });

  it("takes a * of the text for a letter, so a pattern can be tested by another", () => {
    expect(wildcard("curl *", "curl -s *")).toBe(true);
    expect(wildcard("curl -s x", "curl -s *")).toBe(false);
  });

  it("does not hang on many stars", () => {
    expect(wildcard("*a".repeat(40), "a".repeat(5000).concat("b"))).toBe(false);
  });
});

describe("wildcardsMeet", () => {
  it("finds a text for both patterns", () => {
    expect(wildcardsMeet("curl *", "* | sh")).toBe(true);
    expect(wildcardsMeet("curl *", "wget *")).toBe(false);
    expect(wildcardsMeet("a*b", "ab")).toBe(true);
    expect(wildcardsMeet("a*b", "a")).toBe(false);
    expect(wildcardsMeet("*", "")).toBe(true);
  });
});

describe("pathMatcher", () => {
  it("takes in hidden files, at the top too, and nothing without globs", () => {
    const matches = pathMatcher(["**/CLAUDE.md", ".claude/skills/**"]);
    expect(["CLAUDE.md", "a/b/CLAUDE.md", ".claude/skills/x/SKILL.md"].every(matches)).toBe(true);
    expect(["CLAUDE.md.bak", "a/.claude/skills/x/SKILL.md"].some(matches)).toBe(false);
    expect(pathMatcher([])("CLAUDE.md")).toBe(false);
  });
});
