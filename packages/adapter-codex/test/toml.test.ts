import { describe, expect, it } from "vitest";
import {
  editToml,
  editTomlText,
  removeFromConfig,
  removeToml,
  tomlStatements,
} from "../src/toml.ts";

const set = (text: string, key: string, value: string | null) => editToml(text, { key, value });

describe("TOML statements", () => {
  it("are found through strings, comments and arrays", () => {
    const text = [
      "# [not.a.table]",
      'a = "x # no \\" [y]" # yes',
      "b = '''",
      "[inside]",
      "c = 1''''",
      "list = [ # why",
      '  "]", # ]',
      "  { k = 'v' },",
      "]",
      "",
      '[t."x.y" . z] # end',
      "k.l = 1",
      "[[h.Stop]]",
    ].join("\n");
    const found = tomlStatements(text) ?? [];
    expect(found.map((s) => [s.kind, ...s.path])).toEqual([
      ["key", "a"],
      ["key", "b"],
      ["key", "list"],
      ["table", "t", "x.y", "z"],
      ["key", "k", "l"],
      ["array-table", "h", "Stop"],
    ]);
    const values = found.map((s) => s.value && text.slice(...s.value));
    expect(values[0]).toBe('"x # no \\" [y]"');
    expect(values[1]).toBe("'''\n[inside]\nc = 1''''");
    expect(values[2]).toMatch(/^\[ # why[\s\S]*\]$/);
    expect(tomlStatements("a = 'open")).toBeNull();
    expect(tomlStatements("= 1")).toBeNull();
  });
});

describe("TOML edits", () => {
  it("keep the comments, the quotes and the order of the rest", () => {
    const text = "# top\nname = 'a' # n\nmodel = 'x'   # m\n\n# table\n[t]\nmodel = 1\n";
    expect(set(text, "model", "y")).toBe(text.replace("'x'", "'y'"));
    expect(set(text, "model", "it's")).toBe(text.replace("'x'", '"it\'s"'));
    expect(set(text, "model", null)).toBe(text.replace("model = 'x'   # m\n", ""));
    expect(set(text, "description", 'a "b" \\ c')).toBe(
      text.replace("# m\n", '# m\ndescription = "a \\"b\\" \\\\ c"\n'),
    );
    expect(set("[t]\nk = 1\n", "model", "y")).toBe('model = "y"\n[t]\nk = 1\n');
    expect(set("a = 1", "model", "y")).toBe('a = 1\nmodel = "y"\n');
    expect(set("", "model", "y")).toBe('model = "y"\n');
  });

  it("write any text so that it reads the same", () => {
    // `editToml` parses its result and refuses when it differs.
    for (const value of [
      'three """ quotes\nand """" four"',
      "back\\slash\n'''",
      "back\\slash\nplain",
      "\\d+\nends with '",
      "tab\there\nbell\u0007 del\u007f",
      "tab\there bell\u0007 del\u007f nel\u0085",
      "\nleading",
      "é 🎉 \u2028",
    ])
      for (const old of ["", 'k = "x"\n', "k = 'x'\n", "k = '''x'''\n", 'k = """x"""\n'])
        expect(typeof set(old, "k", value), `${JSON.stringify(value)} over ${old}`).toBe("string");
  });

  it("keep the blank lines around a long text", () => {
    const text = 'k = """\nold\n\n"""\nz = 1\n';
    expect(editTomlText(text, { key: "k", value: "\nnew\ntext" })).toBe(
      'k = """\nnew\ntext\n\n"""\nz = 1\n',
    );
    expect(editTomlText("z = 1\n", { key: "k", value: "new" })).toBe('z = 1\nk = """\nnew\n"""\n');
  });

  it("are refused where the key is not a plain one", () => {
    expect(set("model = \n", "model", "x")).toEqual({ cannot: expect.stringContaining("valid") });
    expect(set("model.a = 1\n", "model", "x")).toEqual({ cannot: expect.any(String) });
    expect(set("[model]\na = 1\n", "model", null)).toEqual({
      cannot: expect.stringContaining("not a plain key"),
    });
  });
});

describe("removing from config.toml", () => {
  const text = `# servers
[mcp_servers.a] # first
command = "a"

# env of a
[mcp_servers.a.env]
K = "v"

# second
[mcp_servers."b.c"]
command = "b"

[[hooks.Stop]]
matcher = "x"
[[hooks.Stop.hooks]]
command = "1"
[[hooks.Stop.hooks]]
command = "2"

[[hooks.Stop]]
[[hooks.Stop.hooks]]
command = "3"
`;
  const hook = (group: number, index: number) => ["hooks", "Stop", group, "hooks", index];

  it("takes a table with its subtables and leaves the rest as it is", () => {
    expect(removeToml(text, [["mcp_servers", "a"]])).toBe(
      text.replace(/\[mcp_servers\.a\][\s\S]*?K = "v"\n/, ""),
    );
    expect(removeToml(text, [["mcp_servers", "b.c"]])).toBe(
      text.replace('[mcp_servers."b.c"]\ncommand = "b"\n', ""),
    );
    const crlf = text.replace(/\n/g, "\r\n");
    expect(removeToml(crlf, [["mcp_servers", "b.c"]])).toBe(
      crlf.replace('[mcp_servers."b.c"]\r\ncommand = "b"\r\n', ""),
    );
    expect(removeToml("[mcp_servers.a]\nx = 1\n", [["mcp_servers", "a"]])).toBe("");
  });

  it("takes one hook, and the group with its last one", () => {
    expect(removeFromConfig(text, [hook(0, 0)])).toBe(
      text.replace('[[hooks.Stop.hooks]]\ncommand = "1"\n', ""),
    );
    expect(removeFromConfig(text, [hook(1, 0)])).toBe(
      text.replace('\n[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ncommand = "3"\n', ""),
    );
    const none = removeFromConfig(text, [hook(0, 1), hook(1, 0), hook(0, 0)]);
    expect(none).toBe(text.slice(0, text.indexOf("\n[[hooks")));
  });

  it("refuses what is written inline", () => {
    const refused = { cannot: expect.stringContaining("inline") };
    expect(
      removeFromConfig('hooks.Stop = [{ hooks = [{ command = "1" }, { command = "2" }] }]\n', [
        hook(0, 0),
      ]),
    ).toEqual(refused);
    expect(removeToml("mcp_servers = { a = { x = 1 }, b = {} }\n", [["mcp_servers", "a"]])).toEqual(
      refused,
    );
    // On a line of its own an inline value can go.
    expect(removeToml("[mcp_servers]\na = { x = 1 }\nb = {}\n", [["mcp_servers", "a"]])).toBe(
      "[mcp_servers]\nb = {}\n",
    );
  });
});
