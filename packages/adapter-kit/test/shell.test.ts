import { describe, expect, it } from "vitest";
import { plainOutput, plainPathsInText, shellReadPaths } from "../src/index.ts";

describe("files a shell command reads", () => {
  it.each([
    ["sed -n '1,80p' src/a.ts", ["src/a.ts"]],
    ["sed 's/a/b.c/' f.txt", ["f.txt"]],
    ["sed -n -e '1p' f.txt", ["f.txt"]],
    ["cat AGENTS.md | head -5 && nl -ba 'docs/x y.md'", ["AGENTS.md", "docs/x y.md"]],
    ["cat a.md 2>&1 | grep 'x;y'", ["a.md"]],
    ["cat src\\a.ts", ["src\\a.ts"]],
    ["cd sub && cat a.md; cd /abs/x && head -n 5 b.md", ["sub/a.md", "/abs/x/b.md"]],
    ["cd ~/x && cat a.md", ["~/x/a.md"]],
    ["cd && cat x/a.md; cat $HOME/b.md", ["~/x/a.md", "~/b.md"]],
    ["cd ~bob/x && cat a.md ~bob/b.md", []],
    ['cat "$DIR/a.md" docs/*.md ~/b.md', ["~/b.md"]],
    ["rg foo src && npm test", []],
    // The text of a heredoc is no command; the file it goes to is touched.
    ["cat <<'EOF' > a/b.md\nmore info/x.md\nEOF\ncat c.md", ["a/b.md", "c.md"]],
  ])("%s", (command, files) => {
    expect(shellReadPaths(command)).toEqual(files);
  });
});

describe("what a command prints", () => {
  it.each([
    ["cat .ai/p.md", [".ai/p.md"], true],
    [
      'cat "$CLAUDE_PROJECT_DIR"/.ai/p.md 2>/dev/null || true',
      ["$CLAUDE_PROJECT_DIR/.ai/p.md"],
      true,
    ],
    ['echo "$(cat .ai/p.md)"', [".ai/p.md"], true],
    ["if [ -f .ai/p.md ]; then cat .ai/p.md; fi", [".ai/p.md"], true],
    ["bash -c 'cat .ai/p.md'", [".ai/p.md"], true],
    ["cat .ai/p.md > out.md", [], true],
    ["node hook.mjs", [], false],
    ["cat .ai/p.md && ./more.sh", [".ai/p.md"], false],
    ['cat "$FILE"', [], false],
  ])("%s", (command, files, known) => {
    expect(plainOutput(command)).toMatchObject({ files, known });
  });

  it("knows when a file is printed only in part", () => {
    expect(plainOutput("cat a/b.md || true").whole).toBe(true);
    expect(plainOutput("cat a/b.md | head -5").whole).toBe(false);
    expect(plainOutput("head -5 a/b.md").whole).toBe(false);
  });
});

it("finds paths in plain text, but not addresses and patterns", () => {
  expect(
    plainPathsInText(
      "See .ai/a.md, @.ai/b.md and (.ai/c/d.md). Not https://x.y/.ai/a.md, ~/z/q.md, /abs/f.md, " +
        ".ai/agents/*.md or and/or. The roles are in .ai/agents/. Mine: @$HOME/.ai/r/, ~/.ai/r/*.md.",
    ),
  ).toEqual([".ai/a.md", ".ai/b.md", ".ai/c/d.md", ".ai/agents/", "~/z/q.md", "~/.ai/r/"]);
});
