import { describe, expect, it } from "vitest";
import { editToml, editTomlText, tomlStatements } from "../src/toml.ts";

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
