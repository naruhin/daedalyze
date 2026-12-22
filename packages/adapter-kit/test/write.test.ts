import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyFileEdits, describeEdit, replaceLines } from "../src/index.ts";

describe("file edits", () => {
  it("replace or cut lines and keep line endings", () => {
    expect(replaceLines("a\nb\nc\n", [2, 2], "")).toBe("a\nc\n");
    expect(replaceLines("a\r\nb\r\nc\r\n", [1, 2], "")).toBe("c\r\n");
    expect(replaceLines("a\nb\n", [1, 2], "x\ny\n")).toBe("x\ny\n");
    expect(replaceLines("a\nb", [2, 2], "z")).toBe("a\nz");
  });

  it("apply under a root and refuse paths outside it", async () => {
    const root = mkdtempSync(join(tmpdir(), "dz-edits-"));
    try {
      writeFileSync(join(root, "a.md"), "1\n2\n3\n");
      writeFileSync(join(root, "b.md"), "gone\n");
      await applyFileEdits(root, [
        { file: "b.md", delete: true },
        { file: "a.md", range: [2, 2], newText: "" },
      ]);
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
  });
});
