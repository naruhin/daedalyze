import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type BaseCopy, baseCopy } from "../src/base-copy.ts";

const posix = process.platform !== "win32";
let tmp = "";
let root = "";
let copy: BaseCopy | undefined;

const git = (...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "core.autocrlf=false", ...args],
    { cwd: root, stdio: "pipe" },
  );
const write = (path: string, text: string | Buffer) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const commit = () => {
  git("add", "-A");
  git("commit", "-qm", "c");
};
const at = (path: string) => join((copy as BaseCopy).dir, path);
const read = (path: string) => readFileSync(at(path), "utf8");

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "dz-basecopy-"));
  root = join(tmp, "repo");
  mkdirSync(root);
  git("init", "-q");
  write(".gitignore", "local/\n*.log\n");
  write("CLAUDE.md", "one\ntwo\n");
  write("same.txt", "same\n");
  write("gone/deep/file.md", "was here\n");
});
afterEach(async () => {
  await copy?.cleanup();
  copy = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

it("undoes what changed and leaves everything else as it is now", async () => {
  write(".daedalyze/config.yaml", "budgets: {}\n");
  commit();
  write("CLAUDE.md", "one\nother\n");
  rmSync(join(root, "gone"), { recursive: true });
  write(".claude/skills/new/SKILL.md", "new\n");
  write("local/secret.txt", "ignored\n");
  write("debug.log", "ignored\n");
  write(".daedalyze/config.yaml", "budgets: { x: 1 }\n");

  copy = await baseCopy(root, "HEAD");
  expect(copy.changed).toEqual([".claude/skills/new/SKILL.md", "CLAUDE.md", "gone/deep/file.md"]);
  expect(copy.left).toEqual([]);
  expect(read("CLAUDE.md")).toBe("one\ntwo\n");
  expect(read("gone/deep/file.md")).toBe("was here\n");
  // Not even the empty directory of the skill.
  expect(existsSync(at(".claude"))).toBe(false);
  expect(read("local/secret.txt")).toBe("ignored\n");
  expect(read("debug.log")).toBe("ignored\n");
  // The harness of that version has the config of that version.
  expect(read(".daedalyze/config.yaml")).toBe("budgets: {}\n");
  expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toBe("one\nother\n");

  const { dir } = copy;
  await copy.cleanup();
  copy = undefined;
  expect(existsSync(dir)).toBe(false);
});

it("takes a committed change, also in a directory of a larger repository", async () => {
  write("app/AGENTS.md", "before\n");
  commit();
  write("app/AGENTS.md", "after\n");
  write("other/x.md", "elsewhere\n");
  commit();
  copy = await baseCopy(join(root, "app"), "HEAD~1");
  expect(copy.changed).toEqual(["AGENTS.md"]);
  expect(read("AGENTS.md")).toBe("before\n");
  await expect(baseCopy(root, "no-such-ref")).rejects.toThrow(/no-such-ref|rev-parse/);
});

it("does not take line endings of a checkout for a change", async () => {
  commit();
  write("same.txt", "same\r\n");
  write("CLAUDE.md", "one\r\nother\r\n");
  copy = await baseCopy(root, "HEAD");
  expect(copy.changed).toEqual(["CLAUDE.md"]);
  expect(read("CLAUDE.md")).toBe("one\r\ntwo\r\n");
});

it("runs no filter of the repository, and knows the files that git LFS holds", async () => {
  const pointer = (sha: string) =>
    `version https://git-lfs.github.com/spec/v1\noid sha256:${sha}\nsize 5\n`;
  // sha256 of "data\n"
  const sha = "6667b2d1aab6a00caa5aee5af8ad9f1465e567abf1c209d15727d57b3e8f6e5f";
  write(".gitattributes", "*.md filter=spy\n");
  write("same.bin", pointer(sha));
  write("other.bin", pointer("0".repeat(64)));
  commit();
  const seen = join(tmp, "ran").replaceAll("\\", "/");
  git("config", "filter.spy.clean", `sh -c 'touch "${seen}"; cat'`);
  git("config", "filter.spy.smudge", `sh -c 'touch "${seen}"; cat'`);
  write("same.bin", "data\n");
  write("other.bin", "data\n");
  write("CLAUDE.md", "changed\n");
  copy = await baseCopy(root, "HEAD");
  expect(copy.changed).toEqual(["CLAUDE.md"]);
  expect(copy.left).toEqual(["other.bin"]);
  expect(read("other.bin")).toBe("data\n");
  expect(existsSync(seen)).toBe(false);
});

it.runIf(posix)("restores links and the executable bit", async () => {
  write("hook.sh", "#!/bin/sh\n");
  chmodSync(join(root, "hook.sh"), 0o755);
  symlinkSync("CLAUDE.md", join(root, "AGENTS.md"));
  symlinkSync("same.txt", join(root, "kept"));
  commit();
  chmodSync(join(root, "hook.sh"), 0o644);
  unlinkSync(join(root, "AGENTS.md"));
  write("AGENTS.md", "its own text\n");
  copy = await baseCopy(root, "HEAD");
  expect(copy.changed).toEqual(["AGENTS.md", "hook.sh"]);
  expect(lstatSync(at("AGENTS.md")).isSymbolicLink()).toBe(true);
  expect(read("AGENTS.md")).toBe("one\ntwo\n");
  expect(statSync(at("hook.sh")).mode & 0o100).toBe(0o100);
});

it.runIf(posix)("never writes or deletes through a link out of the repository", async () => {
  commit();
  const outside = join(tmp, "outside/deep");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "file.md"), "not yours\n");
  rmSync(join(root, "gone"), { recursive: true });
  symlinkSync(join(tmp, "outside"), join(root, "gone"));
  // The link is part of the change: it goes, and the directory comes back.
  copy = await baseCopy(root, "HEAD");
  expect(read("gone/deep/file.md")).toBe("was here\n");
  // Git ignores it, so it would stay.
  write(".gitignore", "gone\n");
  await expect(baseCopy(root, "HEAD")).rejects.toThrow("behind a link out of the repository");
  expect(readFileSync(join(outside, "file.md"), "utf8")).toBe("not yours\n");
});
