import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { addToJson, applyFileEdits, describeEdit, patchEdits, replaceLines } from "../src/index.ts";

describe("file edits", () => {
  it("replace or cut lines and keep line endings", () => {
    expect(replaceLines("a\nb\nc\n", [2, 2], "")).toBe("a\nc\n");
    expect(replaceLines("a\r\nb\r\nc\r\n", [1, 2], "")).toBe("c\r\n");
    expect(replaceLines("a\nb\n", [1, 2], "x\ny\n")).toBe("x\ny\n");
    expect(replaceLines("a\nb", [2, 2], "z")).toBe("a\nz");
    // An empty range inserts: before a line, and after the last one.
    expect(replaceLines("a\nb\n", [2, 1], "x\n")).toBe("a\nx\nb\n");
    expect(replaceLines("a\nb\n", [3, 2], "x\n")).toBe("a\nb\nx\n");
  });

  it("apply under a root and refuse paths outside it", async () => {
    const root = mkdtempSync(join(tmpdir(), "dz-edits-"));
    try {
      writeFileSync(join(root, "a.md"), "1\n2\n3\n");
      writeFileSync(join(root, "b.md"), "gone\n");
      await applyFileEdits(root, [
        { file: "b.md", delete: true },
        { file: "a.md", range: [2, 2], newText: "" },
        { file: "new/c.md", create: "c\n" },
      ]);
      expect(readFileSync(join(root, "new/c.md"), "utf8")).toBe("c\n");
      // Creating never overwrites.
      await expect(applyFileEdits(root, [{ file: "a.md", create: "x" }])).rejects.toThrow(
        /exists already/,
      );
      expect(readFileSync(join(root, "a.md"), "utf8")).toBe("1\n3\n");
      expect(() => readFileSync(join(root, "b.md"))).toThrow();
      await expect(applyFileEdits(root, [{ file: "../x.md", delete: true }])).rejects.toThrow(
        /outside/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("describe themselves in one line", () => {
    expect(describeEdit({ file: "a.md", delete: true })).toBe("delete a.md");
    expect(describeEdit({ file: "a.md", range: [3, 3], newText: "" })).toBe("cut line 3 of a.md");
    expect(describeEdit({ file: "a.json", range: [1, 9], newText: "{}" })).toBe(
      "rewrite lines 1-9 of a.json",
    );
    expect(describeEdit({ file: "a.md", create: "x" })).toBe("create a.md");
    expect(describeEdit({ file: "a.md", range: [4, 3], newText: "x" })).toBe(
      "insert before line 4 of a.md",
    );
  });
});

describe("a refused patch", () => {
  const node = (id: string, layer: string) =>
    ({
      id,
      layer,
      vendor: "v",
      kind: "rule",
      source: { file: "a.md", range: [1, 1] },
    }) as unknown as IRNode;
  const ir = { nodes: [node("ok", "project"), node("mine", "user")] } as unknown as HarnessIR;
  const write = (ops: Parameters<typeof patchEdits>[1]["ops"]) =>
    patchEdits(ir, { ops }, { root: "." }, { vendor: "v", remove: () => "lines" });

  it("names every operation it cannot do and gives no edits", async () => {
    const result = await write([
      { op: "remove", id: "ok" },
      { op: "remove", id: "mine" },
      { op: "remove", id: "gone" },
      { op: "setText", id: "ok", text: "x" },
    ]);
    expect(result).toEqual({
      refused: [
        { op: 1, reason: expect.stringContaining("user layer") },
        { op: 2, reason: "no component gone in the harness" },
        { op: 3, reason: expect.stringContaining("not supported yet") },
      ],
    });
    expect(await write([{ op: "remove", id: "ok" }])).toEqual({
      edits: [{ file: "a.md", range: [1, 1], newText: "" }],
    });
  });
});

describe("a value added to JSON", () => {
  it("keeps the comments, the indent and the line ends of the file", () => {
    const text = '{\r\n\t// ours\r\n\t"hooks": {\r\n\t\t"Stop": [1]\r\n\t}\r\n}\r\n';
    const after = addToJson(text, ["hooks", "Stop"], 2, { append: true });
    expect(after).toMatch(/^\{\r\n\t\/\/ ours\r\n\t"hooks": \{\r\n\t\t"Stop": \[/);
    expect(String(after).match(/(?<!\r)\n/)).toBeNull();
    expect(addToJson("\uFEFF{}", ["a", "b"], 1)).toMatch(/^\uFEFF\{\s+"a": \{\s+"b": 1\s+\}\s+\}$/);
    expect(addToJson("", ["a"], 1, { append: true, start: { version: 1 } })).toBe(
      '{\n  "version": 1,\n  "a": [\n    1\n  ]\n}\n',
    );
  });

  it("is refused where it would replace or guess something", () => {
    const refused = (text: string, options = {}) =>
      expect(addToJson(text, ["a", "b"], 1, options), text).toHaveProperty("cannot");
    refused('{"a": {"b": 2}}');
    refused('{"a": {"b": 2}}', { append: true });
    refused('{"a": 1}');
    refused("[]");
    refused('{"a": ');
    refused("{} // ours", { strict: true });
  });
});
