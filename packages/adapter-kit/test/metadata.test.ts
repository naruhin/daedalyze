import { describe, expect, it } from "vitest";
import { editBody, editFrontmatter, editRule, parseFrontmatter } from "../src/index.ts";

const file = (yaml: string, body = "\nBody\n") => `---\n${yaml}\n---\n${body}`;
const set = (yaml: string, key: string, value: string | string[] | null) => {
  const after = editFrontmatter(file(yaml), { key, value });
  if (typeof after !== "string") return after;
  const read = /^---\n([\s\S]*?)\n---\n\nBody\n$/.exec(after);
  return read ? read[1] : after;
};

describe("a key of the frontmatter", () => {
  it("is replaced in place, in its own quotes, next to its comment", () => {
    expect(set("a: 1 # x\nd: old # why\nz: 2", "d", "new")).toBe("a: 1 # x\nd: new # why\nz: 2");
    expect(set("d: 'old'", "d", "it's: #1")).toBe("d: 'it''s: #1'");
    expect(set('d: "old"', "d", "new")).toBe('d: "new"');
    expect(set("d: old", "d", "yes: no")).toBe('d: "yes: no"');
    expect(set("d: old", "d", "true")).toBe('d: "true"');
    expect(set("d:\nz: 1", "d", "new")).toBe("d: new\nz: 1");
    expect(set('"d" : old', "d", "new")).toBe('"d" : new');
  });

  it("replaces and writes long texts", () => {
    const folded = "d: >-\n  one\n  two\n\n# next\nz: 1";
    expect(set(folded, "d", "short")).toBe("d: >-\n  short\n\n# next\nz: 1");
    expect(set("d: one\n  two\nz: 1", "d", "new")).toBe("d: new\nz: 1");
    expect(set("d: old\nz: 1", "d", "a\nb")).toMatch(/^d: [\s\S]*\nz: 1$/);
    const text = editFrontmatter(file("d: old"), { key: "d", value: "a\n\n- b: c" });
    expect(parseFrontmatter(text as string).data).toEqual({ d: "a\n\n- b: c" });
  });

  it("is added at the end and deleted with its comment", () => {
    expect(set("a: 1\n# last", "d", "new")).toBe("a: 1\n# last\nd: new");
    expect(set("l:\n  - a # x\n  # in l\n  - b\n# z\nz: 1", "l", null)).toBe("# z\nz: 1");
    expect(set("a: 1\nd: >-\n  x\n  y", "d", null)).toBe("a: 1");
    expect(set("a: 1", "d", null)).toBe("a: 1");
    // The last key takes the fences with it.
    expect(editFrontmatter(file("d: x"), { key: "d", value: null })).toBe("\nBody\n");
    expect(editFrontmatter("Body\n", { key: "d", value: "x" })).toBe("---\nd: x\n---\nBody\n");
    expect(editFrontmatter("---\n---\nBody\n", { key: "d", value: "x" })).toBe(
      "---\nd: x\n---\nBody\n",
    );
  });

  it("keeps the lines and the quotes of a list", () => {
    const list = 'l:\n    - "a" # why\n    # about b\n    - "b"\nz: 1';
    expect(set(list, "l", ["b", "c"])).toBe('l:\n    # about b\n    - "b"\n    - "c"\nz: 1');
    expect(set('l: [ "a", "b" ] # x', "l", ["b", "c, d"])).toBe('l: [ "b", "c, d" ] # x');
    expect(set("l: x", "l", ["a", "b"])).toBe("l: a, b");
    expect(set("l: x", "l", ["a", "{b,c}"])).toBe('l:\n  - a\n  - "{b,c}"');
  });

  it("stays when it already has the value", () => {
    expect(set("d: >-\n  a\n  b", "d", "a b")).toBe("d: >-\n  a\n  b");
    expect(set("l: a,b", "l", ["a", "b"])).toBeTypeOf("string");
  });

  it("is not changed where something else would go with it", () => {
    const refused = { cannot: expect.any(String) };
    expect(set("d: &x old\nz: *x", "d", "new")).toEqual(refused);
    expect(set("a: [", "d", "new")).toEqual(refused);
    expect(set("{a: 1}", "d", "new")).toEqual(refused);
    expect(set("- a", "d", "new")).toEqual(refused);
    expect(set("d: # why\n  old", "d", "new")).toEqual(refused);
    expect(set("d: >- # why\n  old", "d", "new")).toEqual(refused);
    expect(set("l: [\n  a, # why\n  b\n ]", "l", ["b"])).toEqual(refused);
    expect(editFrontmatter("\uFEFFBody", { key: "d", value: "x" })).toEqual(refused);
  });
});

describe("the body", () => {
  it("changes between the blank lines around it", () => {
    expect(editBody("---\na: 1\n---\n\n\nOld\n\n", "\n\nNew\n\ntext\n\n\n")).toBe(
      "---\na: 1\n---\n\n\nNew\n\ntext\n\n",
    );
    expect(editBody("Old", "    code\nx")).toBe("    code\nx");
    expect(editBody("", "New")).toBe("New\n");
    expect(editBody("---\na: 1\n---", "New")).toBe("---\na: 1\n---\n\nNew\n");
    expect(editBody("Old\n", "---\na: 1\n---\nNew")).toEqual({ cannot: expect.any(String) });
  });
});

describe("a rule", () => {
  const text = "# T\n\n- one\n  goes on\n12) two\n- three\n";
  it("keeps its bullet, and long texts their indent", () => {
    expect(editRule(text, [3, 4], "new")).toBe("# T\n\n- new\n12) two\n- three\n");
    expect(editRule(text, [5, 5], "a\nb")).toBe("# T\n\n- one\n  goes on\n12) a\n    b\n- three\n");
  });
  it("stays one list item", () => {
    for (const rule of ["a\n- b", "a\n\nb", "a\n```\nb"])
      expect(editRule(text, [3, 4], rule), rule).toEqual({ cannot: expect.any(String) });
    expect(editRule("plain\n", [1, 1], "x")).toEqual({ cannot: expect.any(String) });
  });
});
