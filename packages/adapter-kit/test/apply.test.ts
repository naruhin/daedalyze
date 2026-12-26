import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyFileEdits,
  changedLines,
  changesDigest,
  type FileEdit,
  replaceLines,
  resolveEdits,
  type WriteError,
  writeChanges,
} from "../src/index.ts";

/** Called before every rename; a test throws from it to break the disk. */
const disk = vi.hoisted(() => ({ onRename: (_from: string, _to: string): void => {} }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof fsp>();
  return {
    ...real,
    rename: async (from: string, to: string) => {
      disk.onRename(from, to);
      return real.rename(from, to);
    },
  };
});

let base = "";
let root = "";
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "dz-apply-"));
  root = join(base, "repo");
  mkdirSync(root);
});
afterEach(() => {
  disk.onRename = () => {};
  rmSync(base, { recursive: true, force: true });
});

const put = (path: string, text: string | Buffer, under = root) => {
  mkdirSync(dirname(join(under, path)), { recursive: true });
  writeFileSync(join(under, path), text);
};
const read = (path: string, under = root) => readFileSync(join(under, path), "utf8");
/** Every file and link under the root with its content, to see that nothing else moved. */
const tree = (dir = ""): Record<string, string> =>
  Object.fromEntries(
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isSymbolicLink()) return [[path, "link"]];
      return e.isDirectory()
        ? Object.entries({ [path]: "dir", ...tree(path) })
        : [[path, read(path)]];
    }),
  );
const failure = async (work: Promise<unknown>): Promise<WriteError> =>
  work.then(
    () => Promise.reject(new Error("expected a failure")),
    (error) => error as WriteError,
  );
const linkDir = (target: string, path: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  symlinkSync(target, join(root, path), "junction");
};
const cut = (file: string, line: number): FileEdit => ({ file, range: [line, line], newText: "" });

describe("lines", () => {
  it("get the ending used at their place", () => {
    expect(replaceLines("a\r\nb\r\n", [2, 2], "x\ny\n")).toBe("a\r\nx\r\ny\r\n");
    expect(replaceLines("a\r\nb", [3, 2], "x")).toBe("a\r\nb\r\nx");
    expect(replaceLines("a\r\nb\nc\r\n", [2, 2], "x")).toBe("a\r\nx\nc\r\n");
    expect(replaceLines("a\nb\n", [1, 1], "x\r\n")).toBe("x\nb\n");
    expect(replaceLines("\uFEFFa\nb\n", [2, 2], "x")).toBe("\uFEFFa\nx\n");
  });

  it("are narrowed to those that differ", () => {
    const at = (before: string, after: string) => {
      const edit = changedLines("f", before, after);
      if (edit && "range" in edit)
        expect(replaceLines(before, edit.range, edit.newText)).toBe(after);
      return edit;
    };
    expect(at("a\nb\nc\n", "a\nx\nc\n")).toEqual({ file: "f", range: [2, 2], newText: "x\n" });
    expect(at("a\nb\nc\n", "a\nc\n")).toEqual({ file: "f", range: [2, 2], newText: "" });
    expect(at("a\nc\n", "a\nb\nc\n")).toEqual({ file: "f", range: [2, 1], newText: "b\n" });
    expect(at("a\na\n", "a\na\na\n")).toEqual({ file: "f", range: [3, 2], newText: "a\n" });
    expect(at("a\nb", "a\nc")).toEqual({ file: "f", range: [2, 2], newText: "c" });
    expect(at("a\n", "a\n")).toBeNull();
  });
});

describe("resolving edits", () => {
  it("writes nothing and drops edits that change nothing", async () => {
    put("a.md", "1\n2\n");
    put("b.md", "same\n");
    const before = tree();
    const changes = await resolveEdits(root, [
      cut("a.md", 2),
      { file: "b.md", range: [1, 1], newText: "same" },
      { file: "new/c.md", create: "c\n" },
    ]);
    expect(changes).toEqual([
      { file: "a.md", target: "a.md", before: "1\n2\n", after: "1\n" },
      { file: "new/c.md", target: "new/c.md", before: null, after: "c\n" },
    ]);
    expect(tree()).toEqual(before);
  });

  it("refuses edits that do not fit the files", async () => {
    put("a.md", "1\n");
    put("bin", Buffer.from([0x61, 0xff, 0x0a]));
    const code = async (...edits: FileEdit[]) => (await failure(resolveEdits(root, edits))).code;
    expect(await code({ file: "a.md", create: "x" })).toBe("invalid");
    expect(await code(cut("gone.md", 1))).toBe("invalid");
    expect(await code({ file: "gone.md", delete: true })).toBe("invalid");
    expect(await code(cut("a.md", 2))).toBe("invalid");
    // Written back as UTF-8, the odd byte would be lost.
    expect(await code(cut("bin", 1))).toBe("invalid");
  });

  it("refuses paths outside the repository, also through links, and git's own files", async () => {
    put("secret.md", "s\n", base);
    put(".git/config", "[core]\n");
    linkDir(base, "out");
    linkDir(join(root, ".git"), "g");
    const files = ["../secret.md", join(base, "secret.md"), "out/secret.md", ".git/config"];
    for (const file of [...files, ".GIT/config", "g/config", "."]) {
      expect((await failure(resolveEdits(root, [cut(file, 1)]))).code, file).toBe("outside");
    }
    for (const file of ["../new.md", "out/new.md", "out/deep/new.md", ".git/hooks/pre-commit"]) {
      const error = await failure(resolveEdits(root, [{ file, create: "x" }]));
      expect(error.code, file).toBe("outside");
    }
    expect(
      (await failure(resolveEdits(root, [{ file: "out/secret.md", delete: true }]))).code,
    ).toBe("outside");
    expect(read("secret.md", base)).toBe("s\n");
  });

  it("refuses one file under two names", async () => {
    put("shared/a.md", "1\n2\n");
    linkDir(join(root, "shared"), "linked");
    const error = await failure(resolveEdits(root, [cut("shared/a.md", 1), cut("linked/a.md", 1)]));
    expect(error).toMatchObject({ code: "invalid", files: ["shared/a.md", "linked/a.md"] });
  });
});

describe("links inside the repository", () => {
  it("are kept: the text is edited in the target", async () => {
    put("shared/a.md", "1\n2\n");
    linkDir(join(root, "shared"), "linked");
    const changes = await resolveEdits(root, [cut("linked/a.md", 1)]);
    expect(changes).toMatchObject([{ file: "linked/a.md", target: "shared/a.md" }]);
    await writeChanges(root, changes);
    expect(read("shared/a.md")).toBe("2\n");
    expect(lstatSync(join(root, "linked")).isSymbolicLink()).toBe(true);
  });

  it("are deleted without their target, and only while they lead there", async () => {
    put("shared/a.md", "1\n");
    put("other/a.md", "1\n");
    linkDir(join(root, "shared"), "skills/x");
    const changes = await resolveEdits(root, [{ file: "skills/x", delete: true }]);
    expect(changes).toMatchObject([{ before: null, after: null, link: expect.any(String) }]);

    rmSync(join(root, "skills/x"));
    linkDir(join(root, "other"), "skills/x");
    expect((await failure(writeChanges(root, changes))).code).toBe("stale");

    await applyFileEdits(root, [{ file: "skills/x", delete: true }]);
    expect(tree()).toEqual({
      shared: "dir",
      "shared/a.md": "1\n",
      other: "dir",
      "other/a.md": "1\n",
    });
  });
});

describe("writing changes", () => {
  it("replaces, creates and deletes, and leaves nothing behind", async () => {
    put("a.md", "1\r\n2\r\n");
    put("skill/SKILL.md", "s\n");
    put("skill/scripts/run.sh", "r\n");
    const changes = await resolveEdits(root, [
      { file: "a.md", range: [1, 1], newText: "x\ny\n" },
      { file: "skill/SKILL.md", delete: true },
      { file: "skill/scripts/run.sh", delete: true },
      { file: "agents/b.md", create: "b\n" },
    ]);
    await writeChanges(root, changes);
    expect(tree()).toEqual({ "a.md": "x\r\ny\r\n2\r\n", agents: "dir", "agents/b.md": "b\n" });
  });

  it.skipIf(process.platform === "win32")("keeps the mode of a file", async () => {
    put("run.sh", "1\n2\n");
    chmodSync(join(root, "run.sh"), 0o755);
    await applyFileEdits(root, [cut("run.sh", 1)]);
    expect(statSync(join(root, "run.sh")).mode & 0o777).toBe(0o755);
  });

  it.skipIf(process.platform === "win32")("makes a new script executable", async () => {
    await applyFileEdits(root, [
      { file: "go.sh", create: "go\n", executable: true },
      { file: "plain.sh", create: "go\n" },
    ]);
    expect(statSync(join(root, "go.sh")).mode & 0o100).toBe(0o100);
    expect(statSync(join(root, "plain.sh")).mode & 0o111).toBe(0);
  });

  it("stops before the first write when a file changed since", async () => {
    put("a.md", "1\n2\n");
    put("b.md", "1\n2\n");
    const edits: FileEdit[] = [cut("a.md", 1), cut("b.md", 1), { file: "c.md", create: "c" }];
    const changes = await resolveEdits(root, edits);
    const digest = changesDigest(changes);
    expect(changesDigest(await resolveEdits(root, [...edits].reverse()))).toBe(digest);

    for (const [file, text] of [
      ["b.md", "1\n2\n3\n"],
      ["c.md", "somebody else's"],
    ] as const) {
      put(file, text);
      const before = tree();
      expect(await failure(writeChanges(root, changes))).toMatchObject({
        code: "stale",
        files: [file],
      });
      expect(tree()).toEqual(before);
      if (file === "b.md") {
        expect(changesDigest(await resolveEdits(root, edits))).not.toBe(digest);
        put("b.md", "1\n2\n");
      }
    }
  });

  const three: FileEdit[] = [
    { file: "gone.md", delete: true },
    { file: "gone2.md", delete: true },
    { file: "new/deep/c.md", create: "c\n" },
    cut("a.md", 1),
    cut("b.md", 1),
  ];
  const files = () => {
    for (const file of ["a.md", "b.md", "gone.md", "gone2.md"]) put(file, `${file}\n2\n`);
  };

  it("puts everything back when any step fails", async () => {
    files();
    const before = tree();
    const changes = await resolveEdits(root, three);
    // Two replacements and two deletions: a rename each.
    for (let broken = 1; broken <= 4; broken++) {
      let n = 0;
      disk.onRename = () => {
        if (++n === broken) throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
      };
      expect(await failure(writeChanges(root, changes)), `step ${broken}`).toMatchObject({
        code: "failed",
        message: expect.stringContaining("nothing was changed"),
      });
      expect(tree(), `step ${broken}`).toEqual(before);
    }
    disk.onRename = () => {};
    await writeChanges(root, changes);
    expect(Object.keys(tree()).sort()).toEqual([
      "a.md",
      "b.md",
      "new",
      "new/deep",
      "new/deep/c.md",
    ]);
  });

  it("notices a file that changes halfway and does not overwrite newer text when undoing", async () => {
    files();
    const changes = await resolveEdits(root, three);
    let n = 0;
    disk.onRename = () => {
      // After a.md is written, while b.md is: somebody saves both.
      if (++n !== 2) return;
      put("a.md", "newer\n");
      throw Object.assign(new Error("broken"), { code: "EIO" });
    };
    expect(await failure(writeChanges(root, changes))).toMatchObject({
      code: "partial",
      files: ["a.md"],
    });
    expect(read("a.md")).toBe("newer\n");
    expect(read("b.md")).toBe("b.md\n2\n");
    expect(existsSync(join(root, "new"))).toBe(false);
  });

  it("waits for a file that is held for a moment", async () => {
    files();
    let n = 0;
    disk.onRename = () => {
      if (++n <= 2) throw Object.assign(new Error("held"), { code: "EBUSY" });
    };
    await applyFileEdits(root, [cut("a.md", 1)]);
    expect(read("a.md")).toBe("2\n");
  });
});
